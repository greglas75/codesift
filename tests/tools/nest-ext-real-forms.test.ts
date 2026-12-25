import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

vi.mock("../../src/tools/index-tools.js", async () => {
  const { withDerivedIndexAccessors } = await import("../helpers/index-accessors-from-fixture.js");
  return withDerivedIndexAccessors({ getCodeIndex: vi.fn() });
});

import { getCodeIndex } from "../../src/tools/index-tools.js";
import {
  nestGraphQLMap,
  nestMicroserviceMap,
  nestOpenAPIExtract,
  nestQueueMap,
  nestScheduleMap,
  nestScopeAudit,
  nestTypeOrmMap,
  nestWebSocketMap,
} from "../../src/tools/nest-ext-tools.js";

/** Source forms NestJS projects really use, which the analyzers dropped or misreported. */
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "nest-forms-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function repoWith(files: Record<string, string>): Promise<void> {
  const dir = await mkdtemp(join(root, "repo-"));
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), source);
  }
  vi.mocked(getCodeIndex).mockResolvedValue({
    root: dir,
    files: Object.keys(files).map((path) => ({ path })),
    symbols: [],
  } as never);
}

// Bug caught: a `.ts`-only file filter would silently report a JavaScript project as empty.
it.each([
  ["websocket", "a.gateway.js", "@WebSocketGateway() class A {}",
    async () => (await nestWebSocketMap("r")).gateways.map((g) => g.gateway_class)],
  ["schedule", "a.service.js", "class A { @Cron('* * * * *') run() {} }",
    async () => (await nestScheduleMap("r")).entries.map((e) => e.class_name)],
  ["typeorm", "a.entity.js", "@Entity() class A {}",
    async () => (await nestTypeOrmMap("r")).entities.map((e) => e.name)],
  ["microservice", "a.controller.js", "class A { @EventPattern('x') on() {} }",
    async () => (await nestMicroserviceMap("r")).patterns.map((p) => p.controller)],
  ["queue", "a.processor.js", "@Processor('q') class A {}",
    async () => (await nestQueueMap("r")).processors.map((p) => p.processor_class)],
  ["scope", "a.service.js", "@Injectable({ scope: Scope.REQUEST }) class A {}",
    async () => (await nestScopeAudit("r")).request_scoped.map((p) => p.provider)],
  ["openapi", "a.controller.js", "@Controller('A') class C { @Get() list() {} }",
    async () => Object.keys((await nestOpenAPIExtract("r")).paths).map((path) => path.slice(1))],
] as const)("%s analyzer reads JavaScript sources", async (_tool, file, source, run) => {
  await repoWith({ [file]: source });
  expect(await run()).toEqual(["A"]);
});

// Bug caught: two events on one handler are two subscriptions; dedup by handler dropped the second.
it("reports every @OnEvent stacked on one handler", async () => {
  await repoWith({ "a.ts": "class A { @OnEvent('user.created') @OnEvent('user.deleted') sync() {} }" });
  const { entries } = await nestScheduleMap("r");
  expect(entries.map((e) => e.expression)).toEqual(["user.created", "user.deleted"]);
});

// Bug caught: constant and options-object names were reported as the "default" queue or dropped.
it.each([
  ["options object", "{ name: 'audio', scope: Scope.REQUEST }", "audio"],
  ["constant", "QUEUES.AUDIO", "QUEUES.AUDIO"],
  ["constant inside options", "{ name: AUDIO_QUEUE }", "AUDIO_QUEUE"],
  ["options without a name", "{ scope: Scope.REQUEST }", "default"],
  ["bracket access", "{ name: QUEUES['audio'] }", "QUEUES['audio']"],
  ["call that cannot be named", "queueName()", "default"],
  ["call inside brackets", "{ name: QUEUES[pick()] }", "default"],
  ["const assertion", "AUDIO_QUEUE as const", "AUDIO_QUEUE"],
  ["slashes inside a bracket key", "QUEUES['a//b']", "QUEUES['a//b']"],
  ["escaped quote", "'team\\'s'", "team's"],
  ["concatenation", "'jobs-' + region", "default"],
  ["interpolated template", "`jobs-${region}`", "default"],
  ["literal holding the other quote", '"team\'s-jobs"', "team's-jobs"],
])("names a queue declared with a %s", async (_form, arg, expected) => {
  await repoWith({ "a.ts": `@Processor(${arg}) class A {}` });
  expect((await nestQueueMap("r")).processors[0]?.queue_name).toBe(expected);
});

it("keeps constant job names and producers of constant queues", async () => {
  await repoWith({
    "a.ts": "@Processor(QUEUES.MAIL) class A { @Process(JOBS.SEND) send() {} }\n"
      + "class B { constructor(@InjectQueue(QUEUES.MAIL) q: Queue) {} }",
  });
  const { processors, producers } = await nestQueueMap("r");
  expect(processors[0]?.handlers).toEqual([{ decorator: "@Process", handler: "send", job_name: "JOBS.SEND" }]);
  expect(producers.map((p) => p.queue_name)).toEqual(["QUEUES.MAIL"]);
});

