import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GraphQLSchema, graphql as GraphqlFn } from "graphql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { createLocalDiskStorage, createMediaService } from "../../services/media/index.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createPlanScheduler } from "../../services/scheduler/PlanSchedulerImpl.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { AgentActor, WorkerKeys } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import type { V2Context } from "./context.js";
import { OPENPOST_V2_GRAPHQL_TYPES, OPENPOST_V2_QUERIES, buildV2Resolvers } from "./index.js";

// @graphql-tools loads graphql through require(); use that same instance (one realm), as Apollo does.
const require = createRequire(import.meta.url);
const { makeExecutableSchema } = require("@graphql-tools/schema") as typeof import("@graphql-tools/schema");
const { graphql } = require("graphql") as { graphql: typeof GraphqlFn };

let db: Awaited<ReturnType<typeof createTestDb>>;
let schema: GraphQLSchema;
let mediaRoot: string;

/** WorkerKeys is agent D's; this fake keeps the contract: plaintext once, only hash + prefix stored. */
function fakeWorkerKeys(): WorkerKeys {
  const newKey = () => `opw_${randomBytes(32).toString("base64url")}`;
  const hash = (key: string) => createHash("sha256").update(key).digest("hex");
  return {
    async issue(actor, input) {
      const key = newKey();
      const row = await AgentWorkerModel.create({
        ownerId: actor.type === "user" ? actor.userId : actor.ownerId,
        name: input.name,
        keyHash: hash(key),
        keyPrefix: key.slice(0, 12),
        status: "active",
        allowedProjectIds: input.allowedProjectIds ?? [],
      } as never);
      return { workerId: String(row.id), key };
    },
    async rotate(_actor, workerId) {
      const key = newKey();
      await AgentWorkerModel.update({ keyHash: hash(key), keyPrefix: key.slice(0, 12) }, { where: { id: workerId } });
      return { key };
    },
    async setStatus(_actor, workerId, status) {
      await AgentWorkerModel.update({ status }, { where: { id: workerId } });
    },
    async resolve() {
      return null;
    },
  };
}

/** Same assembly as app-graphql: custom types (with `extend type`) before the root types. */
function buildSchema(): GraphQLSchema {
  const typeDefs = ["scalar JSON", ...OPENPOST_V2_GRAPHQL_TYPES, "type Query { _health: String }", "type Mutation { _dummy: String }"].join("\n");
  return makeExecutableSchema({ typeDefs, resolvers: buildV2Resolvers() as never });
}

function ctx(userId: number | null): V2Context {
  const UserAP = {
    async findByPk(pk: number) {
      const [rows] = (await db.sequelize.query("SELECT is_administrator FROM userap WHERE id = ?", { replacements: [pk] })) as [
        Array<{ is_administrator: number }>,
        unknown,
      ];
      return rows[0] ? { isAdministrator: !!rows[0].is_administrator } : null;
    },
  };
  return {
    req: {
      headers: {},
      cookies: {},
      user: userId == null ? null : { id: String(userId), email: "", name: "", timezone: "UTC", language: "ru" },
      appManager: { sequelize: { models: { UserAP } } },
    } as unknown as V2Context["req"],
  };
}

async function gql(userId: number | null, source: string, variableValues: Record<string, unknown> = {}) {
  return graphql({ schema, source, variableValues, contextValue: ctx(userId) });
}

/** Runs an operation and returns data, failing the test on errors. */
async function ok(userId: number | null, source: string, variables: Record<string, unknown> = {}): Promise<any> {
  const res = await gql(userId, source, variables);
  if (res.errors?.length) throw new Error(`GraphQL errors: ${res.errors.map((e) => `${e.extensions?.code}: ${e.message}`).join("; ")}`);
  return res.data;
}

async function errCode(userId: number | null, source: string, variables: Record<string, unknown> = {}) {
  const res = await gql(userId, source, variables);
  expect(res.errors?.length, "expected an error").toBeTruthy();
  return res.errors![0].extensions?.code;
}

async function world() {
  const userId = await db.fixtures.user();
  const project = await db.fixtures.project(userId);
  const projectId = String(project.id);
  const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: { token: "SECRET-VK" } } as never);
  const tg = await AccountModel.create({ projectId, name: "TG", socialNetwork: "telegram", category: "social", credentials: { token: "SECRET-TG" } } as never);
  const worker = await AgentWorkerModel.create({ ownerId: userId, name: "bot", keyPrefix: "opw_x", keyHash: randomBytes(16).toString("hex") } as never);
  const agent: AgentActor = { type: "agent", workerId: String(worker.id), ownerId: userId, allowedProjectIds: [] };
  return { userId, projectId, vkId: String(vk.id), tgId: String(tg.id), agent };
}

async function agentPublication(w: Awaited<ReturnType<typeof world>>) {
  return createWorkflowService().createPublication({ type: "user", userId: w.userId, isAdmin: false }, {
    projectId: w.projectId,
    name: "Летнее меню",
    submit: true,
    variants: [
      { accountId: w.vkId, revision: { content: "VK v1" } },
      { accountId: w.tgId, revision: { content: "TG v1" } },
    ],
  });
}

beforeAll(async () => {
  db = await createTestDb();
  mediaRoot = mkdtempSync(join(tmpdir(), "openpost-v2-gql-"));
  const access = createProjectAccess();
  const workflow = createWorkflowService({ access });
  const storage = createLocalDiskStorage(mediaRoot);
  setServices({
    access,
    workflow,
    storage,
    media: createMediaService({ storage, access }),
    scheduler: createPlanScheduler({ workflow: () => workflow, access: () => access, log: { info() {}, warn() {}, error() {} } }),
    workerKeys: fakeWorkerKeys(),
  });
  schema = buildSchema();
});

afterAll(async () => {
  resetServices();
  await db.close();
  rmSync(mediaRoot, { recursive: true, force: true });
});

const VARIANT_FIELDS = `id status currentRevisionId currentRevisionNumber approvedRevisionId openTaskId account { id name } publication { id name }`;

describe("auth", () => {
  it("rejects unauthenticated calls with UNAUTHENTICATED", async () => {
    const w = await world();
    expect(await errCode(null, `{ projects { id } }`)).toBe("UNAUTHENTICATED");
    expect(await errCode(null, `query($id: ID!) { project(id: $id) { id } }`, { id: w.projectId })).toBe("UNAUTHENTICATED");
    expect(await errCode(null, `mutation { createProject(input: { name: "x" }) { id } }`)).toBe("UNAUTHENTICATED");
    expect(await errCode(null, `{ workers { id } }`)).toBe("UNAUTHENTICATED");
  });

  it("a user cannot see or change another owner's project", async () => {
    const a = await world();
    const pub = await agentPublication(a);
    const stranger = await db.fixtures.user();

    const list = await ok(stranger, `{ projects { id } }`);
    expect(list.projects.map((p: { id: string }) => p.id)).not.toContain(a.projectId);
    expect(await errCode(stranger, `query($id: ID!) { project(id: $id) { id } }`, { id: a.projectId })).toBe("NOT_FOUND");
    expect(
      await errCode(stranger, `mutation($id: ID!) { updateProject(id: $id, input: { name: "pwned" }) { id } }`, { id: a.projectId }),
    ).toBe("NOT_FOUND");
    expect(await errCode(stranger, `mutation($id: ID!) { deleteProject(id: $id) }`, { id: a.projectId })).toBe("NOT_FOUND");
    expect(await errCode(stranger, `query($p: ID!) { accounts(projectId: $p) { id } }`, { p: a.projectId })).toBe("NOT_FOUND");
    expect(
      await errCode(stranger, `mutation($p: ID!) { createAccount(projectId: $p, input: { name: "x", socialNetwork: "vk" }) { id } }`, {
        p: a.projectId,
      }),
    ).toBe("NOT_FOUND");
    const v = pub.variants[0];
    expect(
      await errCode(stranger, `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { id } }`, {
        v: v.id,
        r: v.currentRevisionId,
      }),
    ).toBe("NOT_FOUND");
    expect(await errCode(stranger, `query($id: ID!) { publication(id: $id) { id } }`, { id: pub.id })).toBe("NOT_FOUND");

    const stillMine = await ok(a.userId, `query($id: ID!) { project(id: $id) { name } }`, { id: a.projectId });
    expect(stillMine.project.name).toBe("Test project");
  });

  it("an admin sees every project", async () => {
    const a = await world();
    const admin = await db.fixtures.user({ isAdmin: true });
    const data = await ok(admin, `{ projects { id } }`);
    expect(data.projects.map((p: { id: string }) => p.id)).toContain(a.projectId);
  });
});

