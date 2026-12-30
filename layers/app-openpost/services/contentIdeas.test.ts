import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { ChunkModel, ChunkVersionModel } from "../models/Chunk.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { MediaFileModel } from "../models/MediaFile.js";
import { PublicationModel } from "../models/Publication.js";
import { createPlanScheduler } from "./scheduler/PlanSchedulerImpl.js";
import { createProjectAccess } from "./workflow/access.js";
import { createWorkflowService } from "./workflow/WorkflowServiceImpl.js";
import type { AgentActor, UserActor } from "./workflow/contracts.js";
import { assertPlanIdeas, normalizeSkills, planHistory } from "./contentIdeas.js";
import { mergeExec } from "./exec.js";
import { buildAdaptPlan } from "./adaptPlan.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const silent = { info() {}, warn() {}, error() {} };
const T0 = Date.parse("2026-12-07T06:00:00Z"); // Monday 09:00 MSK

async function world(plan: Record<string, unknown> = {}) {
  const ownerId = await db.fixtures.user();
  const project = await db.fixtures.project(ownerId, { timezone: "Europe/Moscow" } as never);
  const projectId = String(project.id);
  const account = async (name: string, socialNetwork: string, extra: Record<string, unknown> = {}) =>
    String((await AccountModel.create({ projectId, name, socialNetwork, category: "social", credentials: {}, ...extra } as never)).id);
  const vk = await account("VK", "vk");
  const tg = await account("Telegram", "telegram", { postTime: "12:00" });
  const hn = await account("Hacker News", "hackernews", { publishMode: "human" });
  const row = await ContentPlanModel.create({
    projectId,
    name: "Про доставку",
    cron: "0 10 * * 1",
    brief: "Полезное ресторатору",
    accountIds: [vk, tg, hn],
    formats: ["image"],
    variantFormats: { [vk]: "post" },
    ideas: 5,
    picks: 2,
    skills: ["feed-ideas"],
    exec: { harness: "claude", model: "sonnet", effort: "medium" },
    ...plan,
  } as never);
  const worker = await AgentWorkerModel.create({ ownerId, name: "runner", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: String(worker.id), ownerId, allowedProjectIds: [] };
  const clock = { ms: T0 };
  const now = () => new Date((clock.ms += 1000));
  const svc = createWorkflowService({ now, leaseSeconds: 600 });
  const access = createProjectAccess();
  const scheduler = createPlanScheduler({ workflow: () => svc, access: () => access, now, log: silent });
  return { projectId, vk, tg, hn, plan: row, planId: String(row.id), user, agent, svc, scheduler, clock, account };
}

const ideas = (n: number, recommended: number) =>
  Array.from({ length: n }, (_, i) => ({ label: `Идея ${i + 1}`, description: `Суть ${i + 1} https://example.com/${i + 1}`, recommended: i < recommended }));

/** Claim → ask → answer → claim again. */
async function answered(w: Awaited<ReturnType<typeof world>>, selected: string[], text: string | null = null) {
  const first = (await w.svc.claimTask(w.agent))!;
  const q = await w.svc.askQuestion(w.agent, first.task.id, { kind: "ideas", question: "Какие темы берём?", options: ideas(5, 2) });
  await w.svc.answerQuestion(w.user, q.id, { selected, text });
  return (await w.svc.claimTask(w.agent))!;
}

const post = (w: Awaited<ReturnType<typeof world>>, taskId: string, name: string, extra: Record<string, unknown> = {}) =>
  w.svc.createPublication(w.agent, {
    projectId: w.projectId,
    name,
    taskId,
    variants: [{ accountId: w.tg, revision: { content: `${name}: текст` } }],
    ...extra,
  });

describe("content plan ideas: a run", () => {
  it("is a text-only Telegram task with the plan's skills, model and the run's note", async () => {
    const w = await world();
    const { taskId } = await w.scheduler.runNow(w.user, w.planId, { note: "Без праздников", exec: { effort: "high" } });
    const ctx = (await w.svc.claimTask(w.agent))!;

    expect(ctx.task.id).toBe(taskId);
    expect(ctx.task.accountIds).toEqual([w.tg]);
    expect(ctx.task.payload.selection).toEqual({ ideas: 5, picks: 2, ask: true });
    expect(ctx.task.payload.prototype).toEqual({ accountId: w.tg, restAccountIds: [w.vk] });
    expect(ctx.task.requestedExec).toEqual({ harness: "claude", model: "sonnet", effort: "high" });
    expect(ctx.skills).toEqual(["feed-ideas"]);
    expect(ctx.runNote).toBe("Без праздников");
    expect(ctx.accounts.map((a) => [a.id, a.format])).toEqual([[w.tg, "post"]]);
    expect(ctx.selection).toMatchObject({ ideas: 5, picks: 2, answered: false, limit: 0, made: [] });
    expect(ctx.selection!.howTo).toContain("feed-ideas");
    expect(ctx.history).toEqual({ posts: [], olderTitles: [], ideaRounds: [] });
    // Asked by hand: no extra reminder for the platform a person posts to.
    const all = await w.svc.listTasks(w.user, { projectId: w.projectId });
    expect(all.items.map((t) => t.type)).toEqual(["generate"]);
  });

  it("writes nothing before the answer, then one text per chosen idea (and the human's own)", async () => {
    const w = await world();
    await w.scheduler.runNow(w.user, w.planId);
    const first = (await w.svc.claimTask(w.agent))!;
    const taskId = first.task.id;

    await expect(post(w, taskId, "Рано")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.completeTask(w.agent, taskId)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.askQuestion(w.agent, taskId, { kind: "ideas", question: "?", options: ideas(6, 2) })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.askQuestion(w.agent, taskId, { kind: "ideas", question: "?", options: ideas(5, 3) })).rejects.toMatchObject({ code: "VALIDATION" });

    const q = await w.svc.askQuestion(w.agent, taskId, { kind: "ideas", question: "Какие темы берём?", options: ideas(5, 2) });
    expect(q).toMatchObject({ kind: "ideas", multiSelect: true, allowOther: true, released: true });
    expect(q.options.filter((o) => o.recommended).map((o) => o.label)).toEqual(["Идея 1", "Идея 2"]);
    expect(await w.svc.claimTask(w.agent)).toBeNull();

    await w.svc.answerQuestion(w.user, q.id, { selected: ["Идея 2", "Идея 4"], text: "И ещё про упаковку" });
    const again = (await w.svc.claimTask(w.agent))!;
    expect(again.selection).toMatchObject({ answered: true, limit: 3 });

    const media = await MediaFileModel.create({ projectId: w.projectId, name: "a.png", fileUrl: "", mimeType: "image/png", size: 1, status: "ready" } as never);
    await expect(
      post(w, taskId, "С картинкой", { variants: [{ accountId: w.tg, revision: { content: "x", mediaIds: [String(media.id)] } }] }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(post(w, taskId, "Не туда", { variants: [{ accountId: w.vk, revision: { content: "x" } }] })).rejects.toMatchObject({ code: "VALIDATION" });

    const a = await post(w, taskId, "Два");
    await post(w, taskId, "Четыре");
    await post(w, taskId, "Упаковка");
    await expect(post(w, taskId, "Лишний")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(a.variants[0]).toMatchObject({ status: "pending_review", format: "post" });
    // An edit with the run's taskId stays text only and stays inside the run's own posts.
    await expect(
      w.svc.addRevision(w.agent, a.variants[0].id, { content: "y", mediaIds: [String(media.id)] }, { taskId }),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    const done = await w.svc.completeTask(w.agent, taskId, { summary: "3 поста" });
    expect(done.status).toBe("done");
    expect(done.publicationId).toBeNull();
    const rows = await PublicationModel.findAll({ where: { originTaskId: taskId } });
    expect(rows.map((r) => String(r.planId))).toEqual([w.planId, w.planId, w.planId]);
  });

  it("an approved text is reformatted: every post of the run offers the other platforms", async () => {
    const w = await world();
    await w.scheduler.runNow(w.user, w.planId);
    const ctx = await answered(w, ["Идея 1", "Идея 2"]);
    await post(w, ctx.task.id, "Первый");
    const second = await post(w, ctx.task.id, "Второй");
    await w.svc.completeTask(w.agent, ctx.task.id);

    const variant = second.variants[0];
    await w.svc.approve(w.user, variant.id, variant.currentRevisionId!);
    expect((await w.svc.getPublication(w.user, second.id)).prototype).toMatchObject({ accountId: w.tg, approved: true, waitingAccountIds: [w.vk] });

    const next = await w.svc.continuePrototype(w.user, second.id, [w.vk]);
    expect(next.instructions).toContain("У основы только текст");
    expect(next.payload).not.toHaveProperty("selection");
    expect(next.payload).not.toHaveProperty("skills");
    expect(next.requestedExec).toEqual({ harness: "claude", model: "sonnet", effort: "medium" });
    expect((await buildAdaptPlan({ publicationId: second.id, accountId: w.vk })).source).toMatchObject({ approved: true });
  });

  it("the next run sees what was taken, rejected, rewritten and passed over", async () => {
    const w = await world();
    await w.scheduler.runNow(w.user, w.planId);
    const ctx = await answered(w, ["Идея 1", "Идея 2"], null);
    const taken = await post(w, ctx.task.id, "Взяли");
    const refused = await post(w, ctx.task.id, "Отклонили");
    await w.svc.completeTask(w.agent, ctx.task.id);
    const rewritten = await w.svc.addRevision(w.user, taken.variants[0].id, { content: "Переписано человеком" });
    await w.svc.approve(w.user, taken.variants[0].id, rewritten.id);
    await w.svc.reject(w.user, refused.variants[0].id, { comment: "Уже писали" });

    await w.scheduler.runNow(w.user, w.planId);
    let next = (await w.svc.claimTask(w.agent, { types: ["generate"] }))!;
    const history = next.history!;
    expect(history.posts.map((p) => [p.name, p.outcome])).toEqual([["Отклонили", "rejected"], ["Взяли", "taken"]]);
    expect(history.posts[0].comments).toEqual(["Уже писали"]);
    expect(history.posts[1]).toMatchObject({ text: "Переписано человеком", firstText: "Взяли: текст" });
    expect(history.ideaRounds).toHaveLength(1);
    expect(history.ideaRounds[0].chosen.map((i) => i.title)).toEqual(["Идея 1", "Идея 2"]);
    expect(history.ideaRounds[0].passed.map((i) => i.title)).toEqual(["Идея 3", "Идея 4", "Идея 5"]);
  });

  it("keeps one open run per plan: the schedule skips it, a manual start points at it", async () => {
    const w = await world();
    const { taskId } = await w.scheduler.runNow(w.user, w.planId);
    await expect(w.scheduler.runNow(w.user, w.planId)).rejects.toMatchObject({ code: "CONFLICT", details: { taskId } });

    await ContentPlanModel.update({ nextRunAt: new Date(T0 - 1000) }, { where: { id: w.planId } });
    await w.scheduler.tick(new Date(T0));
    const tasks = await w.svc.listTasks(w.user, { projectId: w.projectId, type: ["generate"] });
    expect(tasks.total).toBe(1);

    await w.svc.cancelTask(w.user, taskId);
    await w.scheduler.runNow(w.user, w.planId);
  });

  it("without the question the agent picks and reports what it left out", async () => {
    const w = await world({ askIdeas: false });
    await w.scheduler.runNow(w.user, w.planId);
    const ctx = (await w.svc.claimTask(w.agent))!;
    expect(ctx.selection).toMatchObject({ ask: false, answered: true, limit: 2 });
    await expect(w.svc.askQuestion(w.agent, ctx.task.id, { kind: "ideas", question: "?", options: ideas(5, 2) })).rejects.toMatchObject({ code: "VALIDATION" });
    await post(w, ctx.task.id, "Один");
    await expect(w.svc.completeTask(w.agent, ctx.task.id, { summary: "готово" })).rejects.toMatchObject({ code: "VALIDATION" });
    await w.svc.completeTask(w.agent, ctx.task.id, { dropped: [{ title: "Про чаевые", reason: "уже было" }] });
    const history = await planHistory(w.projectId, w.planId);
    expect(history.ideaRounds[0].passed).toEqual([{ title: "Про чаевые", description: "уже было" }]);
  });

  it("the human may want none of the ideas", async () => {
    const w = await world();
    await w.scheduler.runNow(w.user, w.planId);
    const ctx = await answered(w, [], "Ничего не нужно на этой неделе");
    await expect(w.svc.completeTask(w.agent, ctx.task.id)).resolves.toMatchObject({ status: "done" });
  });

  it("a plain plan (1 → 1) writes as before and still gets the history", async () => {
    const w = await world({ ideas: 1, picks: 1 });
    await w.scheduler.runNow(w.user, w.planId);
    const ctx = (await w.svc.claimTask(w.agent))!;
    expect(ctx.selection).toBeNull();
    expect(ctx.history).not.toBeNull();
    expect(ctx.accounts.map((a) => a.id)).toEqual([w.vk]);
  });

  it("takes text chunks now and leaves media chunks to the reformat", async () => {
    const w = await world();
    const chunk = async (name: string, kind: string) => {
      const row = await ChunkModel.create({ projectId: w.projectId, name, kind, auto: true, required: false, isActive: true, bindings: {} } as never);
      const version = await ChunkVersionModel.create({ chunkId: row.id, number: 1, text: name, mediaIds: [] } as never);
      await row.update({ currentVersionId: version.id });
    };
    await chunk("Подпись", "text");
    await chunk("Логотип", "logo");
    await w.scheduler.runNow(w.user, w.planId);
    const ctx = (await w.svc.claimTask(w.agent))!;
    expect(ctx.chunks.map((c) => c.name)).toEqual(["Подпись"]);
  });
});

describe("content plan ideas: settings", () => {
  it("needs a Telegram account the agent writes for, and sane numbers", async () => {
    const w = await world();
    const check = (extra: Record<string, unknown>) =>
      assertPlanIdeas({ projectId: w.projectId, accountIds: [w.vk], ideas: 10, picks: 3, ...extra }, { ideas: 10 });
    await expect(check({})).rejects.toMatchObject({ code: "VALIDATION", details: { field: "accountIds" } });
    await expect(check({ accountIds: [w.vk, w.tg] })).resolves.toBeUndefined();
    await expect(check({ accountIds: [w.tg], ideas: 2 })).rejects.toMatchObject({ details: { field: "ideas" } });
    await expect(check({ accountIds: [w.tg], picks: 7 })).rejects.toMatchObject({ details: { field: "picks" } });
    await expect(check({ ideas: 1, picks: 1 })).resolves.toBeUndefined();
    // An unrelated save is not refused over it.
    await expect(assertPlanIdeas({ projectId: w.projectId, accountIds: [w.vk], ideas: 10, picks: 3 }, { isActive: false })).resolves.toBeUndefined();
  });

  it("cleans skill names and merges the run's model over the plan's", () => {
    expect(normalizeSkills([" /feed-ideas ", "feed-ideas", "hd-changelog", ""])).toEqual(["feed-ideas", "hd-changelog"]);
    expect(() => normalizeSkills(["нет такого"])).toThrow(/not a skill name/);
    const plan = { harness: "claude", model: "opus", effort: "high" as const };
    expect(mergeExec(null, plan)).toEqual(plan);
    expect(mergeExec({ harness: "codex", model: null, effort: null }, plan)).toEqual({ harness: "codex", model: null, effort: "high" });
    expect(mergeExec({ harness: null, model: "sonnet", effort: null }, plan)).toEqual({ harness: "claude", model: "sonnet", effort: "high" });
  });
});
