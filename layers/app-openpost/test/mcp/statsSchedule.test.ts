import { createRequire } from "node:module";
import type { GraphQLSchema, graphql as GraphqlFn } from "graphql";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { PostStatModel } from "../../models/PostStat.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { callerOfAgent } from "../../mcp/access.js";
import type { V2Context } from "../../graphql/v2/context.js";
import { OPENPOST_V2_GRAPHQL_TYPES, buildV2Resolvers } from "../../graphql/v2/index.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { WorkflowService } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { dueDay, runStatsSchedule, statsScheduleOf } from "../../services/statsSchedule.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

const require = createRequire(import.meta.url);
const { makeExecutableSchema } = require("@graphql-tools/schema") as typeof import("@graphql-tools/schema");
const { graphql } = require("graphql") as { graphql: typeof GraphqlFn };

const silent = { info() {}, warn() {}, error() {} };

describe("which collection a post is due for", () => {
  const at = (day: number, numbers = true) => ({ day, numbers });

  it("every day of the first week, once a day", () => {
    expect(dueDay(0, [])).toBeNull();
    expect(dueDay(1, [])).toBe(1);
    expect(dueDay(7, [at(6)])).toBe(7);
    expect(dueDay(3, [at(3, false)])).toBeNull();
    expect(dueDay(8, [])).toBeNull();
  });

  it("then on day 30 and day 90, retried until there are numbers", () => {
    expect(dueDay(29, [])).toBeNull();
    expect(dueDay(30, [at(7)])).toBe(30);
    expect(dueDay(33, [at(30, false)])).toBe(30);
    expect(dueDay(33, [at(31)])).toBeNull();
    expect(dueDay(37, [])).toBeNull();
    expect(dueDay(90, [at(31)])).toBe(90);
    expect(dueDay(95, [at(92)])).toBeNull();
    expect(dueDay(104, [])).toBeNull();
  });
});