describe("projects, accounts, topics", () => {
  it("project CRUD with counters", async () => {
    const userId = await db.fixtures.user();
    const created = await ok(
      userId,
      `mutation { createProject(input: { name: "Кофейня", timezone: "Europe/Moscow", description: "d", agentPrompt: "p" }) { id ownerId timezone agentPrompt counters { tasksOpen pendingReview needsHelp publishedLast7d } } }`,
    );
    expect(created.createProject).toMatchObject({ ownerId: userId, timezone: "Europe/Moscow", agentPrompt: "p" });
    expect(created.createProject.counters).toEqual({ tasksOpen: 0, pendingReview: 0, needsHelp: 0, publishedLast7d: 0 });
    expect(await errCode(userId, `mutation { createProject(input: { name: "x", timezone: "Mars/Base" }) { id } }`)).toBe("VALIDATION");

    const w = await world();
    await agentPublication(w);
    const data = await ok(w.userId, `query($id: ID!) { project(id: $id) { networks counters { pendingReview tasksOpen } } }`, { id: w.projectId });
    expect(data.project.counters.pendingReview).toBe(2);
    expect(data.project.networks).toEqual(["vk", "telegram"]);
  });

  it("never exposes account credentials", async () => {
    const w = await world();
    // The schema has no such field…
    const fields = await ok(w.userId, `{ __type(name: "Account") { fields { name } } }`);
    expect(fields.__type.fields.map((f: { name: string }) => f.name)).not.toContain("credentials");
    // …and the resolvers never return it (even to a client asking for every field).
    const raw = (await OPENPOST_V2_QUERIES.accounts(undefined, { projectId: w.projectId }, ctx(w.userId))) as object[];
    expect(raw.length).toBe(2);
    for (const a of raw) expect(a).not.toHaveProperty("credentials");
    expect(JSON.stringify(raw)).not.toContain("SECRET");
    const groups = await OPENPOST_V2_QUERIES.accountGroups(undefined, { projectId: w.projectId }, ctx(w.userId));
    expect(JSON.stringify(groups)).not.toContain("SECRET");

    const created = await ok(
      w.userId,
      `mutation($p: ID!) { createAccount(projectId: $p, input: { name: "2GIS", socialNetwork: "twogis", url: "https://2gis.ru/x", cadence: "once" }) { id category url isActive failedCount lastPublishedAt } }`,
      { p: w.projectId },
    );
    expect(created.createAccount).toMatchObject({ category: "listing", isActive: true, failedCount: 0, lastPublishedAt: null });
    const grouped = await ok(w.userId, `query($p: ID!) { accountGroups(projectId: $p) { category accounts { name } } }`, { p: w.projectId });
    expect(grouped.accountGroups.map((g: { category: string }) => g.category)).toEqual(["listing", "social", "blog", "community"]);
    expect(grouped.accountGroups[0].accounts).toEqual([{ name: "2GIS" }]);
    const row = await AccountModel.findByPk(created.createAccount.id);
    expect(row!.credentials).toEqual({});
  });

  it("topics CRUD", async () => {
    const w = await world();
    const t = await ok(
      w.userId,
      `mutation($p: ID!) { createTopic(projectId: $p, input: { name: "Анонс", prompt: "Анонсируй", expectedOutput: "пост", formats: ["text", "image"] }) { id formats } }`,
      { p: w.projectId },
    );
    expect(t.createTopic.formats).toEqual(["text", "image"]);
    expect(
      await errCode(w.userId, `mutation($id: ID!) { updateTopic(id: $id, input: { formats: ["hologram"] }) { id } }`, { id: t.createTopic.id }),
    ).toBe("VALIDATION");
    await ok(w.userId, `mutation($id: ID!) { updateTopic(id: $id, input: { name: "Акция" }) { id } }`, { id: t.createTopic.id });
    const list = await ok(w.userId, `query($p: ID!) { topics(projectId: $p) { name } }`, { p: w.projectId });
    expect(list.topics).toEqual([{ name: "Акция" }]);
    expect(await ok(w.userId, `mutation($id: ID!) { deleteTopic(id: $id) }`, { id: t.createTopic.id })).toEqual({ deleteTopic: true });
  });
});

describe("content plans", () => {
  it("schedule round-trip, nextRuns, reschedule, runs", async () => {
    const w = await world();
    const created = await ok(
      w.userId,
      `mutation($p: ID!, $a: [ID!]) {
        createContentPlan(projectId: $p, input: {
          name: "Блог", brief: "Статья недели", accountIds: $a, formats: ["text"],
          schedule: { frequency: "weekly", time: "10:00", weekdays: [1, 3] }
        }) { id cron schedule { frequency time weekdays monthDay } nextRuns nextRunAt accounts { id } }
      }`,
      { p: w.projectId, a: [w.vkId] },
    );
    const plan = created.createContentPlan;
    expect(plan.cron).toBe("0 10 * * 1,3");
    expect(plan.schedule).toEqual({ frequency: "weekly", time: "10:00", weekdays: [1, 3], monthDay: null });
    expect(plan.nextRuns).toHaveLength(3);
    expect(plan.nextRunAt).toBe(plan.nextRuns[0]); // scheduler.reschedule ran
    expect(plan.accounts).toEqual([{ id: w.vkId }]);

    const custom = await ok(w.userId, `mutation($id: ID!) { updateContentPlan(id: $id, input: { cron: "*/30 9-18 * * 1-5" }) { cron schedule { frequency } } }`, {
      id: plan.id,
    });
    expect(custom.updateContentPlan).toEqual({ cron: "*/30 9-18 * * 1-5", schedule: null });

    const monthly = await ok(
      w.userId,
      `mutation($id: ID!) { updateContentPlan(id: $id, input: { schedule: { frequency: "monthly", time: "08:05", monthDay: 15 } }) { cron schedule { frequency time monthDay } } }`,
      { id: plan.id },
    );
    expect(monthly.updateContentPlan).toEqual({ cron: "5 8 15 * *", schedule: { frequency: "monthly", time: "08:05", monthDay: 15 } });

    const preview = await ok(w.userId, `query($p: ID!) { previewCron(projectId: $p, schedule: { frequency: "daily", time: "07:30" }) { cron nextRuns } }`, {
      p: w.projectId,
    });
    expect(preview.previewCron.cron).toBe("30 7 * * *");
    expect(preview.previewCron.nextRuns).toHaveLength(3);

    expect(
      await errCode(w.userId, `mutation($id: ID!) { updateContentPlan(id: $id, input: { cron: "0 10 * * 1", schedule: { frequency: "daily", time: "10:00" } }) { id } }`, {
        id: plan.id,
      }),
    ).toBe("VALIDATION");
    expect(await errCode(w.userId, `mutation($id: ID!) { updateContentPlan(id: $id, input: { cron: "nope" }) { id } }`, { id: plan.id })).toBe("VALIDATION");

    // accounts and topic must belong to the project
    const other = await world();
    expect(
      await errCode(w.userId, `mutation($id: ID!, $a: [ID!]) { updateContentPlan(id: $id, input: { accountIds: $a }) { id } }`, {
        id: plan.id,
        a: [other.vkId],
      }),
    ).toBe("VALIDATION");

    const run = await ok(w.userId, `mutation($id: ID!) { runPlanNow(id: $id) { taskId task { type planId source } } }`, { id: plan.id });
    expect(run.runPlanNow.task).toEqual({ type: "generate", planId: plan.id, source: "plan" });
    const history = await ok(w.userId, `query($id: ID!) { contentPlan(id: $id) { lastRunAt runs { id } } }`, { id: plan.id });
    expect(history.contentPlan.runs).toEqual([{ id: run.runPlanNow.taskId }]);
    expect(history.contentPlan.lastRunAt).toBeTruthy();

    await ok(w.userId, `mutation($id: ID!) { updateContentPlan(id: $id, input: { isActive: false }) { id } }`, { id: plan.id });
    expect((await ContentPlanModel.findByPk(plan.id))!.nextRunAt).toBeNull();
  });
});

describe("audiences", () => {
  it("CRUD; accounts take the audience's language and follow its changes; scoped to the project", async () => {
    const w = await world();
    const created = (
      await ok(
        w.userId,
        `mutation($p: ID!) { createAudience(projectId: $p, input: { name: "Англоговорящие рестораторы", description: "Владельцы ресторанов", language: "EN" }) { id name description language } }`,
        { p: w.projectId },
      )
    ).createAudience;
    expect(created).toMatchObject({ name: "Англоговорящие рестораторы", description: "Владельцы ресторанов", language: "en" });

    await ok(w.userId, `mutation($id: ID!, $au: ID) { updateAccount(id: $id, input: { audienceId: $au }) { id } }`, { id: w.tgId, au: created.id });
    const withAccounts = await ok(w.userId, `query($p: ID!) { audiences(projectId: $p) { id accounts { id language } } }`, { p: w.projectId });
    expect(withAccounts.audiences).toEqual([{ id: created.id, accounts: [{ id: w.tgId, language: "en" }] }]);

    await ok(w.userId, `mutation($id: ID!) { updateAudience(id: $id, input: { language: "es" }) { id } }`, { id: created.id });
    expect((await AccountModel.findByPk(w.tgId))!.language).toBe("es");

    // AccountInput has no language (the audience's only); another project's audience is refused.
    const other = await world();
    const foreign = (
      await ok(other.userId, `mutation($p: ID!) { createAudience(projectId: $p, input: { name: "X" }) { id } }`, { p: other.projectId })
    ).createAudience;
    expect(
      await errCode(w.userId, `mutation($id: ID!, $au: ID) { updateAccount(id: $id, input: { audienceId: $au }) { id } }`, { id: w.vkId, au: foreign.id }),
    ).toBe("NOT_FOUND");
    expect(await errCode(other.userId, `query($p: ID!) { audiences(projectId: $p) { id } }`, { p: w.projectId })).toBeTruthy();
    expect(await errCode(other.userId, `mutation($id: ID!) { deleteAudience(id: $id) }`, { id: created.id })).toBe("NOT_FOUND");

    await ok(w.userId, `mutation($id: ID!) { deleteAudience(id: $id) }`, { id: created.id });
    const tg = (await AccountModel.findByPk(w.tgId))!;
    expect([tg.audienceId, tg.language]).toEqual([null, null]);
  });
});