// Bug caught: a commented-out option marked the provider request-scoped.
it("ignores a commented-out scope and lists every consumer of one scoped provider", async () => {
  await repoWith({
    "a.ts": "@Injectable({\n  // scope: Scope.TRANSIENT,\n}) class Plain {}\n"
      + "@Injectable({ scope: Scope.REQUEST }) class Ctx {}\n"
      + "@Injectable() class One { constructor(c: Ctx) {} }\n"
      + "@Injectable() class Two { constructor(c: Ctx) {} }",
  });
  const result = await nestScopeAudit("r");
  expect(result.transient_scoped).toEqual([]);
  expect(result.request_scoped[0]?.escalated_consumers).toEqual(["One", "Two"]);
});

// Bug caught: the documented `returns => X` / `of => [X]` forms lost their return type.
it.each([
  ["returns => Author", "Author"],
  ["(of) => [Post]", "Post"],
  ["'posts', returns => [Post]", "Post"],
  ["'x', { complexity: (o) => 1 }", undefined],
  ["{ complexity: cost(1, () => Score) }", undefined],
])("reads the GraphQL return type from @Query(%s)", async (args, type) => {
  await repoWith({ "a.resolver.ts": `@Resolver() class A { @Query(${args}) find() {} }` });
  const { entries } = await nestGraphQLMap("r");
  expect(entries.map((e) => e.return_type)).toEqual([type]);
});

describe("nest_openapi_extract DTO schemas", () => {
  // Bug caught: validator decorators, `!`, `extends Mixin(X)` and `implements` dropped fields or DTOs.
  it.each([
    ["validator decorators", "class A {", "@ApiProperty()\n  @IsString()\n  // shown in UI\n  @Length(1, 9)\n  name: string;"],
    ["definite assignment", "class A {", "@ApiProperty() name!: string;"],
    ["a mixin base", "class A extends PartialType(Base) {", "@ApiProperty() name: string;"],
    ["an interface", "class A implements Named {", "@ApiProperty() name: string;"],
  ])("keeps a property behind %s", async (_case, header, member) => {
    await repoWith({ "a.dto.ts": `export ${header}\n  ${member}\n}\n` });
    const { components } = await nestOpenAPIExtract("r");
    expect(components.schemas["A"]?.properties).toEqual({ name: { type: "string" } });
  });

  // Bug caught: the empty class's body ran on into the next one and took its properties.
  it("does not give an empty class the next class's properties", async () => {
    await repoWith({ "a.dto.ts": "export class Empty {}\nexport class Full {\n  @ApiProperty() id: number;\n}\n" });
    expect(Object.keys((await nestOpenAPIExtract("r")).components.schemas)).toEqual(["Full"]);
  });
});

// Bug caught: a pipe argument dropped the parameter or body; an apostrophe truncated the text.
it("keeps piped parameters and whole descriptions", async () => {
  await repoWith({
    "a.controller.ts": `@Controller('users') class A {
  @Post(':id')
  @ApiOperation({ summary: "Update the user's profile" })
  save(
    @Param('id', ParseIntPipe) id: number,
    @Query('dry', new DefaultValuePipe(false), ParseBoolPipe) dry?: boolean,
    @Body(new ValidationPipe({ whitelist: true })) dto: UpdateDto,
  ) {}
}`,
  });
  const operation = (await nestOpenAPIExtract("r")).paths["/users/{id}"]?.["post"];
  expect(operation?.summary).toBe("Update the user's profile");
  expect(operation?.parameters.map((p) => [p.name, p.schema?.type])).toEqual([["id", "number"], ["dry", "boolean"]]);
  expect(operation?.requestBody?.content["application/json"]?.schema.$ref).toBe("#/components/schemas/UpdateDto");
});

// Bug caught: `@Body('user')` picks one field, so its type is not the schema of the whole body.
it.each(["'email'", "/* field */ 'email'", "EMAIL_FIELD"])("does not document the single body field %s as the request body", async (field) => {
  await repoWith({ "a.controller.ts": `@Controller('a') class A { @Post() save(@Body(${field}) email: string) {} }` });
  expect((await nestOpenAPIExtract("r")).paths["/a"]?.["post"]?.requestBody).toBeUndefined();
});

// Bug caught: a piped body lost its schema, and a hyphenated query name was dropped.
it("keeps piped bodies and hyphenated parameter names", async () => {
  await repoWith({
    "a.controller.ts": "@Controller('a') class A { @Post() save(@Body(validator) dto: Dto, @Query('sort-by') sort: string) {} }",
  });
  const operation = (await nestOpenAPIExtract("r")).paths["/a"]?.["post"];
  expect(operation?.requestBody?.content["application/json"]?.schema).toEqual({ $ref: "#/components/schemas/Dto" });
  expect(operation?.parameters.map((p) => p.name)).toEqual(["sort-by"]);
});

// Bug caught: a `)` inside a pipe's string option ended the decorator early; option text inside
// another string, or in a nested object, was read as the operation's own description.
it("reads decorator arguments by structure, not by the first textual match", async () => {
  await repoWith({
    "a.controller.ts": `@Controller('a') class A {
  @Get()
  @ApiOperation({ summary: "See description: 'draft'", externalDocs: { description: 'docs' }, description: 'Published' })
  list(@Query('ids', new ParseArrayPipe({ separator: ')' })) @Validate() ids: number) {}
}`,
  });
  const operation = (await nestOpenAPIExtract("r")).paths["/a"]?.["get"];
  expect(operation?.description).toBe("Published");
  expect(operation?.parameters.map((p) => p.name)).toEqual(["ids"]);
});