describe("scheduled collection of post statistics", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let schema: GraphQLSchema;
  let workflow: WorkflowService;
  let owner: number;
  let stranger: number;
  let agent: IMcpCaller;
  let projectId: string;
  let vk: string;
  let tg: string;

  // 10:00 in Europe/Moscow is 07:00 UTC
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

  const SAVE = `mutation S($id: ID!, $input: ProjectInput!) { updateProject(id: $id, input: $input) { statsSchedule { enabled time } } }`;
  const BOARD = `query B($projectId: ID!) { statsBoard(projectId: $projectId) {
    variantId title accountName ageDays now { day reach engagement } day1 { day reach } day7 { day reach } day30 { day reach } } }`;
  const TASKS = `query T($filter: TaskFilterInput) { tasks(filter: $filter) { items { id type source title } } }`;

  const post = async (accountId: string, name: string, publishedAt: Date, extra: Record<string, unknown> = {}) => {
    const publication = await PublicationModel.create({ projectId, name } as never);
    const variant = await PostVariantModel.create({
      publicationId: publication.id,
      accountId,
      content: "x",
      status: "published",
      externalUrl: `https://example.org/${encodeURIComponent(name)}`,
      publishedAt,
      ...extra,
    } as never);
    return String(variant.id);
  };
  const tasks = (status = "pending") => AgentTaskModel.findAll({ where: { projectId, type: "collect_stats", status }, order: [["id", "ASC"]] });
  const postsOf = (task: AgentTaskModel) => (task.payload as any).posts as Array<{ variantId: string; day: number }>;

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
    const account = async (name: string, socialNetwork: string) =>
      String((await AccountModel.create({ projectId, name, socialNetwork, category: "social", credentials: {} } as never)).id);
    vk = await account("VK", "vk");
    tg = await account("Канал", "telegram");
    agent = callerOfAgent((await workerKeys.resolve((await workerKeys.issue(person, { name: "stats-agent" })).key))!);
  });

  afterAll(async () => {
    await db.close();
    resetServices();
  });

  beforeEach(async () => {
    await AgentTaskModel.destroy({ where: {} });
    await PostStatModel.destroy({ where: {} });
    await PostVariantModel.destroy({ where: {} });
    await ProjectModel.update({ settings: { stats: { enabled: true, time: "10:00" } } }, { where: { id: projectId } });
  });

  it("is off until a person switches it on, and keeps the other settings", async () => {
    await ProjectModel.update({ settings: { notify: { telegramChatIds: ["1"] } } }, { where: { id: projectId } });
    await post(vk, "a", day("20"));
    expect(await runStatsSchedule(workflow, day("23"), silent)).toBe(0);

    expect((await run(owner, SAVE, { id: projectId, input: { statsSchedule: { enabled: true, time: "25:00" } } })).errors?.[0]?.extensions?.code).toBe("VALIDATION");
    expect((await run(stranger, SAVE, { id: projectId, input: { statsSchedule: { enabled: true } } })).errors?.length).toBe(1);
    const saved = await ok(owner, SAVE, { id: projectId, input: { statsSchedule: { enabled: true, time: "09:30" } } });
    expect(saved.updateProject.statsSchedule).toEqual({ enabled: true, time: "09:30" });
    const settings = (await ProjectModel.findByPk(projectId))!.settings as any;
    expect(settings.notify.telegramChatIds).toEqual(["1"]);
    expect(await runStatsSchedule(workflow, day("23"), silent)).toBe(1);
  });

  it("once a day after the set time makes one task per platform with the posts that are due", async () => {
    const fresh = await post(vk, "свежий", day("22", "09:00"));
    const week = await post(vk, "недельный", day("16", "09:00"));
    await post(vk, "сегодня", day("23", "05:00"));
    await post(vk, "восьмой день", day("15", "09:00"));
    await post(vk, "без ссылки", day("22", "09:00"), { externalUrl: null });
    await post(vk, "черновик", day("22", "09:00"), { status: "draft" });
    const telegram = await post(tg, "в канале", day("20", "09:00"));

    expect(await runStatsSchedule(workflow, day("23", "06:59"), silent)).toBe(0); // 09:59 in Moscow
    expect(await runStatsSchedule(workflow, day("23"), silent)).toBe(2);
    expect(await runStatsSchedule(workflow, day("23", "12:00"), silent)).toBe(0);
    expect(statsScheduleOf((await ProjectModel.findByPk(projectId))!.settings).lastRun).toBe("2026-12-23");

    const [first, second] = await tasks();
    expect(first.title).toBe("Сбор статистики: VK — 2 поста, 23.12");
    expect(first.accountIds).toEqual([vk]);
    expect(first.variantId).toBeNull();
    expect(postsOf(first)).toMatchObject([{ variantId: week, day: 7 }, { variantId: fresh, day: 1 }]);
    expect(first.instructions).toContain(fresh);
    expect(second.title).toBe("Сбор статистики: Канал — 1 пост, 23.12");
    expect(postsOf(second)).toMatchObject([{ variantId: telegram, day: 3 }]);

    // next day: what nobody took is replaced
    expect(await runStatsSchedule(workflow, day("24"), silent)).toBeGreaterThan(0);
    expect((await AgentTaskModel.findByPk(first.id))!.status).toBe("cancelled");
    expect((await tasks()).flatMap(postsOf).map((p) => p.variantId)).not.toContain(week); // day 8
  });

  it("shows as its own system task, after the other work in the queue", async () => {
    const variantId = await post(vk, "пост", day("22", "09:00"));
    await runStatsSchedule(workflow, day("23"), silent);
    const manual = await workflow.createTask({ type: "user", userId: owner, isAdmin: false }, { projectId, type: "generate", title: "Текст", accountIds: [vk] });

    const all = (await ok(owner, TASKS, { filter: { projectId, type: ["collect_stats"] } })).tasks.items;
    expect(all).toMatchObject([{ source: "auto" }]);
    expect((await ok(owner, TASKS, { filter: { projectId, source: "auto" } })).tasks.items.map((t: any) => t.type)).toEqual(["collect_stats"]);
    expect((await ok(owner, TASKS, { filter: { projectId, source: "human" } })).tasks.items.map((t: any) => t.type)).toEqual(["generate"]);

    // created earlier, taken later
    const first = (await call(server, agent, "openpost.tasks.claim", {})) as any;
    expect(first.task.id).toBe(manual.id);
    const next = (await call(server, agent, "openpost.tasks.claim", {})) as any;
    expect(next.task.type).toBe("collect_stats");
    expect(next.task.payload.posts[0].variantId).toBe(variantId);
  });

  it("is closed by a report for every post", async () => {
    const one = await post(vk, "первый", day("21", "09:00"));
    const two = await post(vk, "второй", day("22", "09:00"));
    const gone = await post(vk, "удалённый", day("22", "10:00"));
    const other = await post(tg, "чужой для задания", day("10", "09:00"));
    await runStatsSchedule(workflow, day("23"), silent);
    const claimed = (await call(server, agent, "openpost.tasks.claim", {})) as any;
    const taskId = claimed.task.id as string;

    expect((await callError(server, agent, "openpost.stats.report", { taskId, views: 1 })).message).toMatch(/variantId is required/);
    expect((await callError(server, agent, "openpost.stats.report", { taskId, variantId: other, views: 1 })).message).toMatch(/another post/);
    expect((await callError(server, agent, "openpost.tasks.complete", { taskId })).message).toMatch(/Report every post/);

    expect(await call(server, agent, "openpost.stats.report", { taskId, variantId: one, views: 10 })).toMatchObject({ postsLeft: 2 });
    await PostVariantModel.update({ status: "cancelled" }, { where: { id: gone } });
    expect(await call(server, agent, "openpost.stats.report", { taskId, variantId: two, note: "нет входа" })).toMatchObject({ postsLeft: 0 });
    const task = (await AgentTaskModel.findByPk(taskId))!;
    expect(task.status).toBe("done");
    expect(task.result).toMatchObject({ posts: 2 });
  });

  it("is dropped when none of its posts is out any more", async () => {
    const id = await post(vk, "снят", day("22", "09:00"));
    await runStatsSchedule(workflow, day("23"), silent);
    await PostVariantModel.update({ status: "cancelled" }, { where: { id } });
    expect(await call(server, agent, "openpost.tasks.claim", {})).toBeNull();
    expect(await tasks("cancelled")).toHaveLength(1);
  });

  it("cannot be made by hand", async () => {
    const id = await post(vk, "руками", day("22", "09:00"));
    const person = { type: "user" as const, userId: owner, isAdmin: false };
    await expect(
      workflow.createTask(person, { projectId, type: "collect_stats", title: "x", payload: { posts: [{ variantId: id }] } }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("puts the posts side by side at the same ages", async () => {
    const id = await post(vk, "рост", day("01", "09:00"));
    const empty = await post(tg, "без замеров", day("02", "09:00"));
    for (const [date, views, likes] of [["02", 50, 1], ["08", 200, 4], ["31", 320, 6]] as const) {
      await PostStatModel.create({ variantId: id, measuredAt: day(date), source: "public", views, likes } as never);
    }
    const board = (await ok(owner, BOARD, { projectId })).statsBoard;
    expect(board.map((r: any) => r.variantId)).toEqual([empty, id]);
    expect(board[0]).toMatchObject({ now: null, day7: null, accountName: "Канал" });
    expect(board[1]).toMatchObject({
      title: "рост",
      now: { day: 30, reach: 320, engagement: 6 },
      day1: { day: 1, reach: 50 },
      day7: { day: 7, reach: 200 },
      day30: { day: 30, reach: 320 },
    });
    expect((await run(stranger, BOARD, { projectId })).errors?.length).toBe(1);
  });
});