describe("post types", () => {
  it("CRUD, default, plan bound to a type follows it, task payload, delete keeps plan platforms", async () => {
    const w = await world();
    const created = await ok(
      w.userId,
      `mutation($p: ID!, $a: [ID!]) {
        createPostType(projectId: $p, input: { name: "Анонс", description: "Короткий анонс", accountIds: $a }) {
          id name description isDefault accountIds accounts { id }
        }
      }`,
      { p: w.projectId, a: [w.tgId, w.vkId] },
    );
    const type = created.createPostType;
    expect(type).toMatchObject({ name: "Анонс", description: "Короткий анонс", isDefault: true, accountIds: [w.tgId, w.vkId] });
    expect(type.accounts).toEqual([{ id: w.tgId }, { id: w.vkId }]); // the type's order

    const second = await ok(w.userId, `mutation($p: ID!) { createPostType(projectId: $p, input: { name: "Статья", isDefault: true }) { id isDefault } }`, {
      p: w.projectId,
    });
    expect(second.createPostType.isDefault).toBe(true);
    const list = await ok(w.userId, `query($p: ID!) { postTypes(projectId: $p) { id isDefault } }`, { p: w.projectId });
    expect(list.postTypes).toEqual([{ id: type.id, isDefault: false }, { id: second.createPostType.id, isDefault: true }]);

    const other = await world();
    expect(
      await errCode(w.userId, `mutation($id: ID!, $a: [ID!]) { updatePostType(id: $id, input: { accountIds: $a }) { id } }`, { id: type.id, a: [other.vkId] }),
    ).toBe("VALIDATION");
    expect(await errCode(other.userId, `query($p: ID!) { postTypes(projectId: $p) { id } }`, { p: w.projectId })).toBeTruthy();

    // A plan bound to the type: the type's platforms minus the plan's exclusions, following type edits.
    const plan = (
      await ok(
        w.userId,
        `mutation($p: ID!, $t: ID!, $x: [ID!]) {
          createContentPlan(projectId: $p, input: {
            name: "Анонсы", brief: "Анонс недели", postTypeId: $t, excludedAccountIds: $x,
            schedule: { frequency: "weekly", time: "10:00", weekdays: [1] }
          }) { id postType { id } accounts { id } }
        }`,
        { p: w.projectId, t: type.id, x: [w.vkId] },
      )
    ).createContentPlan;
    expect(plan.postType).toEqual({ id: type.id });
    expect(plan.accounts).toEqual([{ id: w.tgId }]);

    const run = await ok(w.userId, `mutation($id: ID!) { runPlanNow(id: $id) { task { accountIds payload } } }`, { id: plan.id });
    expect(run.runPlanNow.task.accountIds).toEqual([w.tgId]);
    expect(run.runPlanNow.task.payload.postType).toEqual({ id: type.id, name: "Анонс", description: "Короткий анонс" });

    await ok(w.userId, `mutation($id: ID!, $a: [ID!]) { updatePostType(id: $id, input: { accountIds: $a }) { id } }`, { id: type.id, a: [w.vkId] });
    const after = await ok(w.userId, `query($id: ID!) { contentPlan(id: $id) { accounts { id } } }`, { id: plan.id });
    expect(after.contentPlan.accounts).toEqual([]); // vk is excluded by the plan

    await ok(w.userId, `mutation($id: ID!, $a: [ID!]) { updatePostType(id: $id, input: { accountIds: $a }) { id } }`, {
      id: type.id,
      a: [w.tgId, w.vkId],
    });
    expect(await ok(w.userId, `mutation($id: ID!) { deletePostType(id: $id) }`, { id: type.id })).toEqual({ deletePostType: true });
    const unbound = await ok(w.userId, `query($id: ID!) { contentPlan(id: $id) { postTypeId accountIds accounts { id } } }`, { id: plan.id });
    expect(unbound.contentPlan).toEqual({ postTypeId: null, accountIds: [w.tgId], accounts: [{ id: w.tgId }] });

    // createTask stores the type's snapshot for the agent.
    const task = await ok(
      w.userId,
      `mutation($p: ID!, $t: ID!, $a: [ID!]) { createTask(input: { projectId: $p, title: "Анонс", accountIds: $a, postTypeId: $t }) { payload } }`,
      { p: w.projectId, t: second.createPostType.id, a: [w.vkId] },
    );
    expect(task.createTask.payload.postType).toMatchObject({ id: second.createPostType.id, name: "Статья" });
  });
});

describe("tasks", () => {
  it("hides successful service tasks before pagination only when requested", async () => {
    const w = await world();
    await AgentTaskModel.bulkCreate([
      { title: "A completed stats", type: "collect_stats", status: "done" },
      { title: "B pending stats", type: "collect_stats", status: "pending" },
      { title: "C failed stats", type: "collect_stats", status: "failed" },
      { title: "D completed publication", type: "publish", status: "done" },
    ].map((task) => ({ ...task, projectId: w.projectId, runAt: new Date() })));
    const list = async (filter: Record<string, unknown>) => (await ok(
      w.userId,
      `query($filter: TaskFilterInput!) { tasks(filter: $filter) { total items { title } } }`,
      { filter: { projectId: w.projectId, sortBy: "title", ...filter } },
    )).tasks;
    expect(await list({ hideCompletedSystemTasks: true, limit: 1 })).toEqual({
      total: 3, items: [{ title: "B pending stats" }],
    });
    expect((await list({ hideCompletedSystemTasks: true })).items.map((task: { title: string }) => task.title)).toEqual([
      "B pending stats", "C failed stats", "D completed publication",
    ]);
    expect((await list({ type: ["collect_stats"], status: ["done"] })).items).toEqual([{ title: "A completed stats" }]);
  });

  it("createTask, list, get, cancel", async () => {
    const w = await world();
    const created = await ok(
      w.userId,
      `mutation($p: ID!, $a: [ID!]) { createTask(input: { projectId: $p, instructions: "Расскажи про летнее меню\\nс фото", accountIds: $a, formats: ["text", "image"], publishAt: "2030-01-01T10:00:00Z", references: ["https://x"] }) { id type title status source payload } }`,
      { p: w.projectId, a: [w.vkId, w.tgId] },
    );
    const task = created.createTask;
    expect(task).toMatchObject({ type: "generate", title: "Расскажи про летнее меню", status: "pending", source: "human" });
    expect(task.payload).toMatchObject({ publishAt: "2030-01-01T10:00:00.000Z", references: ["https://x"], formats: ["text", "image"] });

    const list = await ok(w.userId, `query($p: ID!) { tasks(filter: { projectId: $p, status: ["pending"] }) { total items { id } } }`, { p: w.projectId });
    expect(list.tasks.total).toBe(1);
    const card = await ok(w.userId, `query($id: ID!) { task(id: $id) { task { id } project { id } accounts { name } publication { id } events { id } } }`, {
      id: task.id,
    });
    expect(card.task.accounts.map((a: { name: string }) => a.name)).toEqual(["VK"]); // the prototype
    expect(card.task.publication).toBeNull();
    const cancelled = await ok(w.userId, `mutation($id: ID!) { cancelTask(id: $id) { status } }`, { id: task.id });
    expect(cancelled.cancelTask.status).toBe("cancelled");
  });

  it("filters history and platforms before paginating and sorts in either direction", async () => {
    const w = await world();
    const day = 86_400_000;
    const now = Date.now();
    const recent = new Date(now - day);
    const twoDaysAgo = new Date(now - 2.5 * day);
    const old = new Date(now - 5 * day);
    await AgentTaskModel.bulkCreate([
      { title: "A completed yesterday", accountIds: [w.vkId], type: "publish", status: "done", finishedAt: recent },
      { title: "B published earlier", accountIds: [w.vkId], type: "publish", status: "done", finishedAt: twoDaysAgo },
      { title: "C completed earlier", accountIds: [w.vkId], type: "generate", status: "done", finishedAt: twoDaysAgo },
      { title: "D completed last week", accountIds: [w.vkId], type: "generate", status: "done", finishedAt: old },
      { title: "E still waiting", accountIds: [w.tgId, w.vkId], type: "generate", status: "pending", assignedWorkerId: w.agent.workerId },
      { title: "F still failed", accountIds: [w.vkId], type: "publish", status: "failed", finishedAt: old },
      { title: "G another platform", accountIds: [w.tgId], type: "publish", status: "done", finishedAt: recent },
    ].map((task) => ({ ...task, projectId: w.projectId, runAt: old })));

    const list = async (filter: Record<string, unknown>) => (await ok(
      w.userId,
      `query($filter: TaskFilterInput!) { tasks(filter: $filter) { total items { title source } } }`,
      { filter: { projectId: w.projectId, socialNetwork: "vk", sortBy: "title", ...filter } },
    )).tasks;
    const visible = { historyDays: 3, publishedDays: 2 };
    expect(await list({ ...visible, limit: 1, offset: 1 })).toEqual({
      total: 4, items: [{ title: "C completed earlier", source: "human" }],
    });
    expect(await list({ ...visible, sortDirection: "desc", limit: 1 })).toEqual({
      total: 4, items: [{ title: "F still failed", source: "auto" }],
    });
    expect((await list({ historyDays: 30 })).total).toBe(6);
    expect((await list({ source: "auto", from: new Date(now - 3 * day).toISOString(), before: new Date(now - 2 * day).toISOString() })).items).toEqual([
      { title: "B published earlier", source: "auto" },
    ]);
    expect((await list({ workerId: w.agent.workerId })).total).toBe(0);
    expect((await list({ effectiveWorkerId: w.agent.workerId, needsAttention: true })).items).toEqual([
      { title: "E still waiting", source: "human" },
    ]);
  });

  it("dismisses only a failed task and keeps the error and image reference", async () => {
    const w = await world();
    const other = await world();
    const media = await MediaFileModel.create({
      projectId: w.projectId, name: "Cover", mimeType: "image/png", fileUrl: "/cover.png",
    });
    const task = await AgentTaskModel.create({
      projectId: w.projectId, type: "generate", status: "failed", title: "Prepare cover",
      lastError: "Generation failed", finishedAt: new Date(), runAt: new Date(),
      payload: { referenceMediaIds: [media.id] },
    });
    const dismiss = `mutation($id: ID!) { dismissTask(id: $id) { status lastError finishedAt thumbnailUrl } }`;
    expect(await errCode(other.userId, dismiss, { id: task.id })).toBe("NOT_FOUND");
    expect((await ok(w.userId, dismiss, { id: task.id })).dismissTask).toEqual({
      status: "cancelled", lastError: task.lastError, finishedAt: task.finishedAt!.toISOString(), thumbnailUrl: `/media/${media.id}`,
    });
    expect(await errCode(w.userId, dismiss, { id: task.id })).toBe("INVALID_TRANSITION");
  });
});

