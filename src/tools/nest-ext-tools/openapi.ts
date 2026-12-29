import {
  findDecoratorCalls,
  findNestClassRanges,
  findClassAtPosition,
  findNestDecoratorBlockStart,
  findNestMethodAfter,
  maskNestSource,
  readNestSource,
  requireNestCodeIndex,
  skipNestDecorators,
  findNestObjectProperty,
  firstNestDecoratorArgument,
  readNestPaths,
  stripLeadingNestComments,
} from "./shared.js";
import type { NestToolError } from "../nest-tools.js";

// ---------------------------------------------------------------------------
// Wave 3 Feature 4: nest_openapi_extract — @nestjs/swagger → OpenAPI 3.1
// ---------------------------------------------------------------------------

interface SchemaRef { type?: string; $ref?: string }
interface ResponseSchema extends SchemaRef { items?: SchemaRef }
interface ResponseObject { description?: string; content?: { [mime: string]: { schema: ResponseSchema } } }

export interface OpenAPIOperation {
  path: string;
  method: string;
  summary?: string;
  description?: string;
  tags?: string[];
  security?: Array<{ [scheme: string]: string[] }>;
  parameters: Array<{ name: string; in: "path" | "query" | "header"; required: boolean; schema?: { type: string; items?: SchemaRef } }>;
  requestBody?: { content: { [mime: string]: { schema: ResponseSchema } } };
  responses: { [statusCode: string]: ResponseObject };
}

export interface OpenAPISchema {
  type: "object";
  properties: { [name: string]: { type?: string; $ref?: string; items?: { type?: string; $ref?: string }; required?: boolean; description?: string; enum?: string[] } };
  required?: string[];
}

export interface NestOpenAPIResult {
  openapi: "3.1.0";
  info: { title: string; version: string };
  paths: { [path: string]: { [method: string]: OpenAPIOperation } };
  components: { schemas: { [name: string]: OpenAPISchema } };
  errors?: NestToolError[];
}

