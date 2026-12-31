import { createRequire } from "node:module";
import type { GraphQLSchema, graphql as GraphqlFn } from "graphql";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { PostStatModel } from "../../models/PostStat.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { callerOfAgent } from "../../mcp/access.js";
import type { V2Context } from "../../graphql/v2/context.js";
import { OPENPOST_V2_GRAPHQL_TYPES, buildV2Resolvers } from "../../graphql/v2/index.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

const require = createRequire(import.meta.url);
const { makeExecutableSchema } = require("@graphql-tools/schema") as typeof import("@graphql-tools/schema");
const { graphql } = require("graphql") as { graphql: typeof GraphqlFn };

describe("post statistics: the button, the collect_stats task and the report", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let schema: GraphQLSchema;
  let owner: number;
  let stranger: number;
  let agent: IMcpCaller;
  let secondAgent: IMcpCaller;
  let projectId: string;
  let accountId: string;
  let publishedId: string;
  let draftId: string;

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

  const COLLECT = `mutation C($variantId: ID!) { collectVariantStats(variantId: $variantId) { id type status title instructions } }`;
  const VARIANT = `query V($id: ID!) { variant(id: $id) { openTaskId statsTaskId latestStat { views likes source note } stats { views measuredAt } } }`;

  const newVariant = async (status: string, externalUrl: string | null) => {
    const publication = await PublicationModel.create({ projectId, name: "Новость недели" } as never);
    const variant = await PostVariantModel.create({ publicationId: publication.id, accountId, content: "x", status, externalUrl } as never);
    return String(variant.id);
  };

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    const access = createProjectAccess();
    const workerKeys = createWorkerKeys();
    setServices({ access, workflow: createWorkflowService({ access }), workerKeys, scheduler: fakeScheduler() });
    server = serverWithTools();
    const typeDefs = ["scalar JSON", ...OPENPOST_V2_GRAPHQL_TYPES, "type Query { _health: String }", "type Mutation { _dummy: String }"].join("\n");
    schema = makeExecutableSchema({ typeDefs, resolvers: buildV2Resolvers() as never });

    owner = await db.fixtures.user();
    stranger = await db.fixtures.user();
    const person = { type: "user" as const, userId: owner, isAdmin: false };
    projectId = String((await db.fixtures.project(owner)).id);
    accountId = String((await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} })).id);
    const callerFor = async (name: string) => callerOfAgent((await workerKeys.resolve((await workerKeys.issue(person, { name })).key))!);
    agent = await callerFor("stats-agent");
    secondAgent = await callerFor("other-agent");
    publishedId = await newVariant("published", "https://vk.ru/wall-1_2");
    draftId = await newVariant("draft", null);
  });

  afterAll(async () => {
    await db.close();
    resetServices();
  });

  it("asks an agent once, only for a published post of one's own project", async () => {
    expect((await run(owner, COLLECT, { variantId: draftId })).errors?.[0]?.extensions?.code).toBe("VALIDATION");
    expect((await run(stranger, COLLECT, { variantId: publishedId })).errors?.[0]?.extensions?.code).toBe("NOT_FOUND");

    const task = (await ok(owner, COLLECT, { variantId: publishedId })).collectVariantStats;
    expect(task).toMatchObject({ type: "collect_stats", status: "pending", title: "Статистика: Новость недели — VK" });
    expect(task.instructions).toContain("https://vk.ru/wall-1_2");
    expect((await run(owner, COLLECT, { variantId: publishedId })).errors?.[0]?.extensions?.code).toBe("CONFLICT");

    // it is not work on the post: no «the agent is working on it», only the statistics marker
    const variant = (await ok(owner, VARIANT, { id: publishedId })).variant;
    expect(variant).toMatchObject({ openTaskId: null, statsTaskId: task.id, latestStat: null, stats: [] });
  });

  it("the agent claims it, cannot close it empty-handed, reports and is done", async () => {
    const claimed = (await call(server, agent, "openpost.tasks.claim", { types: ["collect_stats"] })) as any;
    const taskId = claimed.task.id as string;
    expect(claimed.task.payload.url).toBe("https://vk.ru/wall-1_2");
    expect(claimed.reporting.suggestedStages.map((s: any) => s.key)).toEqual(["open", "read", "report"]);

    expect((await callError(server, agent, "openpost.tasks.complete", { taskId })).message).toMatch(/VALIDATION.*stats\.report/);
    expect((await callError(server, secondAgent, "openpost.stats.report", { taskId, views: 1 })).message).toMatch(/LEASE_LOST/);
    expect((await callError(server, agent, "openpost.stats.report", { taskId })).message).toMatch(/Nothing to record/);
    expect((await callError(server, agent, "openpost.stats.report", { taskId, views: -1 })).message).toMatch(/views/);

    const stat = (await call(server, agent, "openpost.stats.report", {
      taskId,
      views: 120,
      likes: 0,
      extra: { reachFollowers: 12 },
    })) as any;
    expect(stat).toMatchObject({ variantId: publishedId, taskId, views: 120, likes: 0, comments: null, source: "cabinet", url: "https://vk.ru/wall-1_2", authorName: "stats-agent" });
    const task = (await AgentTaskModel.findByPk(taskId))!;
    expect(task.status).toBe("done");
    expect(task.result).toMatchObject({ statId: stat.id, views: 120, likes: 0 });

    const variant = (await ok(owner, VARIANT, { id: publishedId })).variant;
    expect(variant).toMatchObject({ statsTaskId: null, latestStat: { views: 120, likes: 0, source: "cabinet" } });
  });

  it("keeps a history; the same moment again overwrites instead of adding", async () => {
    const measuredAt = "2026-12-01T10:00:00.000Z";
    await call(server, agent, "openpost.stats.report", { variantId: publishedId, measuredAt, source: "public", views: 40 });
    await call(server, agent, "openpost.stats.report", { variantId: publishedId, measuredAt, source: "public", views: 41 });
    const list = (await call(server, agent, "openpost.stats.list", { variantId: publishedId })) as any;
    expect(list.total).toBe(2);
    expect(list.items.map((s: any) => s.views)).toEqual([120, 41]); // newest first
    const project = (await call(server, agent, "openpost.stats.list", { projectId })) as any;
    expect(project.total).toBe(2);
    const variant = (await ok(owner, VARIANT, { id: publishedId })).variant;
    expect(variant.stats.map((s: any) => s.views)).toEqual([41, 120]); // oldest first
    expect(variant.latestStat.views).toBe(120);
  });

  it("refuses unpublished posts, future dates and other people's posts", async () => {
    expect((await callError(server, agent, "openpost.stats.report", { variantId: draftId, views: 1 })).message).toMatch(/not published/);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect((await callError(server, agent, "openpost.stats.report", { variantId: publishedId, measuredAt: future, views: 1 })).message).toMatch(/future/);
    const outsider = createWorkerKeys();
    const key = await outsider.issue({ type: "user", userId: stranger, isAdmin: false }, { name: "outsider" });
    const outsiderCaller = callerOfAgent((await outsider.resolve(key.key))!);
    expect((await callError(server, outsiderCaller, "openpost.stats.report", { variantId: publishedId, views: 1 })).message).toMatch(/NOT_FOUND/);
    expect((await callError(server, outsiderCaller, "openpost.stats.list", { projectId })).message).toMatch(/NOT_FOUND/);
  });

  it("drops the task when the post is no longer published, and the measurements go with the post", async () => {
    const id = await newVariant("published", "https://t.me/x/1");
    const task = (await ok(owner, COLLECT, { variantId: id })).collectVariantStats;
    await PostVariantModel.update({ status: "cancelled" }, { where: { id } });
    expect(await call(server, agent, "openpost.tasks.claim", { types: ["collect_stats"] })).toBeNull();
    expect((await AgentTaskModel.findByPk(task.id))!.status).toBe("cancelled");

    await PostVariantModel.destroy({ where: { id: publishedId } });
    expect(await PostStatModel.count({ where: { variantId: publishedId } })).toBe(0);
  });
});