describe("review", () => {
  it("approve as user works (per variant) and creates the publish task", async () => {
    const w = await world();
    const pub = await agentPublication(w);

    const queue = await ok(w.userId, `query($p: ID!) { reviewQueue(projectId: $p) { total groups { publication { id rollup } variants { ${VARIANT_FIELDS} waitingSince currentRevision { content } } } } }`, {
      p: w.projectId,
    });
    expect(queue.reviewQueue.total).toBe(2);
    expect(queue.reviewQueue.groups).toHaveLength(1);
    const [vk, tg] = queue.reviewQueue.groups[0].variants;
    expect(vk.waitingSince).toBeTruthy();

    const approved = await ok(w.userId, `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r, comment: "ok") { ${VARIANT_FIELDS} } }`, {
      v: vk.id,
      r: vk.currentRevisionId,
    });
    expect(approved.approveVariant).toMatchObject({ status: "approved", approvedRevisionId: vk.currentRevisionId });
    const publishTask = await AgentTaskModel.findByPk(approved.approveVariant.openTaskId);
    expect(publishTask!.type).toBe("publish");

    // Other platform is untouched; a stale revision id is a CONFLICT.
    const changes = await ok(w.userId, `mutation($v: ID!) { requestChanges(variantId: $v, comment: "короче") { status } }`, { v: tg.id });
    expect(changes.requestChanges.status).toBe("changes_requested");
    expect(await errCode(w.userId, `mutation($v: ID!) { requestChanges(variantId: $v, comment: "  ") { status } }`, { v: tg.id })).toBe("VALIDATION");

    const full = await ok(w.userId, `query($id: ID!) { publication(id: $id) { rollup variants { id status revisions { number } events { action } } } }`, { id: pub.id });
    const vkFull = full.publication.variants.find((v: { id: string }) => v.id === vk.id);
    expect(vkFull.events.map((e: { action: string }) => e.action)).toContain("approved");

    const revoked = await ok(w.userId, `mutation($v: ID!) { revokeApproval(variantId: $v) { status } }`, { v: vk.id });
    expect(revoked.revokeApproval.status).toBe("pending_review");
    expect(
      await errCode(w.userId, `mutation($v: ID!) { approveVariant(variantId: $v, expectedRevisionId: "00000000-0000-0000-0000-000000000000") { id } }`, { v: vk.id }),
    ).toBe("CONFLICT");
  });

  it("reviewQueue lists the longest waiting first", async () => {
    const w = await world();
    const older = await agentPublication(w);
    const newer = await agentPublication(w);
    // The newer publication's TG variant was sent to review first of all.
    const waitedSince = async (variantId: string, at: string) => {
      await ReviewEventModel.sequelize!.query(`UPDATE review_events SET created_at = :at WHERE variant_id = :id`, { replacements: { at: new Date(at), id: variantId } });
    };
    const [olderVk, olderTg] = older.variants;
    const [newerVk, newerTg] = newer.variants;
    await waitedSince(olderVk.id, "2030-01-03T00:00:00Z");
    await waitedSince(olderTg.id, "2030-01-02T00:00:00Z");
    await waitedSince(newerVk.id, "2030-01-04T00:00:00Z");
    await waitedSince(newerTg.id, "2030-01-01T00:00:00Z");

    const queue = await ok(w.userId, `query($p: ID!) { reviewQueue(projectId: $p) { groups { publication { id } variants { id } } } }`, { p: w.projectId });
    expect(queue.reviewQueue.groups.map((g: { publication: { id: string }; variants: { id: string }[] }) => [g.publication.id, g.variants.map((v) => v.id)])).toEqual([
      [newer.id, [newerTg.id, newerVk.id]],
      [older.id, [olderTg.id, olderVk.id]],
    ]);
  });

  it("saveVariantRevision approve=true approves the new revision", async () => {
    const w = await world();
    const pub = await agentPublication(w);
    const v = pub.variants[0];
    const saved = await ok(
      w.userId,
      `mutation($v: ID!, $r: ID!) { saveVariantRevision(variantId: $v, expectedRevisionId: $r, content: "Правка человека", approve: true) { revision { id number authorType authorUserId } variant { status approvedRevisionId currentRevisionId } } }`,
      { v: v.id, r: v.currentRevisionId },
    );
    const { revision, variant } = saved.saveVariantRevision;
    expect(revision).toMatchObject({ number: 2, authorType: "user", authorUserId: w.userId });
    expect(variant).toEqual({ status: "approved", approvedRevisionId: revision.id, currentRevisionId: revision.id });

    // «Сохранить» only: a new revision, still waiting for a decision.
    const other = pub.variants[1];
    const kept = await ok(w.userId, `mutation($v: ID!) { saveVariantRevision(variantId: $v, content: "v2") { variant { status approvedRevisionId } } }`, {
      v: other.id,
    });
    expect(kept.saveVariantRevision.variant).toEqual({ status: "pending_review", approvedRevisionId: null });
  });

  it("manual post: createPublication as draft, then «Сохранить и утвердить»", async () => {
    const w = await world();
    const created = await ok(
      w.userId,
      `mutation($p: ID!, $a: ID!) { createPublication(input: { projectId: $p, name: "Ручной", variants: [{ accountId: $a, content: "Текст", scheduledAt: "2031-05-01T09:00:00Z" }] }) { id rollup variants { id status currentRevisionId } } }`,
      { p: w.projectId, a: w.vkId },
    );
    expect(created.createPublication.rollup).toBe("draft");
    const vId = created.createPublication.variants[0].id;
    const saved = await ok(w.userId, `mutation($v: ID!, $r: ID!) { saveVariantRevision(variantId: $v, expectedRevisionId: $r, content: "Текст 2", approve: true) { variant { status } } }`, {
      v: vId, r: created.createPublication.variants[0].currentRevisionId,
    });
    expect(saved.saveVariantRevision.variant.status).toBe("approved");

    const added = await ok(w.userId, `mutation($p: ID!, $a: ID!) { addVariant(publicationId: $p, accountId: $a, content: "TG", submit: true) { status account { name } } }`, {
      p: created.createPublication.id,
      a: w.tgId,
    });
    expect(added.addVariant).toEqual({ status: "pending_review", account: { name: "TG" } });

    // «+ Площадка»: the plan is read-only; adaptVariant makes the variant and the agent's task.
    const x = await AccountModel.create({ projectId: w.projectId, name: "X en", socialNetwork: "twitter", category: "social", credentials: {}, language: "en" });
    const plan = await ok(w.userId, `query($p: ID!, $a: ID!) { adaptPlan(publicationId: $p, accountId: $a) { version manual language source { variantId revisionId name approved } items { key include } } }`, {
      p: created.createPublication.id,
      a: String(x.id),
    });
    expect(plan.adaptPlan.language).toBe("en");
    expect(plan.adaptPlan.source.approved).toBe(true);
    expect(plan.adaptPlan.source.revisionId).toBeTruthy();
    expect(plan.adaptPlan.manual).toBe(false);
    const adapt = `mutation($p: ID!, $a: ID!, $v: ID!, $version: String!) {
      adaptVariant(publicationId: $p, accountId: $a, variantId: $v, expectedPlanVersion: $version, translate: true) {
        taskId variant { status account { name } }
      }
    }`;
    const args = { p: created.createPublication.id, a: String(x.id), v: plan.adaptPlan.source.variantId };
    expect(await errCode(w.userId, adapt, { ...args, version: "stale" })).toBe("CONFLICT");
    const adapted = await ok(w.userId, adapt, { ...args, version: plan.adaptPlan.version });
    expect(adapted.adaptVariant.variant).toEqual({ status: "draft", account: { name: "X en" } });
    expect(adapted.adaptVariant.taskId).toBeTruthy();

    const cal = await ok(
      w.userId,
      `query($p: ID!) { calendar(projectId: $p, from: "2031-04-01T00:00:00Z", to: "2031-06-01T00:00:00Z") { id effectiveScheduledAt } }`,
      { p: w.projectId },
    );
    expect(cal.calendar).toEqual([{ id: vId, effectiveScheduledAt: "2031-05-01T09:00:00.000Z" }]);

    // A variant without its own time falls back to the publication's.
    const viaPub = await ok(
      w.userId,
      `mutation($p: ID!, $a: ID!) { createPublication(input: { projectId: $p, name: "По публикации", scheduledAt: "2031-07-10T12:00:00Z", variants: [{ accountId: $a, content: "x" }] }) { variants { id } } }`,
      { p: w.projectId, a: w.tgId },
    );
    const july = await ok(
      w.userId,
      `query($p: ID!) { calendar(projectId: $p, from: "2031-07-01T00:00:00Z", to: "2031-08-01T00:00:00Z") { id scheduledAt effectiveScheduledAt } }`,
      { p: w.projectId },
    );
    expect(july.calendar).toEqual([
      { id: viaPub.createPublication.variants[0].id, scheduledAt: null, effectiveScheduledAt: "2031-07-10T12:00:00.000Z" },
    ]);
  });
});