export async function nestOpenAPIExtract(
  repo: string,
  options?: { title?: string; version?: string },
): Promise<NestOpenAPIResult> {
  const index = await requireNestCodeIndex(repo);

  const errors: NestToolError[] = [];
  const paths: NestOpenAPIResult["paths"] = {};
  const schemas: NestOpenAPIResult["components"]["schemas"] = {};

  // Step 1: Extract DTO schemas from files with @ApiProperty decorators
  const allFiles = index.files.filter((f) => {
    if (!f.path.endsWith(".ts") && !f.path.endsWith(".js")) return false;
    if (/\.(spec|test)\./.test(f.path)) return false;
    return true;
  });

  for (const file of allFiles) {
    const source = await readNestSource(index, file.path, errors);
    if (source === undefined) continue;

    if (!/@ApiProperty/.test(source)) continue;

    // Brace-matched class ranges, not a `^}` regex: that one skipped `extends PartialType(X)` and
    // `implements Y`, and let an empty `class A {}` swallow the next class's properties.
    for (const range of findNestClassRanges(source)) {
      const className = range.name;
      const body = source.slice(range.bodyStart + 1, range.end - 1);
      if (!/@ApiProperty/.test(body)) continue;
      const maskedBody = maskNestSource(body);

      const schema: OpenAPISchema = { type: "object", properties: {}, required: [] };
      const propertyCalls = (["ApiProperty", "ApiPropertyOptional"] as const)
        .flatMap((decorator) =>
          findDecoratorCalls(body, decorator).map((call) => ({ ...call, decorator })),
        )
        .sort((left, right) => left.start - right.start);
      for (const propertyCall of propertyCalls) {
        // Validator decorators usually sit between `@ApiProperty()` and the field.
        const fieldStart = skipNestDecorators(maskedBody, propertyCall.end);
        if (fieldStart === undefined) continue;
        const fieldMatch = /^(?:(?:declare|readonly|public|private|protected|static)\s+)*(\w+)([?!]?)\s*:\s*([^;=\n]+)/.exec(
          body.slice(fieldStart),
        );
        if (!fieldMatch) continue;
        const argsStr = propertyCall.args;
        const fieldName = fieldMatch[1]!;
        const isOptional = fieldMatch[2] === "?" || propertyCall.decorator === "ApiPropertyOptional";
        const tsType = fieldMatch[3]!.trim();

        // Extract description/enum from args
        const description = stringOption(argsStr, "description");
        const enumMatch = /enum:\s*\[([^\]]*)\]/.exec(argsStr);

        const prop: OpenAPISchema["properties"][string] = mapTsTypeToOpenAPISchema(tsType);
        if (description) prop.description = description;
        if (enumMatch) {
          prop.enum = enumMatch[1]!
            .split(",")
            .map((s) => s.trim().replace(/^['"`]|['"`]$/g, ""))
            .filter(Boolean);
        }

        schema.properties[fieldName] = prop;
        if (!isOptional) {
          schema.required!.push(fieldName);
        }
      }

      if (Object.keys(schema.properties).length > 0) {
        if (schema.required!.length === 0) delete schema.required;
        schemas[className] = schema;
      }
    }
  }

  // Step 2: Extract routes from controllers + project @ApiOperation/@ApiResponse into paths
  const controllerFiles = index.files.filter(
    (f) => f.path.endsWith(".controller.ts") || f.path.endsWith(".controller.js"),
  );
  for (const file of controllerFiles) {
    const source = await readNestSource(index, file.path, errors);
    if (source === undefined) continue;

    const openApiMethods = ["Get", "Post", "Put", "Delete", "Patch", "Head", "Options"];
    const methods = [...openApiMethods, "All"];
    const classRanges = findNestClassRanges(source);
    const routeMatches: Array<{
      method: string;
      index: number;
      end: number;
      routePaths: string[];
    }> = [];

    for (const method of methods) {
      for (const call of findDecoratorCalls(source, method)) {
        const routePaths = readNestPaths(call.args, source);
        if (!routePaths) {
          errors.push({ file: file.path, reason: `Could not read the path of @${method}(${call.args})` });
          continue;
        }
        routeMatches.push({ method, index: call.start, end: call.end, routePaths });
      }
    }
    routeMatches.sort((left, right) => left.index - right.index);

    for (const route of routeMatches) {
      const owner = findClassAtPosition(classRanges, route.index);
      const method = findNestMethodAfter(source, route.end);
      if (!owner || !method || method.start >= owner.end) {
        errors.push({ file: file.path, reason: `Could not resolve handler for @${route.method} at offset ${route.index}` });
        continue;
      }
      const ownerIndex = classRanges.indexOf(owner);
      const classLowerBound = ownerIndex > 0 ? classRanges[ownerIndex - 1]!.end : 0;
      const classDeclarationStart = source.lastIndexOf("\n", owner.start - 1) + 1;
      const classBlockStart = findNestDecoratorBlockStart(source, classDeclarationStart, classLowerBound);
      const classDecorators = source.slice(classBlockStart, owner.bodyStart);
      const ctrlArgs = findDecoratorCalls(classDecorators, "Controller")[0]?.args ?? "";
      const ctrlPrefixes = readNestPaths(ctrlArgs, source);
      if (!ctrlPrefixes) {
        errors.push({ file: file.path, reason: `Could not read the path of @Controller(${ctrlArgs}) for ${method.name}` });
        continue;
      }
      const tagsArgs = findDecoratorCalls(classDecorators, "ApiTags")[0]?.args;
      const tags = tagsArgs
        ? [...tagsArgs.matchAll(/['"`]([^'"`]+)['"`]/g)].map((match) => match[1]!)
        : undefined;
      const classBearerAuth = findDecoratorCalls(classDecorators, "ApiBearerAuth").length > 0;

      const blockStart = findNestDecoratorBlockStart(source, route.index, owner.bodyStart + 1);
      const methodHeader = /^[\s\S]*?\)\s*(?::[^\n{]+)?\s*\{/.exec(source.slice(method.start));
      if (!methodHeader) {
        errors.push({ file: file.path, reason: `Could not parse handler ${method.name} for @${route.method}` });
        continue;
      }
      const lookFwd = source.slice(blockStart, method.start + methodHeader[0].length);
      const maskedLookFwd = maskNestSource(lookFwd);
      const operationArgs = findDecoratorCalls(lookFwd, "ApiOperation")[0]?.args ?? "";
      const summary = stringOption(operationArgs, "summary");
      const description = stringOption(operationArgs, "description");
      const bearerAuth = classBearerAuth || findDecoratorCalls(lookFwd, "ApiBearerAuth").length > 0;

      const responses: OpenAPIOperation["responses"] = {};
      for (const responseCall of findDecoratorCalls(lookFwd, "ApiResponse")) {
        const status = /\bstatus:\s*(\d+)/.exec(responseCall.args)?.[1];
        if (!status) continue;
        responses[status] = describeResponse(responseCall.args);
      }
      const specializedResponses: Record<string, string> = {
        ApiOkResponse: "200", ApiCreatedResponse: "201", ApiAcceptedResponse: "202",
        ApiNoContentResponse: "204", ApiBadRequestResponse: "400",
        ApiUnauthorizedResponse: "401", ApiForbiddenResponse: "403",
        ApiNotFoundResponse: "404", ApiConflictResponse: "409",
        ApiUnprocessableEntityResponse: "422", ApiTooManyRequestsResponse: "429",
        ApiInternalServerErrorResponse: "500", ApiBadGatewayResponse: "502",
        ApiServiceUnavailableResponse: "503", ApiGatewayTimeoutResponse: "504",
      };
      for (const [decorator, status] of Object.entries(specializedResponses)) {
        for (const responseCall of findDecoratorCalls(lookFwd, decorator)) {
          responses[status] = describeResponse(responseCall.args);
        }
      }
      if (Object.keys(responses).length === 0) {
        responses["200"] = { description: "Success" };
      }

      const parameters: OpenAPIOperation["parameters"] = [];
      // The name may be followed by pipes (`@Query('n', new Pipe({..}))`) and further decorators.
      const declarationAfter = (call: { end: number }): RegExpExecArray | null => {
        const cursor = skipNestDecorators(maskedLookFwd, call.end);
        return cursor === undefined ? null : /^(\w+)[?!]?\s*:\s*(Array\s*<\s*\w+\s*>|\w+(?:\[\])?)/.exec(lookFwd.slice(cursor));
      };
      const inputCalls = (["Param", "Query"] as const)
        .flatMap((kind) => findDecoratorCalls(lookFwd, kind).map((call) => ({ ...call, kind })))
        .sort((left, right) => left.start - right.start);
      for (const call of inputCalls) {
        const name = /^(['"`])([^'"`$]+)\1$/.exec(firstNestDecoratorArgument(call.args))?.[2];
        const declaration = declarationAfter(call);
        if (!name || !declaration) continue;
        const schema = mapTsTypeToOpenAPISchema(declaration[2]!);
        parameters.push({
          name,
          in: call.kind === "Param" ? "path" : "query",
          required: call.kind === "Param",
          schema: { type: schema.type ?? "object", ...(schema.items ? { items: schema.items } : {}) },
        });
      }

      let requestBody: OpenAPIOperation["requestBody"] | undefined;
      // `@Body('email')` picks one field, and so does `@Body(FIELD)` on a primitive parameter: neither
      // type describes the whole body. Any other argument is a pipe.
      const bodyType = findDecoratorCalls(lookFwd, "Body")
        .filter((call) => !/^['"`]/.test(stripLeadingNestComments(firstNestDecoratorArgument(call.args)).trim()))
        .map((call) => declarationAfter(call)?.[2])
        .find((type) => type !== undefined && !/^(?:string|number|boolean|bigint|object|any|unknown|Date)$/.test(type));
      if (bodyType) {
        requestBody = {
          content: {
            "application/json": {
              schema: mapTsTypeToOpenAPISchema(bodyType),
            },
          },
        };
      }

      for (const [ctrlPrefix, routePath] of ctrlPrefixes.flatMap((c) => route.routePaths.map((r) => [c, r] as const))) {
        const fullPath =
          `/${ctrlPrefix}/${routePath}`
            .replace(/\/+/g, "/")
            .replace(/:([A-Za-z_]\w*)/g, "{$1}")
            .replace(/\/$/, "") || "/";

        if (!paths[fullPath]) paths[fullPath] = {};
        const emittedMethods = route.method === "All" ? openApiMethods : [route.method];
        for (const emittedMethod of emittedMethods) {
          const operation: OpenAPIOperation = {
            path: fullPath,
            method: emittedMethod.toUpperCase(),
            parameters,
            responses,
          };
          if (summary) operation.summary = summary;
          if (description) operation.description = description;
          if (tags) operation.tags = tags;
          if (bearerAuth) operation.security = [{ bearer: [] }];
          if (requestBody) operation.requestBody = requestBody;

          const methodKey = emittedMethod.toLowerCase();
          if (paths[fullPath]![methodKey]) {
            errors.push({ file: file.path, reason: `Duplicate OpenAPI operation ${emittedMethod.toUpperCase()} ${fullPath}` });
            continue;
          }
          paths[fullPath]![methodKey] = operation;
        }
      }
    }
  }

  return {
    openapi: "3.1.0",
    info: {
      title: options?.title ?? "NestJS API",
      version: options?.version ?? "1.0.0",
    },
    paths,
    components: { schemas },
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/** `type:` names a DTO, or an array of it as `[Dto]` or with `isArray: true`. */
function describeResponse(args: string): ResponseObject {
  const description = stringOption(args, "description");
  const type = /^(\[\s*)?(\w+)/.exec(findNestObjectProperty(args, "type") ?? "");
  const schema = type && mapTsTypeToOpenAPISchema(type[1] || findNestObjectProperty(args, "isArray")?.trim() === "true" ? `${type[2]}[]` : type[2]!);
  return {
    ...(description ? { description } : {}),
    ...(schema ? { content: { "application/json": { schema } } } : {}),
  };
}

/** Value of a string option; the other quote characters are ordinary text (`"the user's id"`). */
function stringOption(args: string, name: string): string | undefined {
  const value = findNestObjectProperty(args, name);
  return value === undefined ? undefined : /^(['"`])((?:\\.|(?!\1)[^\\])+)\1/.exec(value)?.[2]
    ?.replace(/\\(['"`])/g, "$1");
}

/** Map TypeScript type names to OpenAPI 3.1 primitive types */
function mapTsTypeToOpenAPISchema(tsType: string): { type?: string; $ref?: string; items?: { type?: string; $ref?: string } } {
  const arraySuffix = /^(.+?)\[\]$/.exec(tsType.trim());
  const arrayGeneric = /^Array\s*<\s*(.+)\s*>$/.exec(tsType.trim());
  const itemType = arraySuffix?.[1] ?? arrayGeneric?.[1];
  if (itemType) {
    return { type: "array", items: mapTsTypeToOpenAPISchema(itemType) };
  }
  const normalized = tsType.trim();
  switch (normalized) {
    case "string": return { type: "string" };
    case "number": return { type: "number" };
    case "boolean": return { type: "boolean" };
    case "Date": return { type: "string" };
    case "unknown":
    case "any": return { type: "object" };
    default: return { $ref: `#/components/schemas/${normalized}` };
  }
}
