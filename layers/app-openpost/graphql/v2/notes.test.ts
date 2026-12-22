import { createRequire } from "node:module";
import type { GraphQLSchema, graphql as GraphqlFn } from "graphql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { V2Context } from "./context.js";
import { OPENPOST_V2_GRAPHQL_TYPES, buildV2Resolvers } from "./index.js";

const require = createRequire(import.meta.url);
const { makeExecutableSchema } = require("@graphql-tools/schema") as typeof import("@graphql-tools/schema");
const { graphql } = require("graphql") as { graphql: typeof GraphqlFn };

describe("GraphQL v2: «Заметки»", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let schema: GraphQLSchema;
  let owner: number;
  let other: number;
  let projectId: string;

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
    db = await createTestDb();
    resetServices();
    setServices({ access: createProjectAccess() } as never);
    const typeDefs = ["scalar JSON", ...OPENPOST_V2_GRAPHQL_TYPES, "type Query { _health: String }", "type Mutation { _dummy: String }"].join("\n");
    schema = makeExecutableSchema({ typeDefs, resolvers: buildV2Resolvers() as never });
    owner = await db.fixtures.user();
    other = await db.fixtures.user();
    projectId = String((await db.fixtures.project(owner)).id);
  });
  afterAll(async () => {
    await db.close();
    resetServices();
  });

  const WRITE = `mutation W($projectId: ID!, $path: String!, $content: String!, $mode: String, $expectedVersion: Int) {
    writeProjectNote(projectId: $projectId, path: $path, content: $content, mode: $mode, expectedVersion: $expectedVersion) { path version }
  }`;
  const ONE = `query N($projectId: ID!, $path: String!, $version: Int) {
    projectNote(projectId: $projectId, path: $path, version: $version) { path version content shownVersion { number mode author { userId name } } versions { number } }
  }`;

  it("a person writes, edits with a version guard, rolls back and deletes", async () => {
    await ok(owner, WRITE, { projectId, path: "chatgpt/plan.md", content: "v1" });
    await ok(owner, WRITE, { projectId, path: "chatgpt/plan.md", content: "v2", expectedVersion: 1 });
    const stale = await run(owner, WRITE, { projectId, path: "chatgpt/plan.md", content: "v3", expectedVersion: 1 });
    expect(stale.errors?.[0]?.extensions?.code).toBe("CONFLICT");

    const list = await ok(owner, `query L($projectId: ID!) { projectNotes(projectId: $projectId, folder: "chatgpt") { path version } }`, { projectId });
    expect(list.projectNotes).toEqual([{ path: "chatgpt/plan.md", version: 2 }]);
    const old = await ok(owner, ONE, { projectId, path: "chatgpt/plan.md", version: 1 });
    expect(old.projectNote).toMatchObject({ version: 2, content: "v1", shownVersion: { number: 1, author: { userId: owner } } });

    await ok(owner, `mutation R($projectId: ID!) { restoreProjectNote(projectId: $projectId, path: "chatgpt/plan.md", version: 1) { version } }`, { projectId });
    const now = await ok(owner, ONE, { projectId, path: "chatgpt/plan.md" });
    expect(now.projectNote).toMatchObject({ version: 3, content: "v1", shownVersion: { mode: "restore" } });
    expect(now.projectNote.versions.map((v: any) => v.number)).toEqual([3, 2, 1]);

    expect((await ok(owner, `mutation D($projectId: ID!) { deleteProjectNote(projectId: $projectId, path: "chatgpt/plan.md") }`, { projectId })).deleteProjectNote).toBe(true);
    expect((await ok(owner, ONE, { projectId, path: "chatgpt/plan.md" })).projectNote).toBeNull();
  });

  it("bad paths and other people's projects are refused", async () => {
    expect((await run(owner, WRITE, { projectId, path: "../x.md", content: "x" })).errors?.[0]?.extensions?.code).toBe("VALIDATION");
    expect((await run(owner, WRITE, { projectId, path: "x.exe", content: "x" })).errors?.[0]?.extensions?.code).toBe("VALIDATION");
    expect((await run(owner, WRITE, { projectId, path: "a.md", content: "x", mode: "wipe" })).errors?.[0]?.extensions?.code).toBe("VALIDATION");
    const foreign = await run(other, WRITE, { projectId, path: "a.md", content: "x" });
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain(foreign.errors?.[0]?.extensions?.code);
    const peek = await run(other, `query L($projectId: ID!) { projectNotes(projectId: $projectId) { path } }`, { projectId });
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain(peek.errors?.[0]?.extensions?.code);
  });
});