describe("registry and notifications", () => {
  it("lists variants, marks published manually, notifies", async () => {
    const w = await world();
    const pub = await agentPublication(w);
    const v = pub.variants[0];
    await ok(w.userId, `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { id } }`, { v: v.id, r: v.currentRevisionId });
    const done = await ok(
      w.userId,
      `mutation($v: ID!) { markPublishedManually(variantId: $v, externalUrl: "https://vk.com/wall1", publishedAt: "2026-11-30T10:00:00Z") { status externalUrl publishedAt screenshotUrl } }`,
      { v: v.id },
    );
    expect(done.markPublishedManually).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall1", screenshotUrl: null });

    const reg = await ok(w.userId, `query($p: ID!) { variants(filter: { projectId: $p, status: ["published"] }) { total items { id externalUrl publication { name } } } }`, {
      p: w.projectId,
    });
    expect(reg.variants.total).toBe(1);
    expect(reg.variants.items[0]).toMatchObject({ id: v.id, publication: { name: "Летнее меню" } });

    const bell = await ok(w.userId, `query($p: ID!) { notifications(projectId: $p) { kind variantId accountName publicationName } }`, { p: w.projectId });
    const kinds = bell.notifications.map((n: { kind: string }) => n.kind);
    expect(kinds).toContain("submitted");
    expect(kinds).toContain("manual_published");
    expect(bell.notifications[0]).toMatchObject({ kind: "manual_published", variantId: v.id, accountName: "VK", publicationName: "Летнее меню" });

    const stranger = await db.fixtures.user();
    const none = await ok(stranger, `{ notifications { id } }`);
    expect(none.notifications).toEqual([]);
  });

  it("the bell shows tasks the agent could not do", async () => {
    const w = await world();
    const wf = createWorkflowService();
    const user = { type: "user" as const, userId: w.userId, isAdmin: false };
    const task = await wf.createTask(user, { projectId: w.projectId, type: "generate", title: "Обложка к акции", accountIds: [w.vkId] });
    await wf.claimTask(w.agent, { projectId: w.projectId });
    const q = await wf.askQuestion(w.agent, task.id, { question: "Какой цвет фона?", options: [{ label: "Тёплый" }, { label: "Холодный" }], release: false });
    const asked = await ok(w.userId, `query($p: ID!) { notifications(projectId: $p, kinds: ["task_question"]) { kind taskId comment } taskQuestions(projectId: $p) { id question options { label } task { title } } }`, { p: w.projectId });
    expect(asked.notifications).toEqual([{ kind: "task_question", taskId: task.id, comment: "Какой цвет фона?" }]);
    expect(asked.taskQuestions).toEqual([{ id: q.id, question: "Какой цвет фона?", options: [{ label: "Тёплый" }, { label: "Холодный" }], task: { title: "Обложка к акции" } }]);
    const answered = await ok(w.userId, `mutation($id: ID!) { answerTaskQuestion(id: $id, selected: ["Тёплый"], text: "закат") { status } }`, { id: q.id });
    expect(answered.answerTaskQuestion.status).toBe("answered");
    await wf.reportProgress(w.agent, task.id, { message: "Генерация картинки упала", level: "error", stage: "draw" });
    await wf.failTask(w.agent, task.id, "Нет доступа к генератору");
    const bell = await ok(w.userId, `query($p: ID!) { notifications(projectId: $p) { key kind taskId taskTitle comment publicationId } }`, { p: w.projectId });
    expect(bell.notifications.slice(0, 2)).toEqual([
      expect.objectContaining({ kind: "task_failed", taskId: task.id, taskTitle: "Обложка к акции", comment: "Не выполнено: Нет доступа к генератору", publicationId: null }),
      expect.objectContaining({ kind: "task_error", taskId: task.id, comment: "Генерация картинки упала" }),
    ]);
    expect(bell.notifications[0].key).toMatch(/^task:/);
    const onlyReview = await ok(w.userId, `query($p: ID!) { notifications(projectId: $p, kinds: ["submitted"]) { kind } }`, { p: w.projectId });
    expect(onlyReview.notifications).toEqual([]);
  });
});

describe("workers", () => {
  it("issueWorkerKey returns the key once; lists never contain the hash", async () => {
    const w = await world();
    const issued = await ok(
      w.userId,
      `mutation($p: [ID!]) { issueWorkerKey(name: "agent-01", allowedProjectIds: $p) { key header mcpUrl worker { id name keyPrefix status allowedProjectIds connection openTaskCount } } }`,
      { p: [w.projectId] },
    );
    const { key, worker } = issued.issueWorkerKey;
    expect(key).toMatch(/^opw_/);
    expect(issued.issueWorkerKey.header).toBe(`Authorization: Bearer ${key}`);
    expect(worker).toMatchObject({ name: "agent-01", keyPrefix: key.slice(0, 12), status: "active", allowedProjectIds: [w.projectId], connection: "never", openTaskCount: 0 });

    const fields = await ok(w.userId, `{ __type(name: "Worker") { fields { name } } }`);
    expect(fields.__type.fields.map((f: { name: string }) => f.name)).not.toContain("keyHash");
    const raw = (await OPENPOST_V2_QUERIES.workers(undefined, {}, ctx(w.userId))) as object[];
    expect(raw.some((r) => (r as { id: string }).id === worker.id)).toBe(true);
    const hash = createHash("sha256").update(key).digest("hex");
    expect(JSON.stringify(raw)).not.toContain(hash);
    for (const r of raw) expect(r).not.toHaveProperty("keyHash");
    expect(JSON.stringify(raw)).not.toContain(key);

    const rotated = await ok(w.userId, `mutation($id: ID!) { rotateWorkerKey(id: $id) { key worker { keyPrefix } } }`, { id: worker.id });
    expect(rotated.rotateWorkerKey.key).not.toBe(key);
    const paused = await ok(w.userId, `mutation($id: ID!) { setWorkerStatus(id: $id, status: "paused") { status } }`, { id: worker.id });
    expect(paused.setWorkerStatus.status).toBe("paused");

    const stranger = await db.fixtures.user();
    expect(await errCode(stranger, `mutation($id: ID!) { rotateWorkerKey(id: $id) { key } }`, { id: worker.id })).toBe("NOT_FOUND");
    const theirs = await ok(stranger, `{ workers { id } }`);
    expect(theirs.workers).toEqual([]);
  });
});

