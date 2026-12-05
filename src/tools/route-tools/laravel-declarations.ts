import { posix } from "node:path";
import type { Node } from "web-tree-sitter";

const VERBS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const FACADE = "illuminate\\support\\facades\\route";
const PHP_NAME = /^[a-z_\x80-\uffff][\w\x80-\uffff]*(?:\\[a-z_\x80-\uffff][\w\x80-\uffff]*)*$/i;

interface Scope {
  prefix: string;
  middleware: string[];
  excludedMiddleware: string[];
  imports: Map<string, string>;
  namespace: string;
}

interface Call {
  name: string;
  args: Node[];
}

export interface LaravelRoute {
  path: string;
  verbs: string[];
  controller: string;
  action: string;
  middleware: string[];
  line: number;
  shadowedBy?: string;
}

function literal(node?: Node): string | undefined {
  if (node?.type !== "string" && node?.type !== "encapsed_string") return undefined;
  if (node.namedChildren.some((child) => !["string_content", "escape_sequence"].includes(child.type))) return undefined;
  return node.text.slice(1, -1).replace(/\\([\\'"])/g, (escaped, char: string) =>
    char === node.text[0] || char === "\\" ? char : escaped);
}

function argumentsOf(node: Node): Node[] {
  return node.childForFieldName("arguments")?.namedChildren.flatMap((arg) => {
    const value = arg.type === "argument" ? arg.namedChildren.filter((child) => child.type !== "comment").at(-1) : undefined;
    return value ? [value] : [];
  }) ?? [];
}

function arrayEntries(node?: Node): Node[][] {
  if (node?.type !== "array_creation_expression") return [];
  return node.namedChildren.filter((child) => child.type === "array_element_initializer")
    .map((child) => child.namedChildren.filter((part) => part.type !== "comment"));
}

function arrayOptions(node?: Node): Map<string | undefined, Node | undefined> {
  return new Map(arrayEntries(node).map(([key, value]) => [literal(key), value]));
}

function stringList(node?: Node): string[] {
  const values = node?.type === "array_creation_expression" ? arrayEntries(node).map(([value]) => value) : [node];
  return values.map(literal).filter((value): value is string => value !== undefined);
}

function classConstant(node?: Node): string | undefined {
  if (node?.type !== "class_constant_access_expression" || node.lastNamedChild?.text.toLowerCase() !== "class") {
    return undefined;
  }
  const name = node.firstNamedChild?.text;
  return name && PHP_NAME.test(name.replace(/^\\/, "")) ? name : undefined;
}

function qualify(name: string, scope: Scope): string {
  if (name.startsWith("\\")) return name.slice(1);
  const [first = "", ...rest] = name.split("\\");
  const imported = scope.imports.get(first.toLowerCase());
  return (imported ? [imported, ...rest] : [scope.namespace, name]).filter(Boolean).join("\\");
}

function registerImports(node: Node, imports: Map<string, string>): void {
  if (node.childForFieldName("type")) return;
  const group = node.childForFieldName("body");
  const prefix = group ? `${node.firstNamedChild?.text ?? ""}\\` : "";
  for (const clause of (group ?? node).namedChildren) {
    if (clause.type !== "namespace_use_clause" || clause.childForFieldName("type")) continue;
    const name = clause.firstNamedChild?.text.replace(/^\\/, "");
    const alias = clause.childForFieldName("alias")?.text ?? name?.split("\\").at(-1);
    if (name && alias) imports.set(alias.toLowerCase(), `${prefix}${name}`);
  }
}

function routeCalls(node: Node | undefined, scope: Scope): Call[] {
  const calls: Call[] = [];
  let current = node;
  while (current?.type === "member_call_expression" || current?.type === "scoped_call_expression") {
    const name = current.childForFieldName("name");
    if (name?.type !== "name") return [];
    calls.push({ name: name.text.toLowerCase(), args: argumentsOf(current) });
    if (current.type === "scoped_call_expression") {
      const receiver = current.childForFieldName("scope")?.text ?? "";
      const resolved = qualify(receiver, scope).toLowerCase();
      return resolved === "route" || resolved === FACADE ? calls.reverse() : [];
    }
    current = current.childForFieldName("object") ?? undefined;
  }
  return [];
}

function joinPath(...parts: string[]): string {
  return parts.map((part) => part.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
}

function middlewareNames(node: Node | undefined, scope: Scope): string[] {
  const entries = node?.type === "array_creation_expression" ? arrayEntries(node).map(([value]) => value) : [node];
  return entries.flatMap((value) => {
    const className = classConstant(value);
    const name = className ? qualify(className, scope) : literal(value);
    return name ? [name] : [];
  });
}

function chainMiddleware(calls: Call[], name: string, scope: Scope): string[] {
  return calls.filter((call) => call.name === name)
    .flatMap((call) => call.args.flatMap((arg) => middlewareNames(arg, scope)));
}

function groupScope(scope: Scope, calls: Call[], options?: Node): Scope | undefined {
  const attributes = arrayOptions(options);
  const prefix = calls.filter((call) => call.name === "prefix").at(-1)?.args[0] ?? attributes.get("prefix");
  const path = literal(prefix);
  if (prefix && path === undefined) return undefined;
  return {
    ...scope,
    prefix: joinPath(scope.prefix, path ?? ""),
    middleware: [...scope.middleware, ...middlewareNames(attributes.get("middleware"), scope),
      ...chainMiddleware(calls, "middleware", scope)],
    excludedMiddleware: [...scope.excludedMiddleware, ...middlewareNames(attributes.get("excluded_middleware"), scope),
      ...chainMiddleware(calls, "withoutmiddleware", scope)],
  };
}

function controllerAction(node: Node | undefined, scope: Scope): [string, string] | undefined {
  const [[classNode] = [], [actionNode] = []] = arrayEntries(node);
  const className = classConstant(classNode);
  const action = literal(actionNode);
  if (className && action) return [qualify(className, scope), action];
  const [controller, method] = literal(node)?.split("@") ?? [];
  if (controller && method && PHP_NAME.test(controller.replace(/^\\/, ""))) {
    // PHP imports do not apply inside legacy controller strings.
    return [controller.replace(/^\\/, ""), method];
  }
  return undefined;
}

function resourceRoutes(route: LaravelRoute, api: boolean, calls: Call[], options?: Node): LaravelRoute[] {
  const segments = route.path.split("/");
  const resource = segments.pop() ?? "";
  const collections = resource.split(".");
  const collection = joinPath(segments.join("/"), collections.join("/{resource}/"));
  const item = `${collection}/{resource}`;
  const actions: ReadonlyArray<readonly [string, string, string[]]> = [
    ["index", collection, ["GET"]],
    ["create", `${collection}/create`, ["GET"]],
    ["store", collection, ["POST"]],
    ["show", item, ["GET"]],
    ["edit", `${item}/edit`, ["GET"]],
    ["update", item, ["PUT", "PATCH"]],
    ["destroy", item, ["DELETE"]],
  ];
  const attributes = arrayOptions(options);
  const selected = (name: string) => {
    const call = calls.filter((candidate) => candidate.name === name).at(-1);
    const attribute = attributes.get(name);
    return call?.args.flatMap(stringList) ?? (attribute ? stringList(attribute) : undefined);
  };
  const only = selected("only") ?? (api ? ["index", "store", "show", "update", "destroy"] : undefined);
  const except = selected("except") ?? [];
  const enabled = actions.filter(([action]) => (!only || only.includes(action)) && !except.includes(action));
  const createPath = enabled.find(([action]) => action === "create")?.[1];
  return enabled.map(([action, path, verbs]) => ({
    ...route, action, path, verbs,
    // Laravel registers the literal GET .../create before the generic GET .../{id}.
    ...(action === "show" && createPath ? { shadowedBy: createPath } : {}),
  }));
}

function routesForCall(node: Node, scope: Scope, calls: Call[]): LaravelRoute[] {
  const declaration = calls.findIndex(({ name }) => ["match", "any", "resource", "apiresource"].includes(name)
    || VERBS.includes(name.toUpperCase()));
  if (declaration < 0) return [];
  const [call, ...chain] = calls.slice(declaration);
  const routeScope = groupScope(scope, calls.slice(0, declaration));
  if (!call || !routeScope) return [];
  const { name, args } = call;
  const match = name === "match";
  const path = literal(args[match ? 1 : 0]);
  if (path === undefined) return [];
  const target = args[match ? 2 : 1];
  const excluded = new Set([...routeScope.excludedMiddleware, ...chainMiddleware(chain, "withoutmiddleware", scope)]);
  const middleware = [...new Set([...routeScope.middleware, ...chainMiddleware(chain, "middleware", scope)])]
    .filter((name) => !excluded.has(name));
  const location = { path: joinPath(routeScope.prefix, path), line: node.startPosition.row + 1, middleware };
  if (name === "resource" || name === "apiresource") {
    const className = classConstant(target);
    const controller = className ? qualify(className, scope) : literal(target)?.replace(/^\\/, "");
    return controller && path
      ? resourceRoutes({ ...location, verbs: [], controller, action: "" }, name === "apiresource", chain, args[2])
      : [];
  }
  const action = controllerAction(target, scope);
  if (!action) return [];
  const verbs = name === "any" ? VERBS : (match
    ? stringList(args[0]).map((verb) => verb.toUpperCase())
    : [name.toUpperCase()]).filter((verb) => VERBS.includes(verb));
  return verbs.length ? [{ ...location, verbs, controller: action[0], action: action[1] }] : [];
}

/** Read literal facade declarations and recurse only into their group callbacks. */
function collectRoutes(container: Node, scope: Scope, routes: LaravelRoute[]): void {
  for (const statement of container.namedChildren) {
    if (statement.type === "namespace_definition") {
      const namespaced = { ...scope, namespace: statement.childForFieldName("name")?.text ?? "", imports: new Map() };
      const body = statement.childForFieldName("body");
      if (body) collectRoutes(body, namespaced, routes);
      else scope = namespaced;
    } else if (statement.type === "namespace_use_declaration") {
      registerImports(statement, scope.imports);
    } else if (statement.type === "expression_statement") {
      const calls = routeCalls(statement.firstNamedChild ?? undefined, scope);
      const group = calls.at(-1);
      if (group?.name === "group") {
        const callback = group.args.at(-1);
        const nested = groupScope(scope, calls, group.args.length === 2 ? group.args[0] : undefined);
        const body = callback?.type === "anonymous_function" ? callback.childForFieldName("body") : undefined;
        if (nested && body) collectRoutes(body, nested, routes);
      } else {
        routes.push(...routesForCall(statement, scope, calls));
      }
    }
  }
}

export function readLaravelDeclarations(root: Node, apiPrefix?: string): LaravelRoute[] {
  const routes: LaravelRoute[] = [];
  collectRoutes(root, {
    prefix: apiPrefix ?? "", middleware: apiPrefix === undefined ? [] : ["api"], excludedMiddleware: [],
    imports: new Map(), namespace: "",
  }, routes);
  return routes;
}

function bootstrapRoutePath(node: Node | undefined, file: string): string | undefined {
  if (node?.type === "function_call_expression" && node.childForFieldName("function")?.text === "base_path") {
    const relative = literal(argumentsOf(node)[0]);
    return relative && posix.join(posix.dirname(posix.dirname(file)), relative);
  }
  if (node?.type !== "binary_expression" || node.childForFieldName("operator")?.text !== "."
    || node.childForFieldName("left")?.text.toLowerCase() !== "__dir__") return undefined;
  const relative = literal(node.childForFieldName("right") ?? undefined);
  return relative && posix.join(posix.dirname(file), relative);
}

/** Read statically named API route files and their common prefix from bootstrap/app.php. */
export function readLaravelApiRegistrations(root: Node, file: string): Array<[string, string]> {
  const registrations: Array<[string, string]> = [];
  for (const call of root.descendantsOfType("member_call_expression")) {
    if (call.childForFieldName("name")?.text.toLowerCase() !== "withrouting") continue;
    const args = new Map(call.childForFieldName("arguments")?.namedChildren
      .map((arg) => [arg.childForFieldName("name")?.text, arg.namedChildren.at(-1)]));
    const api = args.get("api");
    const prefix = args.has("apiPrefix") ? literal(args.get("apiPrefix")) : "api";
    if (prefix === undefined) continue;
    const paths = api?.type === "array_creation_expression" ? arrayEntries(api).map(([value]) => value) : [api];
    for (const path of paths) {
      const relative = bootstrapRoutePath(path, file);
      if (relative) registrations.push([relative, prefix]);
    }
  }
  return registrations;
}
