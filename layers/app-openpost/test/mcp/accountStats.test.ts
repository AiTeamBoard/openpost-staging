import { createRequire } from "node:module";
import type { GraphQLSchema, graphql as GraphqlFn } from "graphql";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { AccountStatModel } from "../../models/AccountStat.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AudienceModel } from "../../models/Audience.js";
import { PostStatModel } from "../../models/PostStat.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { RubricModel } from "../../models/Rubric.js";
import { callerOfAgent } from "../../mcp/access.js";
import type { V2Context } from "../../graphql/v2/context.js";
import { OPENPOST_V2_GRAPHQL_TYPES, buildV2Resolvers } from "../../graphql/v2/index.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { WorkflowService } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { runStatsSchedule, statsScheduleOf } from "../../services/statsSchedule.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

const require = createRequire(import.meta.url);
const { makeExecutableSchema } = require("@graphql-tools/schema") as typeof import("@graphql-tools/schema");
const { graphql } = require("graphql") as { graphql: typeof GraphqlFn };

const silent = { info() {}, warn() {}, error() {} };

describe("account stats, updatePublication, and statsOverview", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let schema: GraphQLSchema;
  let workflow: WorkflowService;
  let owner: number;
  let stranger: number;
  let agent: IMcpCaller;
  let projectId: string;
  let audienceId: string;
  let topicId: string;
  let otherProjectTopicId: string;
  let vkId: string;
  let dockerId: string;
  let placeholderId: string;

  const day = (date: string, time = "07:30") => new Date(`2026-12-${date}T${time}:00.000Z`);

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
    const access = createProjectAccess();
    const workerKeys = createWorkerKeys();
    workflow = createWorkflowService({ access });
    setServices({ access, workflow, workerKeys, scheduler: fakeScheduler() });
    server = serverWithTools();
    const typeDefs = ["scalar JSON", ...OPENPOST_V2_GRAPHQL_TYPES, "type Query { _health: String }", "type Mutation { _dummy: String }"].join("\n");
    schema = makeExecutableSchema({ typeDefs, resolvers: buildV2Resolvers() as never });

    owner = await db.fixtures.user();
    stranger = await db.fixtures.user();
    const person = { type: "user" as const, userId: owner, isAdmin: false };
    projectId = String((await db.fixtures.project(owner)).id);
    const otherProjectId = String((await db.fixtures.project(stranger)).id);
    audienceId = String((await AudienceModel.create({ projectId, name: "Рестораторы RU", language: "ru" } as never)).id);
    topicId = String((await RubricModel.create({ projectId, name: "Из индустрии", color: "#2563eb" } as never)).id);
    otherProjectTopicId = String((await RubricModel.create({ projectId: otherProjectId, name: "Чужая тема" } as never)).id);
    vkId = String(
      (await AccountModel.create({
        projectId,
        name: "VK",
        socialNetwork: "vk",
        category: "social",
        url: "https://vk.ru/restoapp",
        audienceId,
        language: "ru",
        credentials: {},
      } as never)).id,
    );
    dockerId = String(
      (await AccountModel.create({
        projectId,
        name: "Docker Hub",
        socialNetwork: "dockerhub",
        category: "listing",
        url: "https://hub.docker.com/r/webresto/restoapp",
        credentials: {},
      } as never)).id,
    );
    placeholderId = String(
      (await AccountModel.create({
        projectId,
        name: "RuTube (нет канала)",
        socialNetwork: "rutube",
        category: "social",
        url: null,
        credentials: {},
      } as never)).id,
    );
    agent = callerOfAgent((await workerKeys.resolve((await workerKeys.issue(person, { name: "stats-agent" })).key))!);
  });

  afterAll(async () => {
    await db.close();
    resetServices();
  });

  beforeEach(async () => {
    await AgentTaskModel.destroy({ where: {} });
    await AccountStatModel.destroy({ where: {} });
    await PostStatModel.destroy({ where: {} });
    await PostVariantModel.destroy({ where: {} });
    await PublicationModel.destroy({ where: {} });
    await ProjectModel.update(
      { settings: { stats: { enabled: true, time: "10:00", includeAccounts: true, accountFrequency: "daily" } } },
      { where: { id: projectId } },
    );
  });

  it("records account stats idempotently and enforces access + validation", async () => {
    expect((await callError(server, agent, "openpost.stats.reportAccount", { accountId: vkId })).message).toMatch(/Nothing to record/);
    expect((await callError(server, agent, "openpost.stats.reportAccount", { accountId: vkId, subscribers: -5 })).message).toMatch(/subscribers/);

    const at = "2026-12-20T07:00:00.000Z";
    const s1 = (await call(server, agent, "openpost.stats.reportAccount", {
      accountId: vkId,
      measuredAt: at,
      source: "public",
      subscribers: 269,
    })) as any;
    expect(s1).toMatchObject({ accountId: vkId, subscribers: 269, source: "public", authorName: "stats-agent" });

    // Same timestamp overwrites cleanly.
    await call(server, agent, "openpost.stats.reportAccount", {
      accountId: vkId,
      measuredAt: at,
      source: "public",
      subscribers: 271,
    });
    const list = (await call(server, agent, "openpost.stats.listAccounts", { accountId: vkId })) as any;
    expect(list.total).toBe(1);
    expect(list.items[0].subscribers).toBe(271);

    // Extra counters without subscribers work for Docker Hub.
    const d1 = (await call(server, agent, "openpost.stats.reportAccount", {
      accountId: dockerId,
      measuredAt: at,
      source: "api",
      extra: { pull_count: 45380 },
    })) as any;
    expect(d1.subscribers).toBeNull();
    expect(d1.extra).toEqual({ pull_count: 45380 });

    // Stranger cannot read.
    const res = await run(stranger, `query { accountStats(projectId: "${projectId}") { id } }`);
    expect(res.errors?.length).toBe(1);
  });

  it("collectAccountStats creates a human task completed by reportAccount", async () => {
    const res = await ok(owner, `mutation C($accountId: ID!) { collectAccountStats(accountId: $accountId) { id type status title payload } }`, {
      accountId: vkId,
    });
    const taskId = res.collectAccountStats.id as string;
    expect(res.collectAccountStats).toMatchObject({ type: "collect_stats", status: "pending" });
    expect(res.collectAccountStats.payload).toMatchObject({ trigger: "human", collectAccount: true, accountId: vkId });

    // Duplicate click returns CONFLICT.
    expect((await run(owner, `mutation C($accountId: ID!) { collectAccountStats(accountId: $accountId) { id } }`, { accountId: vkId })).errors?.[0]?.extensions?.code).toBe("CONFLICT");

    const claimed = (await call(server, agent, "openpost.tasks.claim", { types: ["collect_stats"] })) as any;
    expect(claimed.task.id).toBe(taskId);
    expect((await callError(server, agent, "openpost.tasks.complete", { taskId })).message).toMatch(/reportAccount/);

    const reported = (await call(server, agent, "openpost.stats.reportAccount", { taskId, subscribers: 275, source: "public" })) as any;
    expect(reported).toMatchObject({ accountLeft: false, postsLeft: 0 });
    expect((await AgentTaskModel.findByPk(taskId))!.status).toBe("done");
  });

  it("never collects the place itself for someone else's community, only our posts there", async () => {
    const created = (await call(server, agent, "openpost.accounts.create", {
      projectId,
      name: "Чужое сообщество",
      socialNetwork: "vc",
      category: "blog",
      url: "https://vc.ru/food",
      isOwn: false,
    })) as any;
    expect(created.isOwn).toBe(false);
    // A community is someone else's place unless told otherwise; the rest is ours.
    const forum = (await call(server, agent, "openpost.accounts.create", { projectId, name: "Форум", socialNetwork: "reddit", category: "community" })) as any;
    const own = (await ok(owner, `mutation A($projectId: ID!, $input: AccountInput!) { createAccount(projectId: $projectId, input: $input) { id isOwn } }`, {
      projectId,
      input: { name: "Наш Telegram", socialNetwork: "telegram" },
    })).createAccount;
    expect([forum.isOwn, own.isOwn]).toEqual([false, true]);

    const pub = await PublicationModel.create({ projectId, name: "Объявление" } as never);
    await PostVariantModel.create({
      publicationId: pub.id,
      accountId: created.id,
      content: "hi",
      status: "published",
      externalUrl: "https://vc.ru/food/1",
      publishedAt: day("22", "09:00"),
    } as never);
    await runStatsSchedule(workflow, day("23"), silent);
    const theirs = (await AgentTaskModel.findAll({ where: { projectId, type: "collect_stats" } })).filter((t) =>
      (t.accountIds as string[]).includes(created.id),
    );
    expect(theirs).toHaveLength(1);
    expect((theirs[0].payload as any).posts).toHaveLength(1);
    expect((theirs[0].payload as any).collectAccount).toBeUndefined();

    const refused = await run(owner, `mutation C($accountId: ID!) { collectAccountStats(accountId: $accountId) { id } }`, { accountId: created.id });
    expect(refused.errors?.[0]?.extensions?.code).toBe("VALIDATION");

    // Turning it into our own channel brings the collection back.
    expect((await call(server, agent, "openpost.accounts.update", { id: created.id, isOwn: true })) as any).toMatchObject({ isOwn: true });
    await AccountModel.destroy({ where: { id: [created.id, forum.id, own.id] } });
  });

  it("schedules account collection with posts and standalone, skips URL-less placeholders, respects weekly", async () => {
    const pub = await PublicationModel.create({ projectId, name: "Новость", rubricId: topicId } as never);
    const variant = await PostVariantModel.create({
      publicationId: pub.id,
      accountId: vkId,
      content: "hi",
      status: "published",
      format: "short",
      externalUrl: "https://vk.ru/wall-1_10",
      publishedAt: day("22", "09:00"),
    } as never);
    // Docker Hub already has history so it is eligible for standalone collection.
    await AccountStatModel.create({ accountId: dockerId, measuredAt: day("20"), source: "api", extra: { pull_count: 100 } } as never);

    expect(await runStatsSchedule(workflow, day("23"), silent)).toBe(2);
    const allTasks = await AgentTaskModel.findAll({ where: { projectId, type: "collect_stats" }, order: [["title", "ASC"]] });
    // Placeholder without URL is skipped.
    expect(allTasks.map((t) => (t.payload as any).accountId).sort()).toEqual([dockerId, vkId].sort());

    const vkTask = allTasks.find((t) => (t.payload as any).accountId === vkId)!;
    expect((vkTask.payload as any).collectAccount).toBe(true);
    expect((vkTask.payload as any).posts).toHaveLength(1);

    // Claim both tasks deterministically: verify VK waits for BOTH post report and account report.
    const claimedList: any[] = [];
    for (let i = 0; i < 2; i++) {
      const c = (await call(server, agent, "openpost.tasks.claim", { types: ["collect_stats"] })) as any;
      expect(c).not.toBeNull();
      claimedList.push(c.task);
    }
    const vkClaimed = claimedList.find((t) => t.payload.accountId === vkId)!;
    const dockerClaimed = claimedList.find((t) => t.payload.accountId === dockerId)!;
    expect(vkClaimed).toBeTruthy();
    expect(dockerClaimed).toBeTruthy();

    const pRes = (await call(server, agent, "openpost.stats.report", { taskId: vkClaimed.id, variantId: String(variant.id), views: 50 })) as any;
    expect(pRes).toMatchObject({ postsLeft: 0, accountLeft: true });
    expect((await AgentTaskModel.findByPk(vkClaimed.id))!.status).toBe("claimed");
    const aRes = (await call(server, agent, "openpost.stats.reportAccount", { taskId: vkClaimed.id, subscribers: 280 })) as any;
    expect(aRes).toMatchObject({ postsLeft: 0, accountLeft: false });
    expect((await AgentTaskModel.findByPk(vkClaimed.id))!.status).toBe("done");

    const dRes = (await call(server, agent, "openpost.stats.reportAccount", { taskId: dockerClaimed.id, extra: { pull_count: 105 } })) as any;
    expect(dRes).toMatchObject({ postsLeft: 0, accountLeft: false });
    expect((await AgentTaskModel.findByPk(dockerClaimed.id))!.status).toBe("done");

    // Weekly frequency skips accounts measured < 7 days ago.
    await ProjectModel.update(
      { settings: { stats: { enabled: true, time: "10:00", includeAccounts: true, accountFrequency: "weekly" } } },
      { where: { id: projectId } },
    );
    expect(statsScheduleOf((await ProjectModel.findByPk(projectId))!.settings).accountFrequency).toBe("weekly");
    expect(await runStatsSchedule(workflow, day("24"), silent)).toBe(1); // only post-due VK task, Docker measured 4d ago
    expect(placeholderId).toBeTruthy();
  });

  it("updates publication topic via GraphQL and MCP without resetting approvals, and returns rich statsOverview", async () => {
    const pub = await PublicationModel.create({ projectId, name: "Старый заголовок", rubricId: null } as never);
    const variant = await PostVariantModel.create({
      publicationId: pub.id,
      accountId: vkId,
      content: "text",
      status: "published",
      format: "short",
      externalUrl: "https://vk.ru/clip-1_2",
      publishedAt: day("15", "09:00"),
      approvedAt: day("14", "09:00"),
    } as never);
    await PostStatModel.create({
      variantId: variant.id,
      measuredAt: day("16", "09:00"),
      source: "cabinet",
      views: 120,
      viewers: 95,
      likes: 10,
      comments: 2,
      shares: 1,
      saves: 3,
      clicks: 4,
      follows: 1,
      avgWatchSec: 12.5,
    } as never);
    await AccountStatModel.create({ accountId: vkId, measuredAt: day("15"), source: "public", subscribers: 269 } as never);
    await AccountStatModel.create({ accountId: vkId, measuredAt: day("22"), source: "public", subscribers: 274 } as never);

    // Reject foreign project topic.
    const bad = await run(owner, `mutation U($id: ID!, $input: UpdatePublicationInput!) { updatePublication(id: $id, input: $input) { id } }`, {
      id: String(pub.id),
      input: { topicId: otherProjectTopicId },
    });
    expect(bad.errors?.[0]?.extensions?.code).toBe("VALIDATION");

    // Assign topic via GraphQL.
    const updated = await ok(
      owner,
      `mutation U($id: ID!, $input: UpdatePublicationInput!) { updatePublication(id: $id, input: $input) { id name topicId topic { name color } } }`,
      { id: String(pub.id), input: { name: "Новый заголовок", topicId } },
    );
    expect(updated.updatePublication).toMatchObject({ name: "Новый заголовок", topicId, topic: { name: "Из индустрии", color: "#2563eb" } });
    expect((await PostVariantModel.findByPk(variant.id))!.status).toBe("published");

    // Clear topic via MCP.
    const cleared = (await call(server, agent, "openpost.content.publications.update", { publicationId: String(pub.id), topicId: null })) as any;
    expect(cleared.topicId).toBeNull();
    // Re-assign for overview check.
    await call(server, agent, "openpost.content.publications.update", { publicationId: String(pub.id), topicId });

    const ov = (
      await ok(
        owner,
        `query O($projectId: ID!) {
          statsOverview(projectId: $projectId) {
            total truncated
            rows {
              variantId title rubricId rubricName rubricColor audienceId audienceName language format
              now { day reach views viewers likes comments shares saves clicks follows avgWatchSec engagement source }
              sparkline { day reach }
            }
            accounts { id name audienceName latestStat { subscribers } }
            accountStats { accountId subscribers measuredAt }
            topics { id name color }
            audiences { id name language accountCount }
          }
        }`,
        { projectId },
      )
    ).statsOverview;

    expect(ov.total).toBe(1);
    expect(ov.truncated).toBe(false);
    expect(ov.rows[0]).toMatchObject({
      title: "Новый заголовок",
      rubricId: topicId,
      rubricName: "Из индустрии",
      rubricColor: "#2563eb",
      audienceId,
      audienceName: "Рестораторы RU",
      language: "ru",
      format: "short",
      now: { reach: 120, views: 120, viewers: 95, likes: 10, comments: 2, shares: 1, saves: 3, clicks: 4, follows: 1, avgWatchSec: 12.5, engagement: 16 },
      sparkline: [{ day: 1, reach: 120 }],
    });
    expect(ov.accountStats).toHaveLength(2);
    expect(ov.topics[0].name).toBe("Из индустрии");
    expect(ov.audiences[0]).toMatchObject({ name: "Рестораторы RU", language: "ru", accountCount: 1 });
  });
});