describe("exec: harness · model · effort", () => {
  it("revisions, tasks, log entries and workers carry what the runner reported, with titles", async () => {
    const w = await world();
    const workerRow = await AgentWorkerModel.create({
      ownerId: w.userId,
      name: "smm-content",
      keyPrefix: "opw_test",
      keyHash: randomBytes(16).toString("hex"),
      runner: { name: "smm-content", host: "mac", version: "1", defaultExec: { harness: "claude", model: "sonnet" }, reportedAt: new Date().toISOString() },
      capabilities: [{ harness: "codex", models: [], efforts: [] }],
    });
    const agent: AgentActor = { type: "agent", workerId: String(workerRow.id), ownerId: w.userId, allowedProjectIds: [] };
    const wf = createWorkflowService();
    const user = { type: "user" as const, userId: w.userId, isAdmin: false };
    const task = await wf.createTask(user, { projectId: w.projectId, type: "generate", title: "Exec", accountIds: [w.vkId] });
    const ctx = await wf.claimTask(agent, { projectId: w.projectId });
    expect(ctx?.task.id).toBe(task.id);
    await wf.reportProgress(agent, task.id, { message: "go", stages: [{ key: "a", title: "A" }], exec: { harness: "claude", model: "opus", effort: "high" } });
    const pub = await wf.createPublication(agent, { projectId: w.projectId, name: "Exec", taskId: task.id, submit: true, variants: [{ accountId: w.vkId, revision: { content: "VK" } }] });

    const data = await ok(
      w.userId,
      `query($pub: ID!, $task: ID!) {
        publication(id: $pub) { variants { revisions { authorWorkerName exec { harness model effort harnessTitle modelTitle effortTitle label } } } }
        task(id: $task) { task { exec { label } } log { kind exec { model } } }
        workers { name runner { name host defaultExec { label } } capabilities { harness harnessTitle } }
      }`,
      { pub: pub.id, task: task.id },
    );
    const [rev] = data.publication.variants[0].revisions;
    expect(rev.authorWorkerName).toBe("smm-content");
    expect(rev.exec).toEqual({ harness: "claude", model: "opus", effort: "high", harnessTitle: "Claude Code", modelTitle: "Opus", effortTitle: "Глубоко", label: "Claude Code · Opus · Глубоко" });
    expect(data.task.task.exec.label).toBe("Claude Code · Opus · Глубоко");
    expect(data.task.log.find((e: { kind: string }) => e.kind === "plan").exec.model).toBe("opus");
    const worker = data.workers.find((x: { name: string }) => x.name === "smm-content");
    expect(worker.runner).toEqual({ name: "smm-content", host: "mac", defaultExec: { label: "Claude Code · Sonnet" } });
    expect(worker.capabilities).toEqual([{ harness: "codex", harnessTitle: "Codex" }]);
  });
});

describe("media", () => {
  it("lists project media and gives upload hints", async () => {
    const w = await world();
    const info = await ok(w.userId, `query($p: ID!) { mediaUploadInfo(projectId: $p) { url method allowedMimeTypes } media(projectId: $p) { total items { id } } }`, {
      p: w.projectId,
    });
    expect(info.mediaUploadInfo.url).toBe(`/api/media/upload?projectId=${w.projectId}`);
    expect(info.mediaUploadInfo.allowedMimeTypes).toContain("image/png");
    expect(info.media).toEqual({ total: 0, items: [] });
  });
});

describe("v3: publish modes, OpenPost's Telegram sender, scheduled variants", () => {
  /** Stubs global fetch with a minimal Bot API for the sender's check. */
  function stubTelegram(memberStatus = "administrator") {
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      const method = String(url).split("/").pop();
      const body =
        method === "getMe" ? { ok: true, result: { id: 7, username: "coffee_bot" } }
        : method === "getChat" ? { ok: true, result: { id: -1001, type: "channel", title: "Кофейня" } }
        : method === "getChatMember" ? { ok: true, result: { status: memberStatus } }
        : { ok: false, error_code: 404, description: "Not Found" };
      return new Response(JSON.stringify(body), { status: body.ok ? 200 : 404 });
    }) as typeof fetch;
    return () => void (globalThis.fetch = original);
  }

  it("publishMode on accounts: openpost only for telegram", async () => {
    const w = await world();
    expect(await errCode(w.userId, `mutation($id: ID!) { updateAccount(id: $id, input: { publishMode: "openpost" }) { id } }`, { id: w.vkId })).toBe("VALIDATION");
    expect(await errCode(w.userId, `mutation($id: ID!) { updateAccount(id: $id, input: { publishMode: "robot" }) { id } }`, { id: w.tgId })).toBe("VALIDATION");
    const data = await ok(w.userId, `mutation($id: ID!) { updateAccount(id: $id, input: { publishMode: "openpost" }) { id publishMode senderConfigured } }`, { id: w.tgId });
    expect(data.updateAccount).toEqual({ id: w.tgId, publishMode: "openpost", senderConfigured: false });
    expect(
      await errCode(w.userId, `mutation($p: ID!) { createAccount(projectId: $p, input: { name: "D", socialNetwork: "dzen", publishMode: "openpost" }) { id } }`, {
        p: w.projectId,
      }),
    ).toBe("VALIDATION");
  });

  it("v4 account settings: audience language, timezone, postTime, feedbackCheck, human mode, new networks", async () => {
    const w = await world();
    const audience = (
      await ok(w.userId, `mutation($p: ID!) { createAudience(projectId: $p, input: { name: "Hackers", language: "EN" }) { id language } }`, {
        p: w.projectId,
      })
    ).createAudience;
    expect(audience.language).toBe("en");
    const fields = "id socialNetwork category publishMode audienceId audience { name } language timezone postTime feedbackCheck feedbackNextAt";
    const created = await ok(
      w.userId,
      `mutation($p: ID!, $au: ID) { createAccount(projectId: $p, input: { name: "HN", socialNetwork: "hackernews", publishMode: "human", audienceId: $au, postTime: "9:30", feedbackCheck: "daily" }) { ${fields} } }`,
      { p: w.projectId, au: audience.id },
    );
    expect(created.createAccount).toMatchObject({
      socialNetwork: "hackernews", category: "social", publishMode: "human", audienceId: audience.id, audience: { name: "Hackers" },
      language: "en", timezone: null, postTime: "09:30", feedbackCheck: "daily",
    });
    expect(created.createAccount.feedbackNextAt).toEqual(expect.any(String));
    const updated = await ok(
      w.userId,
      `mutation($id: ID!) { updateAccount(id: $id, input: { timezone: "America/New_York", feedbackCheck: "off", audienceId: null }) { ${fields} } }`,
      { id: created.createAccount.id },
    );
    expect(updated.updateAccount).toMatchObject({ timezone: "America/New_York", feedbackCheck: "off", feedbackNextAt: null, audienceId: null, audience: null, language: null });
    const ph = await ok(w.userId, `mutation($p: ID!) { createAccount(projectId: $p, input: { name: "PH", socialNetwork: "producthunt" }) { category } }`, { p: w.projectId });
    expect(ph.createAccount.category).toBe("listing");
    for (const input of [`timezone: "Mars/Base"`, `postTime: "25:00"`, `feedbackCheck: "hourly"`]) {
      expect(await errCode(w.userId, `mutation($id: ID!) { updateAccount(id: $id, input: { ${input} }) { id } }`, { id: w.vkId })).toBe("VALIDATION");
    }
  });

  it("setTelegramSender stores the bot only after a successful check; checkSender; clearSender", async () => {
    const w = await world();
    const SET = `mutation($a: ID!) { setTelegramSender(accountId: $a, botToken: "1:tok", chatId: "@coffee") { ok label error } }`;
    const restore = stubTelegram("member");
    try {
      const failed = await ok(w.userId, SET, { a: w.tgId });
      expect(failed.setTelegramSender.ok).toBe(false);
      expect(failed.setTelegramSender.error).toContain("администратором");
      expect((await AccountModel.findByPk(w.tgId))!.credentials).toEqual({ token: "SECRET-TG" });
    } finally {
      restore();
    }
    const restore2 = stubTelegram();
    try {
      const good = await ok(w.userId, SET, { a: w.tgId });
      expect(good.setTelegramSender).toEqual({ ok: true, label: "@coffee_bot → Кофейня", error: null });
      expect((await AccountModel.findByPk(w.tgId))!.credentials).toEqual({ token: "SECRET-TG", botToken: "1:tok", chatId: "@coffee" });
      const checked = await ok(w.userId, `query($a: ID!) { checkSender(accountId: $a) { ok label } account(id: $a) { senderConfigured } }`, { a: w.tgId });
      expect(checked).toEqual({ checkSender: { ok: true, label: "@coffee_bot → Кофейня" }, account: { senderConfigured: true } });
    } finally {
      restore2();
    }
    expect(await errCode(w.userId, SET, { a: w.vkId })).toBe("VALIDATION");
    const stranger = await db.fixtures.user();
    expect(await errCode(stranger, SET, { a: w.tgId })).toBe("NOT_FOUND");

    const cleared = await ok(w.userId, `mutation($a: ID!) { clearSender(accountId: $a) { senderConfigured } }`, { a: w.tgId });
    expect(cleared.clearSender.senderConfigured).toBe(false);
    expect((await AccountModel.findByPk(w.tgId))!.credentials).toEqual({ token: "SECRET-TG" });
    const after = await ok(w.userId, `query($a: ID!) { checkSender(accountId: $a) { ok error } }`, { a: w.tgId });
    expect(after.checkSender.ok).toBe(false);
  });

  it("disabling an account stops just that queue, even when enabled again before a poll", async () => {
    const w = await world();
    await AccountModel.update({ publishMode: "openpost" }, { where: { id: w.tgId } });
    const pub = await agentPublication(w);
    const approve = (v: typeof pub.variants[number]) => ok(w.userId,
      'mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status openTaskId } }',
      { v: v.id, r: v.currentRevisionId });
    const vk = pub.variants.find(v => v.accountId === w.vkId)!;
    const tg = pub.variants.find(v => v.accountId === w.tgId)!;
    const task = (await approve(vk)).approveVariant.openTaskId;
    await approve(tg);
    const toggle = (id: string, active: boolean) => ok(w.userId,
      'mutation($id: ID!, $active: Boolean!) { updateAccount(id: $id, input: { isActive: $active }) { id } }', { id, active });
    const state = async (id: string) => (await ok(w.userId,
      'query($id: ID!) { variant(id: $id) { status approvedRevisionId platformScheduledAt needsHuman errorReason } }', { id })).variant;
    await toggle(w.vkId, false);
    await toggle(w.vkId, true);
    expect(await state(vk.id)).toMatchObject({ status: "pending_review", approvedRevisionId: null, needsHuman: true });
    expect(await AgentTaskModel.findByPk(task)).toMatchObject({ status: "cancelled" });
    expect((await state(tg.id)).status).toBe("scheduled");
    await toggle(w.tgId, false);
    expect(await state(tg.id)).toMatchObject({ status: "pending_review", approvedRevisionId: null, platformScheduledAt: null, needsHuman: true });
  });

  it("approving an openpost variant → scheduled; in the calendar by platformScheduledAt; mode switch blocked while in flight", async () => {
    const w = await world();
    await AccountModel.update({ publishMode: "openpost" }, { where: { id: w.tgId } });
    const pub = await agentPublication(w);
    const tg = pub.variants.find((v) => v.accountId === w.tgId)!;
    const data = await ok(
      w.userId,
      `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status publishMode platformScheduledAt openTaskId } }`,
      { v: tg.id, r: tg.currentRevisionId },
    );
    expect(data.approveVariant).toMatchObject({ status: "scheduled", publishMode: "openpost", openTaskId: null });
    const at = Date.parse(data.approveVariant.platformScheduledAt);
    const cal = await ok(w.userId, `query($p: ID!, $f: String!, $t: String!) { calendar(projectId: $p, from: $f, to: $t) { id status platformScheduledAt } }`, {
      p: w.projectId,
      f: new Date(at - 60_000).toISOString(),
      t: new Date(at + 60_000).toISOString(),
    });
    expect(cal.calendar.map((v: { id: string }) => v.id)).toContain(tg.id);
    expect(await errCode(w.userId, 'mutation($id: ID!) { clearSender(accountId: $id) { id } }', { id: w.tgId })).toBe("CONFLICT");
    expect(await errCode(w.userId, `mutation($id: ID!) { updateAccount(id: $id, input: { publishMode: "agent" }) { id } }`, { id: w.tgId })).toBe("CONFLICT");
  });
});

