import { createRequire } from "node:module";
import type { GraphQLSchema, graphql as GraphqlFn } from "graphql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { askConsult, setConsultPollMs } from "../../services/consult.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { V2Context } from "./context.js";
import { OPENPOST_V2_GRAPHQL_TYPES, buildV2Resolvers } from "./index.js";

const require = createRequire(import.meta.url);
const { makeExecutableSchema } = require("@graphql-tools/schema") as typeof import("@graphql-tools/schema");
const { graphql } = require("graphql") as { graphql: typeof GraphqlFn };

describe("GraphQL v2: «Беседы» and the consult key", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let schema: GraphQLSchema;
  let owner: number;
  let other: number;
  let projectId: string;
  let threadId: string;

  const ctx = (userId: number): V2Context => ({
    req: {
      headers: {},
      cookies: {},
      user: { id: String(userId), email: "", name: "", timezone: "UTC", language: "ru" },
      appManager: { sequelize: { models: { UserAP: { findByPk: async () => ({ isAdministrator: false }) } } } },
    } as unknown as V2Context["req"],
  });
  const run = (userId: number, source: string, variableValues: Record<string, unknown> = {}) =>
    graphql({ schema, source, variableValues, contextValue: ctx(userId) });
  const ok = async (userId: number, source: string, variables: Record<string, unknown> = {}): Promise<any> => {
    const res = await run(userId, source, variables);
    if (res.errors?.length) throw new Error(res.errors.map((e) => `${e.extensions?.code}: ${e.message}`).join("; "));
    return res.data;
  };

  beforeAll(async () => {
    setConsultPollMs(20);
    db = await createTestDb();
    resetServices();
    const workerKeys = createWorkerKeys();
    setServices({ access: createProjectAccess(), workerKeys } as never);
    const typeDefs = ["scalar JSON", ...OPENPOST_V2_GRAPHQL_TYPES, "type Query { _health: String }", "type Mutation { _dummy: String }"].join("\n");
    schema = makeExecutableSchema({ typeDefs, resolvers: buildV2Resolvers() as never });
    owner = await db.fixtures.user();
    other = await db.fixtures.user();
    projectId = String((await db.fixtures.project(owner)).id);
    const { key } = await workerKeys.issue({ type: "user", userId: owner, isAdmin: false }, { name: "ChatGPT" });
    const chatgpt = (await workerKeys.resolve(key))!;
    threadId = (await askConsult(chatgpt, { projectId, message: "Что сейчас в работе?", waitSeconds: 0 })).thread.id;
  });
  afterAll(async () => {
    setConsultPollMs(700);
    await db.close();
    resetServices();
  });

  it("issueWorkerKey with scope consult makes a conversation runner's key", async () => {
    const data = await ok(owner, `mutation { issueWorkerKey(name: "Раннер бесед", scope: "consult") { key mcpUrl worker { name scope } } }`);
    expect(data.issueWorkerKey.worker).toEqual({ name: "Раннер бесед", scope: "consult" });
    expect(data.issueWorkerKey.mcpUrl).toBe("/agent/mcp");
    const full = await ok(owner, `mutation { issueWorkerKey(name: "Исполнитель") { mcpUrl worker { scope } } }`);
    expect(full.issueWorkerKey).toEqual({ mcpUrl: "/mcp", worker: { scope: null } });
    expect((await run(owner, `mutation { issueWorkerKey(name: "x", scope: "root") { key } }`)).errors?.[0]?.extensions?.code).toBe("VALIDATION");
  });

  it("a person sees the conversation, writes into it and closes it", async () => {
    const list = await ok(owner, `query($p: ID!) { consultThreads(projectId: $p) { agentsOnline items { id title state openedBy } } }`, { p: projectId });
    expect(list.consultThreads).toEqual({ agentsOnline: 0, items: [{ id: threadId, title: "Что сейчас в работе?", state: "worker_offline", openedBy: "ChatGPT" }] });

    const posted = await ok(owner, `mutation($t: ID!) { postConsultMessage(threadId: $t, text: "Я тоже жду ответ") { lastSeq messages { seq from text } } }`, { t: threadId });
    expect(posted.postConsultMessage.messages.map((m: any) => m.from)).toEqual(["chatgpt", "human"]);

    const closed = await ok(owner, `mutation($t: ID!) { closeConsultThread(threadId: $t) { status state } }`, { t: threadId });
    expect(closed.closeConsultThread).toEqual({ status: "closed", state: "closed" });
    expect((await run(owner, `mutation($t: ID!) { postConsultMessage(threadId: $t, text: "ещё") { id } }`, { t: threadId })).errors?.[0]?.extensions?.code).toBe("CONFLICT");
    const all = await ok(owner, `query($p: ID!) { consultThreads(projectId: $p, includeClosed: true) { items { id } } }`, { p: projectId });
    expect(all.consultThreads.items).toHaveLength(1);
  });

  it("someone else's conversation is not there", async () => {
    expect((await ok(other, `query($t: ID!) { consultThread(id: $t) { id } }`, { t: threadId })).consultThread).toBeNull();
    const peek = await run(other, `query($p: ID!) { consultThreads(projectId: $p) { agentsOnline } }`, { p: projectId });
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain(peek.errors?.[0]?.extensions?.code);
  });
});