describe("variant formats (post / short / story…) and readiness", () => {
  it("requires a fresh review when the address changes again while the editor is open", async () => {
    const w = await world();
    const pub = await ok(w.userId, `mutation($p: ID!, $a: ID!) {
      createPublication(input: { projectId: $p, name: "Post", submit: true, variants: [{ accountId: $a, content: "Hello" }] }) {
        variants { id currentRevisionId }
      }
    }`, { p: w.projectId, a: w.tgId });
    const [v] = pub.createPublication.variants;
    const vars = { v: v.id, r: v.currentRevisionId };
    const readiness = async () => (await ok(w.userId, `query($v: ID!) {
      publishReadiness(variantId: $v) { ok targetReview { version label } }
    }`, { v: v.id })).publishReadiness;
    const save = `mutation($v: ID!, $r: ID!, $target: String) {
      saveVariantRevision(variantId: $v, expectedRevisionId: $r, expectedTargetVersion: $target, content: "Hello") {
        revision { number } variant { status }
      }
    }`;
    expect((await readiness()).targetReview).toBeNull();
    await AccountModel.update({ url: "https://example.org/first" }, { where: { id: w.tgId } });
    const first = await readiness();
    expect(first.ok).toBe(false);
    expect(first.targetReview.label).toContain("example.org/first");
    expect(await errCode(w.userId, save, vars)).toBe("CONFLICT");
    expect(await errCode(w.userId, save, { ...vars, target: null })).toBe("CONFLICT");
    await AccountModel.update({ url: "https://example.org/second" }, { where: { id: w.tgId } });
    expect(await errCode(w.userId, save, { ...vars, target: first.targetReview.version })).toBe("CONFLICT");
    const target = (await readiness()).targetReview.version;
    expect((await ok(w.userId, save, { ...vars, target })).saveVariantRevision).toEqual({
      revision: { number: 2 }, variant: { status: "pending_review" },
    });
    expect((await readiness()).targetReview).toBeNull();
  });

  it("format on create (default per network), change before approval, readiness for agent mode", async () => {
    const w = await world();
    const yt = String((await AccountModel.create({ projectId: w.projectId, name: "YT", socialNetwork: "youtube", category: "social" } as never)).id);
    const accounts = await ok(w.userId, `query($p: ID!) { accounts(projectId: $p) { socialNetwork formats storiesConfigured safeFields { format shape x y w h guide } } }`, { p: w.projectId });
    const byNet = Object.fromEntries((accounts.accounts as Array<{ socialNetwork: string; formats: string[] }>).map((a) => [a.socialNetwork, a.formats]));
    expect(byNet.youtube).toEqual(["short", "video"]);
    expect(byNet.telegram).toEqual(["post", "short", "video_note", "story"]);
    // Telegram crops a vertical video to the centre square and a «кружок» to its circle; YouTube shows the frame whole
    const fields = Object.fromEntries((accounts.accounts as Array<{ socialNetwork: string; safeFields: unknown[] }>).map((a) => [a.socialNetwork, a.safeFields]));
    expect(fields.youtube).toEqual([]);
    expect(fields.telegram).toMatchObject([
      { format: "short", shape: "square", x: 0, y: 21.88, w: 100, h: 56.25 },
      { format: "video_note", shape: "circle", x: 0, y: 0, w: 100, h: 100 },
    ]);

    const created = await ok(
      w.userId,
      `mutation($p: ID!, $tg: ID!, $yt: ID!) { createPublication(input: { projectId: $p, name: "Ролик", submit: true, variants: [
        { accountId: $tg, content: "TG", format: "story" }, { accountId: $yt, content: "YT" } ] }) { variants { id format currentRevisionId account { name } } } }`,
      { p: w.projectId, tg: w.tgId, yt },
    );
    const [tgV, ytV] = created.createPublication.variants;
    expect(tgV.format).toBe("story");
    expect(ytV.format).toBe("short");

    expect(await errCode(w.userId, `mutation($v: ID!) { setVariantFormat(variantId: $v, format: "story") { id } }`, { v: ytV.id })).toBe("VALIDATION");
    const changed = await ok(w.userId, `mutation($v: ID!) { setVariantFormat(variantId: $v, format: "post") { format currentRevisionId } }`, { v: tgV.id });
    expect(changed.setVariantFormat.format).toBe("post");

    const ready = await ok(w.userId, `query($v: ID!) { publishReadiness(variantId: $v) { ok format formatLabel sender checks { group ok level text } } }`, { v: ytV.id });
    expect(ready.publishReadiness).toMatchObject({ ok: false, format: "short", formatLabel: "Shorts", sender: "Агент" });
    expect(ready.publishReadiness.checks.find((c: { group: string; ok: boolean }) => c.group === "content" && !c.ok).text).toContain("нужно видео");

    const save = `mutation($v: ID!, $r: ID) { saveVariantRevision(variantId: $v, expectedRevisionId: $r, content: "TG 2", approve: true) { variant { status } } }`;
    expect(await errCode(w.userId, save, { v: ytV.id, r: ytV.currentRevisionId })).toBe("VALIDATION");
    const unchanged = await ok(w.userId, 'query($v: ID!) { variant(id: $v) { currentRevisionId } }', { v: ytV.id });
    expect(unchanged.variant.currentRevisionId).toBe(ytV.currentRevisionId);
    expect(await errCode(w.userId, save, { v: tgV.id, r: tgV.currentRevisionId })).toBe("CONFLICT");
    expect(await errCode(w.userId, save, { v: tgV.id })).toBe("VALIDATION");
    const approved = await ok(w.userId, save, { v: tgV.id, r: changed.setVariantFormat.currentRevisionId });
    expect(approved.saveVariantRevision.variant.status).toBe("approved");
    expect(await errCode(w.userId, `mutation($v: ID!) { setVariantFormat(variantId: $v, format: "short") { id } }`, { v: tgV.id })).toBe("CONFLICT");
  });
});

describe("an agent acting for its owner", () => {
  const grant = `mutation($id: ID!, $allowed: Boolean!) { setWorkerActsForOwner(id: $id, allowed: $allowed) { actsForOwner } }`;
  const issue = `mutation { issueWorkerKey(name: "ChatGPT") { worker { id actsForOwner } } }`;

  it("only its owner allows it — not another person, an administrator included", async () => {
    const w = await world();
    const { id } = (await ok(w.userId, issue)).issueWorkerKey.worker;
    const admin = await db.fixtures.user({ isAdmin: true });
    expect(await errCode(admin, grant, { id, allowed: true })).toBe("FORBIDDEN");
    expect((await ok(w.userId, grant, { id, allowed: true })).setWorkerActsForOwner.actsForOwner).toBe(true);
    // Taking it back is not reserved: an administrator may.
    expect((await ok(admin, grant, { id, allowed: false })).setWorkerActsForOwner.actsForOwner).toBe(false);
  });

  it("the agent's own browser session manages no keys and no permissions", async () => {
    const w = await world();
    const { id } = (await ok(w.userId, issue)).issueWorkerKey.worker;
    const session = ctx(w.userId);
    (session.req as unknown as { user: Record<string, unknown> }).user.delegate = { workerId: id, allowedProjectIds: [] };
    for (const [source, variableValues] of [
      [grant, { id, allowed: true }],
      [issue, {}],
      [`mutation($id: ID!) { rotateWorkerKey(id: $id) { key } }`, { id }],
      [`mutation($id: ID!) { setWorkerStatus(id: $id, status: "paused") { status } }`, { id }],
    ] as const) {
      const res = await graphql({ schema, source, variableValues, contextValue: { req: session.req } });
      expect(res.errors?.[0]?.extensions?.code, source).toBe("FORBIDDEN");
    }
  });
});

describe("formats of a post type", () => {
  it("uses the plan's first format and fills only missing account/format pairs after approval", async () => {
    const w = await world();
    const settings = `mutation($p: ID!, $a: [ID!]!, $formats: JSON!) {
      createPostType(projectId: $p, input: {name: "Из индустрии", accountIds: $a, variantFormats: $formats}) { id variantFormats }
    }`;
    const accounts = { p: w.projectId, a: [w.vkId, w.tgId] };
    expect(await errCode(w.userId, settings, { ...accounts, formats: { [w.vkId]: ["video_note"] } })).toBe("VALIDATION");
    const typeFormats = { [w.vkId]: ["short", "post", "video", "story"], [w.tgId]: ["post"] };
    const { createPostType: type } = await ok(w.userId, settings, { ...accounts, formats: typeFormats });
    expect(type.variantFormats).toEqual(typeFormats);

    const { createContentPlan: plan } = await ok(w.userId, `mutation($p: ID!, $type: ID!, $prototype: ID!, $first: JSON!) {
      createContentPlan(projectId: $p, input: {
        name: "Новости", brief: "Расскажи о событии", cron: "0 10 * * 1", postTypeId: $type,
        prototypeAccountId: $prototype, variantFormats: $first
      }) { id }
    }`, { p: w.projectId, type: type.id, prototype: w.vkId, first: { [w.vkId]: "post" } });
    const { runPlanNow: run } = await ok(w.userId, `mutation($id: ID!) { runPlanNow(id: $id) { taskId } }`, { id: plan.id });
    const svc = createWorkflowService();
    const generated = await svc.claimTask(w.agent, { types: ["generate"], projectId: w.projectId });
    expect(generated?.task.id).toBe(run.taskId);
    const publication = await svc.createPublication(w.agent, {
      projectId: w.projectId,
      taskId: run.taskId,
      name: "Новость",
      variants: [{ accountId: w.vkId, revision: { content: "Согласованный текст" } }],
    });
    const [prototype] = publication.variants;
    expect(prototype.format).toBe("post");

    const fill = `mutation($id: ID!) { fillPublicationFormats(publicationId: $id) }`;
    const id = publication.id;
    expect(await errCode(w.userId, fill, { id })).toBe("CONFLICT");
    const add = `mutation($id: ID!, $account: ID!, $format: String!) {
      addVariant(publicationId: $id, accountId: $account, format: $format, content: "Сторис вручную") { id format }
    }`;
    const { addVariant: story } = await ok(w.userId, add, { id, account: w.vkId, format: "story" });
    expect(story.format).toBe("story");
    expect(await errCode(w.userId, add, { id, account: w.vkId, format: "story" })).toBe("CONFLICT");
    await ok(w.userId, `mutation($id: ID!, $r: ID!) { approveVariant(variantId: $id, expectedRevisionId: $r) { id } }`, {
      id: prototype.id, r: prototype.currentRevisionId,
    });
    const tg = (await AccountModel.findByPk(w.tgId))!;
    const before = tg.url;
    await tg.update({ url: "https://example.org/new-target" });
    expect(await errCode(w.userId, fill, { id })).toBe("CONFLICT");
    expect((await svc.getPublication(w.agent, id)).variants).toHaveLength(2);
    await tg.update({ url: before });
    const results = await Promise.all([ok(w.userId, fill, { id }), ok(w.userId, fill, { id })]);
    expect(results.map((result) => result.fillPublicationFormats).sort()).toEqual([0, 3]);

    const state = await svc.getPublication(w.agent, id);
    expect(state.formatPlan).toMatchObject({ name: "Из индустрии", canFill: true, missing: [] });
    expect(state.prototype?.waitingAccountIds).toEqual([]);
    expect(state.variants.filter((v) => v.accountId === w.vkId).map((v) => v.format).sort()).toEqual(["post", "short", "story", "video"]);
    expect(state.variants.find((v) => v.id === prototype.id)?.approvedRevisionId).toBe(prototype.currentRevisionId);
    expect(state.variants.find((v) => v.id === story.id)?.content).toBe("Сторис вручную");
    expect(await errCode(w.userId, `mutation($id: ID!) { setVariantFormat(variantId: $id, format: "short") { id } }`, { id: story.id })).toBe("CONFLICT");

    const tasks = await AgentTaskModel.findAll({ where: { publicationId: id, type: "revise" } });
    expect(tasks).toHaveLength(3);
    expect(tasks.every((task) => task.payload.adaptFromRevisionId === prototype.currentRevisionId)).toBe(true);
    const claim = await svc.claimTask(w.agent, { projectId: w.projectId, types: ["revise"] });
    expect(claim?.variant).toMatchObject({ content: "Согласованный текст" });
  });

  it("queues, deduplicates, checks status and cancels a video build through GraphQL", async () => {
    const w = await world();
    const { createPublication: pub } = await ok(w.userId, `mutation($p: ID!, $a: ID!) {
      createPublication(input: { projectId: $p, name: "Сборка", variants: [{ accountId: $a, format: "post", content: "Черновик" }] }) {
        id variants { id currentRevisionId format }
      }
    }`, { p: w.projectId, a: w.vkId });
    const [variant] = pub.variants;
    const requestId = "01950000-0000-7000-8000-000000000099";
    const queue = `mutation($v: ID!, $input: VideoBuildInput!) { queueVideoBuild(variantId: $v, input: $input) { id variantId status runAt payload } }`;
    const input = {
      requestId,
      expectedRevisionId: variant.currentRevisionId,
      format: "short",
      separate: false,
      frame: "9:16",
      durationSec: 30,
      content: "Собери клип",
      mediaIds: [],
      note: "Быстрый монтаж",
    };
    const { queueVideoBuild: first } = await ok(w.userId, queue, { v: variant.id, input });
    const { queueVideoBuild: second } = await ok(w.userId, queue, { v: variant.id, input });
    expect(second.id).toBe(first.id);
    expect(first.status).toBe("pending");
    const { videoBuild } = await ok(w.userId, `query($v: ID!) { videoBuild(variantId: $v) { serverTime task { id status runAt variantId payload } } }`, { v: variant.id });
    expect(videoBuild.task.id).toBe(first.id);
    expect(new Date(videoBuild.task.runAt).getTime() - new Date(videoBuild.serverTime).getTime()).toBeGreaterThan(0);
    await ok(w.userId, `mutation($id: ID!) { cancelTask(id: $id) { id status } }`, { id: first.id });
    const { videoBuild: after } = await ok(w.userId, `query($v: ID!) { videoBuild(variantId: $v) { task { id status } } }`, { v: variant.id });
    expect(after.task.status).toBe("cancelled");
  });
});
