import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { RubricModel } from "../../models/Rubric.js";
import {
  WorkflowError,
  canTransition,
  type Actor,
  type AgentActor,
  type UserActor,
  type WorkflowService,
} from "./contracts.js";
import { createProjectAccess } from "./access.js";
import { computeRollup } from "./dto.js";
import { createWorkflowService, isDeadlock, tryClaimTask, withDeadlockRetry } from "./WorkflowServiceImpl.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const T0 = Date.parse("2026-12-01T10:00:00Z");

function makeService() {
  const clock = { ms: T0 };
  const svc = createWorkflowService({ now: () => new Date(clock.ms), leaseSeconds: 60 });
  return { svc, clock, advance: (sec: number) => (clock.ms += sec * 1000) };
}

async function worker(ownerId: number | null) {
  const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
  return String(w.id);
}

async function world(opts: { admin?: boolean } = {}) {
  const ownerId = await db.fixtures.user({ isAdmin: opts.admin });
  const project = await db.fixtures.project(ownerId, { agentPrompt: "Пиши дружелюбно", description: "Кофейня" } as never);
  const projectId = String(project.id);
  const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {}, url: "https://vk.com/x" });
  const tg = await AccountModel.create({ projectId, name: "Telegram", socialNetwork: "telegram", category: "social", credentials: {} });
  const topic = await RubricModel.create({ projectId, name: "Анонс", prompt: "Анонсируй", formats: ["text"] });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: !!opts.admin };
  const agent: AgentActor = { type: "agent", workerId: await worker(ownerId), ownerId, allowedProjectIds: [] };
  const agent2: AgentActor = { type: "agent", workerId: await worker(ownerId), ownerId, allowedProjectIds: [] };
  return { ownerId, projectId, vkId: String(vk.id), tgId: String(tg.id), topicId: String(topic.id), user, agent, agent2 };
}

/** A publication with VK + Telegram variants in pending_review (revision #1 each). */
async function pendingPublication(svc: WorkflowService, w: Awaited<ReturnType<typeof world>>, extra: { scheduledAt?: Date } = {}) {
  const pub = await svc.createPublication(w.user, {
    projectId: w.projectId,
    name: "Новое меню",
    topicId: w.topicId,
    scheduledAt: extra.scheduledAt ?? null,
    variants: [
      { accountId: w.vkId, revision: { content: "VK текст v1" } },
      { accountId: w.tgId, revision: { content: "TG текст v1" } },
    ],
  });
  const vk = pub.variants.find((v) => v.accountId === w.vkId)!;
  const tg = pub.variants.find((v) => v.accountId === w.tgId)!;
  return { pub, vk, tg };
}

async function expectCode(p: Promise<unknown>, code: WorkflowError["code"]) {
  await expect(p).rejects.toBeInstanceOf(WorkflowError);
  await expect(p).rejects.toMatchObject({ code });
}

async function actions(variantId: string) {
  const rows = await ReviewEventModel.findAll({ where: { variantId }, order: [["id", "ASC"]] });
  return rows.map((r) => r.action as string);
}

describe("WorkflowService: happy path", () => {
  it("generate → submit → changes → revise → approve → publish done", async () => {
    const { svc } = makeService();
    const w = await world();

    const gen = await svc.createTask(w.user, {
      projectId: w.projectId,
      type: "generate",
      title: "Пост про меню",
      instructions: "Расскажи про новое меню",
      accountIds: [w.vkId, w.tgId],
      topicId: w.topicId,
      formats: ["text"],
    });
    expect(gen.status).toBe("pending");

    const ctx = await svc.claimTask(w.agent);
    expect(ctx?.task.id).toBe(gen.id);
    expect(ctx?.task.status).toBe("claimed");
    expect(ctx?.task.attempt).toBe(1);
    expect(ctx?.project.agentPrompt).toBe("Пиши дружелюбно");
    expect(ctx?.topic?.name).toBe("Анонс");
    // Two platforms: the task starts with the first, the prototype.
    expect(ctx?.accounts.map((a) => a.id)).toEqual([w.vkId]);

    const first = await svc.createPublication(w.agent, {
      projectId: w.projectId,
      name: "Новое меню",
      taskId: gen.id,
      variants: [{ accountId: w.vkId, revision: { content: "VK v1" } }],
    });
    await svc.addVariant(w.user, first.id, w.tgId, { content: "TG v1" });
    const pub = await svc.getPublication(w.agent, first.id);
    expect(pub.rollup).toBe("in_progress");
    expect(pub.variants.map((v) => v.status)).toEqual(["pending_review", "pending_review"]);
    expect(pub.variants.every((v) => v.currentRevisionNumber === 1)).toBe(true);
    const done = await svc.completeTask(w.agent, gen.id, { publicationId: pub.id });
    expect(done.status).toBe("done");
    expect(done.publicationId).toBe(pub.id);

    const vk = pub.variants.find((v) => v.accountId === w.vkId)!;
    const tg = pub.variants.find((v) => v.accountId === w.tgId)!;

    // reviewer sends VK back
    const changed = await svc.requestChanges(w.user, vk.id, "Короче и с эмодзи");
    expect(changed.status).toBe("changes_requested");
    const reviseId = changed.openTaskId!;
    const revise = await AgentTaskModel.findByPk(reviseId);
    expect(revise?.type).toBe("revise");
    expect(revise?.instructions).toBe("Короче и с эмодзи");
    expect(String(revise?.variantId)).toBe(vk.id);

    const rctx = await svc.claimTask(w.agent, { types: ["revise"] });
    expect(rctx?.task.id).toBe(reviseId);
    expect(rctx?.variant?.status).toBe("generating");
    expect(rctx?.currentRevision?.number).toBe(1);
    expect(rctx?.lastFeedback).toBe("Короче и с эмодзи");

    const rev2 = await svc.addRevision(w.agent, vk.id, { content: "VK v2 🎉", note: "сократил" }, { taskId: reviseId });
    expect(rev2.number).toBe(2);
    expect(rev2.authorType).toBe("agent");
    const submitted = await svc.submitForReview(w.agent, vk.id, { taskId: reviseId });
    expect(submitted.status).toBe("pending_review");
    expect(submitted.content).toBe("VK v2 🎉");
    expect(submitted.currentRevisionId).toBe(rev2.id);
    expect((await AgentTaskModel.findByPk(reviseId))?.status).toBe("done");

    // approve both
    const approved = await svc.approve(w.user, vk.id, rev2.id, "ок");
    expect(approved.status).toBe("approved");
    expect(approved.approvedRevisionId).toBe(rev2.id);
    expect(approved.approvedByUserId).toBe(w.user.userId);
    await svc.approve(w.user, tg.id, tg.currentRevisionId!);
    expect((await svc.getPublication(w.user, pub.id)).rollup).toBe("approved");

    // agent publishes VK
    const pctx = await svc.claimTask(w.agent, { types: ["publish"] });
    expect(pctx?.task.type).toBe("publish");
    const pubVariantId = pctx!.task.variantId!;
    expect(pubVariantId).toBe(vk.id); // approved first → its publish task is older
    expect(pctx?.variant?.status).toBe("publishing");
    expect(pctx?.currentRevision?.id).toBe(pctx?.variant?.currentRevisionId);
    const published = await svc.markPublished(w.agent, pubVariantId, { externalUrl: "https://vk.com/wall1_1" }, { taskId: pctx!.task.id });
    expect(published.status).toBe("published");
    expect(published.externalUrl).toBe("https://vk.com/wall1_1");
    expect(published.publishedAt).not.toBeNull();
    expect((await AgentTaskModel.findByPk(pctx!.task.id))?.status).toBe("done");
    expect((await svc.getPublication(w.user, pub.id)).rollup).toBe("partially_published");

    const p2 = await svc.claimTask(w.agent, { types: ["publish"] });
    await svc.markPublished(w.agent, p2!.task.variantId!, { externalUrl: "https://t.me/x/1" });
    expect((await svc.getPublication(w.user, pub.id)).rollup).toBe("published");

    expect(await actions(vk.id)).toEqual([
      "created",
      "submitted",
      "changes_requested",
      "generation_started",
      "revision_added",
      "submitted",
      "approved",
      "publish_started",
      "published",
    ]);
    const revisions = await svc.listRevisions(w.user, vk.id);
    expect(revisions.map((r) => r.number)).toEqual([1, 2]);
  });

  it("submit: false leaves variants in draft; user submits later", async () => {
    const { svc } = makeService();
    const w = await world();
    const pub = await svc.createPublication(w.user, {
      projectId: w.projectId,
      name: "Черновик",
      submit: false,
      variants: [{ accountId: w.vkId, revision: { content: "x" } }],
    });
    expect(pub.rollup).toBe("draft");
    expect(pub.variants[0].status).toBe("draft");
    const v = await svc.submitForReview(w.user, pub.variants[0].id);
    expect(v.status).toBe("pending_review");
  });
});

describe("WorkflowService: human-only actions", () => {
  it("an agent (or system) gets FORBIDDEN for every human-only action", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    const a = w.agent as unknown as UserActor;
    const task = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "t" });

    await expectCode(svc.approve(a, vk.id, vk.currentRevisionId!), "FORBIDDEN");
    await expectCode(svc.reject(a, vk.id, { redo: true }), "FORBIDDEN");
    await expectCode(svc.requestChanges(a, vk.id, "x"), "FORBIDDEN");
    await expectCode(svc.revokeApproval(a, vk.id), "FORBIDDEN");
    await expectCode(svc.markPublishedManually(a, vk.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");
    await expectCode(svc.retryPublish(a, vk.id), "INVALID_TRANSITION"); // only a failed post
    const system = { type: "system" } as unknown as UserActor;
    await expectCode(svc.approve(system, vk.id, vk.currentRevisionId!), "FORBIDDEN");

    expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("pending_review");
    expect((await AgentTaskModel.findByPk(task.id))?.status).toBe("pending");

    // the agent CAN create tasks and comment
    const own = await svc.createTask(w.agent, { projectId: w.projectId, type: "generate", title: "own" });
    expect(own.status).toBe("pending");
    const ev = await svc.addComment(w.agent, vk.id, "Нужна картинка?");
    expect(ev.actorType).toBe("agent");
  });

  it("an agent cannot publish what it does not hold, nor a non-approved variant", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    await expectCode(svc.markPublished(w.agent, vk.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");
    await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    // approved but not claimed by the agent → no held publish task
    await expectCode(svc.markPublished(w.agent, vk.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");
    const ctx = await svc.claimTask(w.agent, { types: ["publish"] });
    expect(ctx?.variant?.id).toBe(vk.id);
    await expectCode(svc.markPublished(w.agent2, vk.id, { externalUrl: "https://x" }), "LEASE_LOST");
  });
});

describe("WorkflowService: approval reset and conflicts", () => {
  it("a new revision resets approval and cancels the publish task", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, tg } = await pendingPublication(svc, w);

    const approved = await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    const publishTaskId = approved.openTaskId!;
    expect((await AgentTaskModel.findByPk(publishTaskId))?.type).toBe("publish");

    const rev = await svc.addRevision(w.user, vk.id, { content: "правка человека" });
    expect(rev.authorType).toBe("user");
    const after = (await svc.getPublication(w.user, vk.publicationId)).variants.find((v) => v.id === vk.id)!;
    expect(after.status).toBe("pending_review");
    expect(after.approvedRevisionId).toBeNull();
    expect(after.openTaskId).toBeNull();
    expect(after.lastRunTaskId).toBe(publishTaskId); // finished runs stay reachable
    expect((await AgentTaskModel.findByPk(publishTaskId))?.status).toBe("cancelled");

    // same via an agent revision
    const tgApproved = await svc.approve(w.user, tg.id, tg.currentRevisionId!);
    await svc.addRevision(w.agent, tg.id, { content: "агент передумал" });
    expect((await PostVariantModel.findByPk(tg.id))?.status).toBe("pending_review");
    expect((await AgentTaskModel.findByPk(tgApproved.openTaskId!))?.status).toBe("cancelled");

    const events = await svc.listEvents(w.user, vk.id);
    const reset = events.find((e) => e.action === "revision_added" && e.fromStatus === "approved");
    expect(reset?.toStatus).toBe("pending_review");
    expect(reset?.data.approvalReset).toBe(true);
  });

  it("approve with a stale expectedRevisionId → CONFLICT", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    const r2 = await svc.addRevision(w.agent, vk.id, { content: "v2" });
    await expectCode(svc.approve(w.user, vk.id, vk.currentRevisionId!), "CONFLICT");
    expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("pending_review");
    expect((await svc.approve(w.user, vk.id, r2.id)).status).toBe("approved");
  });

  it("revokeApproval returns to pending_review and cancels the publish task", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    const a = await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    const v = await svc.revokeApproval(w.user, vk.id, "подождём");
    expect(v.status).toBe("pending_review");
    expect((await AgentTaskModel.findByPk(a.openTaskId!))?.status).toBe("cancelled");
    expect(await svc.claimTask(w.agent, { types: ["publish"] })).toBeNull();
  });

  it("publish task runs at max(now, scheduledAt)", async () => {
    const { svc, advance } = makeService();
    const w = await world();
    const later = new Date(T0 + 3600_000);
    const { vk, tg } = await pendingPublication(svc, w, { scheduledAt: later });
    const a = await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    expect((await AgentTaskModel.findByPk(a.openTaskId!))?.runAt.toISOString()).toBe(later.toISOString());
    expect(await svc.claimTask(w.agent, { types: ["publish"] })).toBeNull();
    // past schedule → now
    await svc.setVariantSchedule(w.user, tg.id, new Date(T0 - 3600_000));
    const b = await svc.approve(w.user, tg.id, tg.currentRevisionId!);
    expect((await AgentTaskModel.findByPk(b.openTaskId!))?.runAt.getTime()).toBe(T0);
    advance(3601);
    expect((await svc.claimTask(w.agent, { types: ["publish"] }))?.task.id).toBe(b.openTaskId);
    expect((await svc.claimTask(w.agent, { types: ["publish"] }))?.task.id).toBe(a.openTaskId);
  });
});

describe("WorkflowService: per-platform independence and other paths", () => {
  it("VK approved and published while Telegram stays in changes_requested", async () => {
    const { svc } = makeService();
    const w = await world();
    const { pub, vk, tg } = await pendingPublication(svc, w);
    await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    await svc.requestChanges(w.user, tg.id, "Добавь адрес");

    const pctx = await svc.claimTask(w.agent, { types: ["publish"] });
    expect(pctx?.variant?.id).toBe(vk.id);
    await svc.markPublished(w.agent, vk.id, { externalUrl: "https://vk.com/wall1" });

    const view = await svc.getPublication(w.user, pub.id);
    expect(view.variants.find((v) => v.id === vk.id)?.status).toBe("published");
    expect(view.variants.find((v) => v.id === tg.id)?.status).toBe("changes_requested");
    expect(view.rollup).toBe("partially_published");
    // the revise task targets Telegram only
    const rctx = await svc.claimTask(w.agent, { types: ["revise"] });
    expect(rctx?.variant?.id).toBe(tg.id);
    expect(rctx?.accounts.map((a) => a.id)).toEqual([w.tgId]);
  });

  it("reject with redo opens a generate task for that platform", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, tg } = await pendingPublication(svc, w);
    const r = await svc.reject(w.user, vk.id, { comment: "Не то", redo: true });
    expect(r.status).toBe("generating");
    const task = await AgentTaskModel.findByPk(r.openTaskId!);
    expect(task?.type).toBe("generate");
    expect(task?.accountIds).toEqual([w.vkId]);
    expect(await actions(vk.id)).toEqual(["created", "submitted", "rejected", "redo_requested"]);
    const plain = await svc.reject(w.user, tg.id);
    expect(plain.status).toBe("rejected");
    expect(plain.openTaskId).toBeNull();
    // the agent redoes VK
    const ctx = await svc.claimTask(w.agent, { types: ["generate"] });
    expect(ctx?.lastFeedback).toBe("Не то");
    const rev = await svc.addRevision(w.agent, vk.id, { content: "заново" }, { taskId: ctx!.task.id });
    expect(rev.number).toBe(2);
    expect((await svc.submitForReview(w.agent, vk.id, { taskId: ctx!.task.id })).status).toBe("pending_review");
    expect((await AgentTaskModel.findByPk(ctx!.task.id))?.status).toBe("done");
  });

  it("failed → retry → published; failed → published manually", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, tg } = await pendingPublication(svc, w);
    await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    await svc.approve(w.user, tg.id, tg.currentRevisionId!);

    const c1 = await svc.claimTask(w.agent, { types: ["publish"] });
    const failed = await svc.markFailed(w.agent, c1!.task.variantId!, "Капча");
    expect(failed.status).toBe("failed");
    expect(failed.needsHuman).toBe(true);
    expect(failed.errorReason).toBe("Капча");
    expect((await AgentTaskModel.findByPk(c1!.task.id))?.status).toBe("failed");
    expect((await svc.listVariants(w.user, { projectId: w.projectId, needsHuman: true })).total).toBe(1);

    const retried = await svc.retryPublish(w.user, failed.id, { workerId: w.agent2.workerId });
    expect(retried.status).toBe("publishing");
    // assigned to agent2 only
    const c2 = await svc.claimTask(w.agent, { types: ["publish"] });
    expect(c2?.task.variantId).not.toBe(failed.id);
    const c3 = await svc.claimTask(w.agent2, { types: ["publish"] });
    expect(c3?.task.variantId).toBe(failed.id);
    expect((await svc.markPublished(w.agent2, failed.id, { externalUrl: "https://ok" })).status).toBe("published");

    const other = c2!.task.variantId!;
    await svc.markFailed(w.agent, other, "Бан", { needsHuman: true });
    const manual = await svc.markPublishedManually(w.user, other, { externalUrl: "https://manual", publishedAt: new Date(T0) });
    expect(manual.status).toBe("published");
    expect(manual.publishedAt).toBe(new Date(T0).toISOString());
    expect((await svc.getPublication(w.user, vk.publicationId)).rollup).toBe("published");
  });

  it("markPublishedManually allows agents and system on approved/failed/scheduled, refuses assistant and other statuses", async () => {
    const { svc } = makeService();
    const w = await world();
    const stranger = await world();
    const assistant: UserActor = { type: "user", userId: w.user.userId, isAdmin: false, via: "assistant" };
    const system: Actor = { type: "system" };

    const makeApproved = async (name: string) => {
      const pub = await svc.createPublication(w.user, {
        projectId: w.projectId,
        name,
        variants: [{ accountId: w.vkId, revision: { content: name } }],
      });
      return svc.approve(w.user, pub.variants[0].id, pub.variants[0].currentRevisionId!);
    };

    // approved by agent: cancels open publish task, writes manual_published with actorType "agent"
    const approvedForAgent = await makeApproved("agent-approved");
    const agentDone = await svc.markPublishedManually(w.agent, approvedForAgent.id, {
      externalUrl: "https://vk.com/wall1_a",
      publishedAt: new Date(T0),
    });
    expect(agentDone).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall1_a", publishedAt: new Date(T0).toISOString(), openTaskId: null });
    expect((await AgentTaskModel.findByPk(approvedForAgent.openTaskId!))?.status).toBe("cancelled");
    const agentEv = (await svc.listEvents(w.user, approvedForAgent.id)).at(-1)!;
    expect(agentEv).toMatchObject({ action: "manual_published", fromStatus: "approved", toStatus: "published", actorType: "agent", workerId: w.agent.workerId });
    expect(canTransition(agentEv.fromStatus!, agentEv.toStatus!, agentEv.actorType)).toBe(true);

    // failed (needsHuman: true) by agent: clears needsHuman and errorReason
    const failedForAgent = await makeApproved("agent-failed");
    const pctx = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    expect(pctx?.variant?.id).toBe(failedForAgent.id);
    await svc.markFailed(w.agent, failedForAgent.id, "Капча", { needsHuman: true, taskId: pctx!.task.id });
    const failedDone = await svc.markPublishedManually(w.agent, failedForAgent.id, { externalUrl: "https://vk.com/wall1_f" });
    expect(failedDone).toMatchObject({ status: "published", needsHuman: false, errorReason: null, externalUrl: "https://vk.com/wall1_f" });

    // scheduled by agent: cancels open verify task
    const scheduledForAgent = await makeApproved("agent-scheduled");
    const sctx = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    expect(sctx?.variant?.id).toBe(scheduledForAgent.id);
    await svc.markScheduled(w.agent, scheduledForAgent.id, { scheduledFor: new Date(T0 + 3600_000) }, { taskId: sctx!.task.id });
    const verifyTask = (await AgentTaskModel.findOne({ where: { variantId: scheduledForAgent.id, type: "verify" } }))!;
    const schedDone = await svc.markPublishedManually(w.agent, scheduledForAgent.id, { externalUrl: "https://vk.com/wall1_s" });
    expect(schedDone).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall1_s", openTaskId: null });
    expect((await AgentTaskModel.findByPk(verifyTask.id))?.status).toBe("cancelled");

    // system on approved and failed
    const approvedForSys = await makeApproved("sys-approved");
    const sysApprovedDone = await svc.markPublishedManually(system, approvedForSys.id, { externalUrl: "https://vk.com/wall1_sa" });
    expect(sysApprovedDone.status).toBe("published");
    expect((await svc.listEvents(w.user, approvedForSys.id)).at(-1)).toMatchObject({ action: "manual_published", actorType: "system" });

    const failedForSys = await makeApproved("sys-failed");
    const sfctx = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    await svc.markFailed(w.agent, failedForSys.id, "Ошибка", { needsHuman: true, taskId: sfctx!.task.id });
    const sysFailedDone = await svc.markPublishedManually(system, failedForSys.id, { externalUrl: "https://vk.com/wall1_sf" });
    expect(sysFailedDone).toMatchObject({ status: "published", needsHuman: false, errorReason: null });
    expect((await svc.listEvents(w.user, failedForSys.id)).at(-1)).toMatchObject({ action: "manual_published", actorType: "system" });

    // publishing (claim before leaving any other approved variant queued)
    const publishing = await makeApproved("publishing");
    const pubCtx = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    expect(pubCtx?.variant?.id).toBe(publishing.id);
    await expectCode(svc.markPublishedManually(w.agent, publishing.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");

    // assistant refused even on approved; stranger gets NOT_FOUND
    const approvedForGuards = await makeApproved("guards");
    await expectCode(svc.markPublishedManually(assistant, approvedForGuards.id, { externalUrl: "https://vk.com/x" }), "FORBIDDEN");
    await expectCode(svc.markPublishedManually(stranger.agent, approvedForGuards.id, { externalUrl: "https://vk.com/x" }), "NOT_FOUND");

    // disallowed statuses: draft, pending_review, changes_requested, rejected, cancelled, published
    const draft = (await svc.createPublication(w.user, {
      projectId: w.projectId, name: "draft", submit: false, variants: [{ accountId: w.vkId, revision: { content: "d" } }],
    })).variants[0];
    await expectCode(svc.markPublishedManually(w.agent, draft.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");

    const pending = (await svc.createPublication(w.user, {
      projectId: w.projectId, name: "pending", variants: [{ accountId: w.vkId, revision: { content: "p" } }],
    })).variants[0];
    await expectCode(svc.markPublishedManually(w.agent, pending.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");

    const changes = (await svc.createPublication(w.user, {
      projectId: w.projectId, name: "changes", variants: [{ accountId: w.vkId, revision: { content: "c" } }],
    })).variants[0];
    await svc.requestChanges(w.user, changes.id, "fix");
    await expectCode(svc.markPublishedManually(w.agent, changes.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");

    const rejected = (await svc.createPublication(w.user, {
      projectId: w.projectId, name: "rejected", variants: [{ accountId: w.vkId, revision: { content: "r" } }],
    })).variants[0];
    await svc.reject(w.user, rejected.id);
    await expectCode(svc.markPublishedManually(w.agent, rejected.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");

    const cancelled = (await svc.createPublication(w.user, {
      projectId: w.projectId, name: "cancelled", variants: [{ accountId: w.vkId, revision: { content: "x" } }],
    })).variants[0];
    await svc.cancelVariant(w.user, cancelled.id);
    await expectCode(svc.markPublishedManually(w.agent, cancelled.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");

    await expectCode(svc.markPublishedManually(w.agent, agentDone.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");
  });

  it("enforces the transition table and validation", async () => {
    const { svc } = makeService();
    const w = await world();
    const pub = await svc.createPublication(w.user, {
      projectId: w.projectId,
      name: "draft",
      submit: false,
      variants: [{ accountId: w.vkId, revision: { content: "x" } }],
    });
    const v = pub.variants[0];
    await expectCode(svc.approve(w.user, v.id, v.currentRevisionId!), "INVALID_TRANSITION");
    await expectCode(svc.markPublishedManually(w.user, v.id, { externalUrl: "https://x" }), "INVALID_TRANSITION");
    await svc.submitForReview(w.user, v.id);
    await expectCode(svc.requestChanges(w.user, v.id, "   "), "VALIDATION");
    await expectCode(svc.retryPublish(w.user, v.id), "INVALID_TRANSITION");
    await svc.cancelVariant(w.user, v.id, "не нужно");
    await expectCode(svc.addRevision(w.user, v.id, { content: "y" }), "INVALID_TRANSITION");
    await expectCode(svc.addVariant(w.user, pub.id, w.tgId, { content: "" }), "VALIDATION");
    const added = await svc.addVariant(w.user, pub.id, w.tgId, { content: "tg" });
    expect(added.status).toBe("pending_review");
    await expectCode(svc.addVariant(w.user, pub.id, w.tgId, { content: "tg2" }), "CONFLICT");
  });
});

describe("WorkflowService: tasks, claims and leases", () => {
  it("tryClaimTask is a conditional update: the second claim of the same task loses", async () => {
    const w = await world();
    const { svc } = makeService();
    const task = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "race" });
    const now = new Date(T0);
    expect(await tryClaimTask(task.id, w.agent.workerId, now, new Date(T0 + 60_000))).toBe(true);
    expect(await tryClaimTask(task.id, w.agent2.workerId, now, new Date(T0 + 60_000))).toBe(false);
    const row = await AgentTaskModel.findByPk(task.id);
    expect(String(row?.workerId)).toBe(w.agent.workerId);
    expect(row?.attempt).toBe(1);
  });

  it("concurrent claims never hand out the same task twice", async () => {
    const { svc } = makeService();
    const w = await world();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: `t${i}` })).id);
    const workers: AgentActor[] = [];
    for (let i = 0; i < 6; i++) workers.push({ ...w.agent, workerId: await worker(w.ownerId) });
    const results = await Promise.all(workers.map((a) => svc.claimTask(a)));
    const got = results.filter(Boolean).map((r) => r!.task.id);
    expect(got.sort()).toEqual([...ids].sort());
    expect(new Set(got).size).toBe(3);
    expect(results.filter((r) => r === null)).toHaveLength(3);
  });

  it("claims oldest due task first, respects runAt and assignedWorkerId", async () => {
    const { svc, advance } = makeService();
    const w = await world();
    const future = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "later", runAt: new Date(T0 + 600_000) });
    const assigned = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "for agent2", runAt: new Date(T0 - 2000), assignedWorkerId: w.agent2.workerId });
    const old = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "old", runAt: new Date(T0 - 1000) });
    expect((await svc.claimTask(w.agent))?.task.id).toBe(old.id);
    expect(await svc.claimTask(w.agent)).toBeNull();
    expect((await svc.claimTask(w.agent2))?.task.id).toBe(assigned.id);
    advance(601);
    expect((await svc.claimTask(w.agent))?.task.id).toBe(future.id);
  });

  it("heartbeat extends the lease; LEASE_LOST after expiry and reclaim", async () => {
    const { svc, advance, clock } = makeService();
    const w = await world();
    const task = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "lease" });
    const ctx = await svc.claimTask(w.agent);
    expect(ctx?.task.lockedUntil).toBe(new Date(T0 + 60_000).toISOString());
    advance(30);
    const hb = await svc.heartbeat(w.agent, task.id);
    expect(hb.lockedUntil).toBe(new Date(clock.ms + 60_000).toISOString());
    await expectCode(svc.heartbeat(w.agent2, task.id), "LEASE_LOST");
    await expectCode(svc.completeTask(w.agent2, task.id), "LEASE_LOST");
    await expectCode(svc.releaseTask(w.agent2, task.id), "LEASE_LOST");

    // expireLeases is global; other tests' leftovers may expire too, so check this task's state
    advance(59);
    await svc.expireLeases(new Date(clock.ms));
    expect((await AgentTaskModel.findByPk(task.id))?.status).toBe("claimed");
    advance(2);
    expect(await svc.expireLeases(new Date(clock.ms))).toBeGreaterThanOrEqual(1);
    const row = await AgentTaskModel.findByPk(task.id);
    expect(row?.status).toBe("pending");
    expect(row?.workerId).toBeNull();
    await expectCode(svc.heartbeat(w.agent, task.id), "LEASE_LOST");
    await expectCode(svc.completeTask(w.agent, task.id), "LEASE_LOST");

    const again = await svc.claimTask(w.agent2);
    expect(again?.task.id).toBe(task.id);
    expect(again?.task.attempt).toBe(2);
    expect((await svc.completeTask(w.agent2, task.id, { ok: true })).status).toBe("done");
    await expectCode(svc.completeTask(w.user, task.id), "INVALID_TRANSITION");
  });

  it("an expired publish lease requires a human to check the platform before retrying", async () => {
    const { svc, advance, clock } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    const a = await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    await AgentTaskModel.update({ maxAttempts: 2 }, { where: { id: a.openTaskId! } });

    const claimed = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    expect(claimed?.task.id).toBe(a.openTaskId);
    expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("publishing");
    advance(61);
    expect(await svc.expireLeases(new Date(clock.ms))).toBeGreaterThanOrEqual(1);

    const { task, variant } = await svc.getTask(w.user, a.openTaskId!);
    expect(task).toMatchObject({
      status: "failed", attempt: 1, workerId: null, lockedUntil: null, lastError: expect.stringContaining("проверьте площадку"),
    });
    expect(variant).toMatchObject({ status: "failed", needsHuman: true, errorReason: task.lastError, lastRunTaskId: task.id });
    expect(await actions(vk.id)).toEqual(["created", "submitted", "approved", "publish_started", "publish_failed"]);
    expect(await svc.claimTask(w.agent2, { types: ["publish"], projectId: w.projectId })).toBeNull();
    await expectCode(svc.retryPublish(w.agent, vk.id), "FORBIDDEN");

    const retry = await svc.retryPublish(w.user, vk.id);
    expect(retry.openTaskId).not.toBe(task.id);
    const next = await svc.claimTask(w.agent2, { types: ["publish"], projectId: w.projectId });
    expect(next?.task.id).toBe(retry.openTaskId);
  });

  it("failTask with retry goes back to pending until maxAttempts; release returns a task", async () => {
    const { svc } = makeService();
    const w = await world();
    const task = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "flaky" });
    await AgentTaskModel.update({ maxAttempts: 2 }, { where: { id: task.id } });
    await svc.claimTask(w.agent);
    expect((await svc.failTask(w.agent, task.id, "timeout", { retry: true })).status).toBe("pending");
    await svc.claimTask(w.agent);
    const final = await svc.failTask(w.agent, task.id, "timeout", { retry: true });
    expect(final.status).toBe("failed");
    expect(final.lastError).toBe("timeout");

    const t2 = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "release me" });
    await svc.claimTask(w.agent);
    const released = await svc.releaseTask(w.agent, t2.id);
    expect(released.status).toBe("pending");
    expect(released.workerId).toBeNull();
    const reassigned = await svc.reassignTask(w.user, t2.id, w.agent2.workerId);
    expect(reassigned.assignedWorkerId).toBe(w.agent2.workerId);
    expect(await svc.claimTask(w.agent)).toBeNull();
    const cancelled = await svc.cancelTask(w.user, t2.id);
    expect(cancelled.status).toBe("cancelled");
  });
});

describe("ProjectAccess and isolation", () => {
  it("users see only their projects; admin and system see all", async () => {
    const access = createProjectAccess();
    const a = await world();
    const b = await world();
    const admin = await world({ admin: true });
    expect(await access.projectIdsFor(a.user)).toEqual([a.projectId]);
    expect(await access.projectIdsFor(admin.user)).toBeNull();
    expect(await access.projectIdsFor({ type: "system" })).toBeNull();
    await expectCode(access.assertProject(b.user, a.projectId), "NOT_FOUND");
    await expectCode(access.assertProject(admin.user, "00000000-0000-0000-0000-000000000000"), "NOT_FOUND");
    await access.assertProject(admin.user, a.projectId);
  });

  it("another owner cannot see or touch a project's content and tasks", async () => {
    const { svc } = makeService();
    const a = await world();
    const b = await world();
    const { pub, vk } = await pendingPublication(svc, a);
    const task = await svc.createTask(a.user, { projectId: a.projectId, type: "generate", title: "A only" });

    await expectCode(svc.getPublication(b.user, pub.id), "NOT_FOUND");
    await expectCode(svc.approve(b.user, vk.id, vk.currentRevisionId!), "NOT_FOUND");
    await expectCode(svc.listEvents(b.agent, vk.id), "NOT_FOUND");
    await expectCode(svc.addRevision(b.agent, vk.id, { content: "hack" }), "NOT_FOUND");
    await expectCode(svc.getTask(b.agent, task.id), "NOT_FOUND");
    await expectCode(svc.createTask(b.agent, { projectId: a.projectId, type: "generate", title: "x" }), "NOT_FOUND");
    await expectCode(svc.claimTask(b.agent, { projectId: a.projectId }), "NOT_FOUND");
    expect(await svc.claimTask(b.agent)).toBeNull();
    expect((await svc.listVariants(b.user, {})).items.some((v) => v.id === vk.id)).toBe(false);
    expect((await svc.listTasks(b.user, {})).items.some((t) => t.id === task.id)).toBe(false);
    // a's account cannot be used in b's project
    await expectCode(
      svc.createPublication(b.user, { projectId: b.projectId, name: "x", variants: [{ accountId: a.vkId, revision: { content: "x" } }] }),
      "VALIDATION",
    );

    const admin: UserActor = { type: "user", userId: 0, isAdmin: true };
    expect((await svc.getPublication(admin, pub.id)).id).toBe(pub.id);
    expect((await svc.getTask(a.agent, task.id)).task.id).toBe(task.id);
  });

  it("allowedProjectIds narrows an agent to some of the owner's projects", async () => {
    const { svc } = makeService();
    const a = await world();
    const second = await db.fixtures.project(a.ownerId);
    const p2 = String(second.id);
    const narrow: AgentActor = { ...a.agent, workerId: await worker(a.ownerId), allowedProjectIds: [p2] };
    const access = createProjectAccess();
    expect(await access.projectIdsFor(narrow)).toEqual([p2]);
    expect((await access.projectIdsFor(a.agent))?.sort()).toEqual([a.projectId, p2].sort());
    const orphan: AgentActor = { type: "agent", workerId: "1", ownerId: null, allowedProjectIds: [] };
    expect(await access.projectIdsFor(orphan)).toEqual([]);

    const t1 = await svc.createTask(a.user, { projectId: a.projectId, type: "generate", title: "p1" });
    const t2 = await svc.createTask(a.user, { projectId: p2, type: "generate", title: "p2" });
    await expectCode(svc.getTask(narrow, t1.id), "NOT_FOUND");
    expect((await svc.claimTask(narrow))?.task.id).toBe(t2.id);
    expect(await svc.claimTask(narrow)).toBeNull();
    expect((await svc.claimTask(a.agent))?.task.id).toBe(t1.id);
  });
});

describe("journal", () => {
  it("every status change has a ReviewEvent allowed by VARIANT_TRANSITIONS", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, tg } = await pendingPublication(svc, w);
    await svc.requestChanges(w.user, vk.id, "ещё");
    const r = await svc.claimTask(w.agent, { types: ["revise"] });
    await svc.addRevision(w.agent, vk.id, { content: "v2" }, { taskId: r!.task.id });
    await svc.submitForReview(w.agent, vk.id, { taskId: r!.task.id });
    const cur = (await PostVariantModel.findByPk(vk.id))!;
    await svc.approve(w.user, vk.id, String(cur.currentRevisionId));
    await svc.revokeApproval(w.user, vk.id);
    await svc.approve(w.user, vk.id, String(cur.currentRevisionId));
    await svc.claimTask(w.agent, { types: ["publish"] });
    await svc.markFailed(w.agent, vk.id, "oops");
    await svc.retryPublish(w.user, vk.id);
    await svc.claimTask(w.agent, { types: ["publish"] });
    await svc.markPublished(w.agent, vk.id, { externalUrl: "https://vk" });
    await svc.reject(w.user, tg.id, { comment: "нет" });

    for (const variantId of [vk.id, tg.id]) {
      const events = await svc.listEvents(w.user, variantId);
      let status: string | null = null;
      for (const e of events) {
        expect(e.fromStatus).toBe(status); // chain is unbroken
        if (e.fromStatus && e.toStatus && e.fromStatus !== e.toStatus) {
          expect(canTransition(e.fromStatus, e.toStatus, e.actorType)).toBe(true);
        }
        expect(e.revisionId).not.toBeNull();
        status = e.toStatus;
      }
      expect(status).toBe((await PostVariantModel.findByPk(variantId))!.status);
    }
    const vkEvents = await svc.listEvents(w.user, vk.id);
    expect(vkEvents.find((e) => e.action === "changes_requested")?.comment).toBe("ещё");
    expect(vkEvents.find((e) => e.action === "changes_requested")?.userId).toBe(w.user.userId);
    expect(vkEvents.find((e) => e.action === "publish_started")?.workerId).toBe(w.agent.workerId);
    expect(vkEvents.filter((e) => e.taskId != null).length).toBeGreaterThan(3);
  });

  it("a failed transition writes nothing (same transaction)", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    const before = (await actions(vk.id)).length;
    await expectCode(svc.approve(w.user, vk.id, "00000000-0000-0000-0000-000000000000"), "CONFLICT");
    await expectCode(svc.markFailed(w.user as Actor, vk.id, "x"), "INVALID_TRANSITION");
    expect((await actions(vk.id)).length).toBe(before);
    expect(await AgentTaskModel.count({ where: { variantId: vk.id } })).toBe(0);
  });
});

describe("computeRollup", () => {
  it("derives publication status from variants", () => {
    expect(computeRollup([])).toBe("draft");
    expect(computeRollup(["draft", "draft"])).toBe("draft");
    expect(computeRollup(["pending_review", "approved"])).toBe("in_progress");
    expect(computeRollup(["approved", "publishing", "cancelled"])).toBe("approved");
    expect(computeRollup(["published", "approved"])).toBe("partially_published");
    expect(computeRollup(["published", "rejected"])).toBe("published");
    expect(computeRollup(["published", "failed"])).toBe("needs_help");
    expect(computeRollup(["rejected", "cancelled"])).toBe("rejected");
  });
});

describe("review fixes", () => {
  async function mediaRow(projectId: string, status: "pending" | "ready") {
    const row = await MediaFileModel.create({
      projectId,
      name: "m.png",
      fileUrl: "",
      mimeType: "image/png",
      size: status === "ready" ? 10 : 0,
      kind: "image",
      source: "agent",
      status,
      storagePath: status === "ready" ? `${projectId}/x/${randomUUID()}.png` : null,
      metadata: {},
    } as never);
    return String(row.id);
  }

  /** VK variant in changes_requested whose revise task is claimed by w.agent (variant now generating). */
  async function generatingVariant(svc: WorkflowService, w: Awaited<ReturnType<typeof world>>) {
    const { vk } = await pendingPublication(svc, w);
    const changed = await svc.requestChanges(w.user, vk.id, "переделай");
    const ctx = await svc.claimTask(w.agent, { types: ["revise"], projectId: w.projectId });
    expect(ctx?.task.id).toBe(changed.openTaskId);
    expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("generating");
    return { vk, taskId: ctx!.task.id };
  }

  it("#1 revisions may reference only uploaded (ready) media; approve refuses a revision with pending media", async () => {
    const { svc } = makeService();
    const w = await world();
    const pending = await mediaRow(w.projectId, "pending");
    const ready = await mediaRow(w.projectId, "ready");
    const { vk } = await pendingPublication(svc, w);
    await expectCode(svc.addRevision(w.agent, vk.id, { content: "x", mediaIds: [pending] }), "VALIDATION");
    await expectCode(
      svc.createPublication(w.agent, { projectId: w.projectId, name: "p", variants: [{ accountId: w.vkId, revision: { content: "x", mediaIds: [pending] } }] }),
      "VALIDATION",
    );

    const rev = await svc.addRevision(w.agent, vk.id, { content: "с картинкой", mediaIds: [ready] });
    // the file is not (or no longer) uploaded → nothing unseen can be approved
    await MediaFileModel.update({ status: "pending" }, { where: { id: ready } });
    await expectCode(svc.approve(w.user, vk.id, rev.id), "VALIDATION");
    expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("pending_review");
    expect(await AgentTaskModel.count({ where: { variantId: vk.id, type: "publish" } })).toBe(0);
    await MediaFileModel.update({ status: "ready" }, { where: { id: ready } });
    expect((await svc.approve(w.user, vk.id, rev.id)).status).toBe("approved");
  });

  it("#2 createTask refuses publish tasks from any actor", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    for (const actor of [w.user, w.agent, { type: "system" } as Actor]) {
      await expectCode(svc.createTask(actor, { projectId: w.projectId, type: "publish", title: "p", variantId: vk.id }), "VALIDATION");
    }
    expect(await AgentTaskModel.count({ where: { variantId: vk.id } })).toBe(0);
  });

  it("#2 a second publish task cannot be claimed while another one holds a publishing variant", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    const first = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    expect(first?.variant?.status).toBe("publishing");
    // a stray publish task (e.g. legacy data) for the same variant
    const stray = await AgentTaskModel.create({
      projectId: w.projectId, type: "publish", status: "pending", title: "stray", variantId: vk.id, publicationId: vk.publicationId,
      accountIds: [], payload: {}, runAt: new Date(T0 - 1000), attempt: 0,
    } as never);
    expect(await svc.claimTask(w.agent2, { types: ["publish"], projectId: w.projectId })).toBeNull();
    const row = await AgentTaskModel.findByPk(stray.id);
    expect(row?.status).toBe("cancelled");
    expect(row?.lastError).toMatch(/another publish task/);
    expect((await AgentTaskModel.findByPk(first!.task.id))?.status).toBe("claimed");
  });

  it("#2 at most one open publish task per variant (approve, retryPublish)", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    const openPublish = () => AgentTaskModel.count({ where: { variantId: vk.id, type: "publish", status: ["pending", "claimed"] } });
    await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    expect(await openPublish()).toBe(1);
    await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    await svc.markFailed(w.agent, vk.id, "капча");
    await AgentTaskModel.create({
      projectId: w.projectId, type: "publish", status: "pending", title: "stray", variantId: vk.id,
      accountIds: [], payload: {}, runAt: new Date(T0 + 3600_000), attempt: 0,
    } as never);
    await svc.retryPublish(w.user, vk.id);
    expect(await openPublish()).toBe(1);
  });

  it("#3 buildContext loads the revision only if it belongs to the variant", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, tg } = await pendingPublication(svc, w);
    await PostVariantModel.update({ currentRevisionId: tg.currentRevisionId }, { where: { id: vk.id } });
    const changed = await svc.requestChanges(w.user, vk.id, "x");
    const ctx = await svc.getTask(w.user, changed.openTaskId!);
    expect(ctx.variant?.id).toBe(vk.id);
    expect(ctx.currentRevision).toBeNull();
    expect(await VariantRevisionModel.count({ where: { id: tg.currentRevisionId! } })).toBe(1);
  });

  it("#4 completeTask refuses publish tasks, for agents and users", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await pendingPublication(svc, w);
    await svc.approve(w.user, vk.id, vk.currentRevisionId!);
    const ctx = await svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId });
    await expectCode(svc.completeTask(w.agent, ctx!.task.id), "VALIDATION");
    await expectCode(svc.completeTask(w.user, ctx!.task.id), "VALIDATION");
    expect((await AgentTaskModel.findByPk(ctx!.task.id))?.status).toBe("claimed");
    expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("publishing");
  });

  describe("#5 a generation task that ends without submit returns its variant", () => {
    async function lastEvent(variantId: string) {
      return ReviewEventModel.findOne({ where: { variantId }, order: [["id", "DESC"]] });
    }
    async function expectReturned(variantId: string, to: string, taskId: string) {
      expect((await PostVariantModel.findByPk(variantId))?.status).toBe(to);
      const ev = await lastEvent(variantId);
      expect(ev).toMatchObject({ action: "generation_returned", fromStatus: "generating", toStatus: to, actorType: "system" });
      expect(String(ev?.taskId)).toBe(taskId);
    }

    it("failTask (no retry)", async () => {
      const { svc } = makeService();
      const w = await world();
      const { vk, taskId } = await generatingVariant(svc, w);
      await svc.failTask(w.agent, taskId, "не смог");
      await expectReturned(vk.id, "changes_requested", taskId);
    });

    it("failTask with retry and releaseTask: back now, generating again on the next claim", async () => {
      const { svc } = makeService();
      const w = await world();
      const { vk, taskId } = await generatingVariant(svc, w);
      await svc.failTask(w.agent, taskId, "таймаут", { retry: true });
      await expectReturned(vk.id, "changes_requested", taskId);
      expect((await svc.claimTask(w.agent, { types: ["revise"], projectId: w.projectId }))?.task.id).toBe(taskId);
      expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("generating");
      await svc.releaseTask(w.agent, taskId);
      await expectReturned(vk.id, "changes_requested", taskId);
    });

    it("cancelTask and completeTask without submit", async () => {
      const { svc } = makeService();
      const w = await world();
      const a = await generatingVariant(svc, w);
      await svc.cancelTask(w.user, a.taskId);
      await expectReturned(a.vk.id, "changes_requested", a.taskId);

      const w2 = await world();
      const b = await generatingVariant(svc, w2);
      await svc.completeTask(w2.agent, b.taskId, {});
      await expectReturned(b.vk.id, "changes_requested", b.taskId);
    });

    it("expireLeases with no attempts left", async () => {
      const { svc, advance, clock } = makeService();
      const w = await world();
      const { vk, taskId } = await generatingVariant(svc, w);
      await AgentTaskModel.update({ maxAttempts: 1 }, { where: { id: taskId } });
      advance(61);
      await svc.expireLeases(new Date(clock.ms));
      expect((await AgentTaskModel.findByPk(taskId))?.status).toBe("failed");
      await expectReturned(vk.id, "changes_requested", taskId);
    });

    it("a draft goes back to draft; a failed redo goes back to rejected", async () => {
      const { svc } = makeService();
      const w = await world();
      const pub = await svc.createPublication(w.user, {
        projectId: w.projectId, name: "d", submit: false, variants: [{ accountId: w.vkId, revision: { content: "x" } }],
      });
      const draft = pub.variants[0];
      const gen = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "g", variantId: draft.id });
      await svc.claimTask(w.agent, { types: ["generate"], projectId: w.projectId });
      expect((await PostVariantModel.findByPk(draft.id))?.status).toBe("generating");
      await svc.failTask(w.agent, gen.id, "нет");
      await expectReturned(draft.id, "draft", gen.id);

      const { tg } = await pendingPublication(svc, w);
      const redo = await svc.reject(w.user, tg.id, { comment: "не то", redo: true });
      const ctx = await svc.claimTask(w.agent, { types: ["generate"], projectId: w.projectId });
      expect(ctx?.task.id).toBe(redo.openTaskId);
      await svc.failTask(w.agent, redo.openTaskId!, "нет");
      await expectReturned(tg.id, "rejected", redo.openTaskId!);
    });

    it("a submitted variant is left alone", async () => {
      const { svc } = makeService();
      const w = await world();
      const { vk, taskId } = await generatingVariant(svc, w);
      await svc.addRevision(w.agent, vk.id, { content: "v2" }, { taskId });
      await svc.submitForReview(w.agent, vk.id); // without taskId → task stays claimed
      await svc.completeTask(w.agent, taskId, {});
      expect((await PostVariantModel.findByPk(vk.id))?.status).toBe("pending_review");
      expect((await lastEvent(vk.id))?.action).toBe("submitted");
    });
  });

  it("#6 tryClaimTask checks runAt and assignedWorkerId itself", async () => {
    const { svc } = makeService();
    const w = await world();
    const now = new Date(T0);
    const lease = new Date(T0 + 60_000);
    const future = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "f", runAt: new Date(T0 + 60_000) });
    expect(await tryClaimTask(future.id, w.agent.workerId, now, lease)).toBe(false);
    const assigned = await svc.createTask(w.user, { projectId: w.projectId, type: "generate", title: "a", assignedWorkerId: w.agent2.workerId });
    expect(await tryClaimTask(assigned.id, w.agent.workerId, now, lease)).toBe(false);
    expect(await tryClaimTask(assigned.id, w.agent2.workerId, now, lease)).toBe(true);
  });

  it("#7 deadlocks (40P01) are retried up to 3 times", async () => {
    const deadlock = Object.assign(new Error("deadlock detected"), { parent: { code: "40P01" } });
    expect(isDeadlock(deadlock)).toBe(true);
    expect(isDeadlock(new Error("x"))).toBe(false);
    let calls = 0;
    expect(await withDeadlockRetry(async () => (++calls < 3 ? Promise.reject(deadlock) : "ok"))).toBe("ok");
    expect(calls).toBe(3);
    calls = 0;
    await expect(withDeadlockRetry(async () => { calls++; throw deadlock; })).rejects.toBe(deadlock);
    expect(calls).toBe(3);
    calls = 0;
    await expect(withDeadlockRetry(async () => { calls++; throw new Error("other"); })).rejects.toThrow("other");
    expect(calls).toBe(1);
  });

  it("#9 createTask checks who the task is assigned to", async () => {
    const { svc } = makeService();
    const a = await world();
    const b = await world();
    await expectCode(svc.createTask(a.user, { projectId: a.projectId, type: "generate", title: "x", assignedWorkerId: b.agent.workerId }), "NOT_FOUND");
    await expectCode(svc.createTask(a.agent, { projectId: a.projectId, type: "generate", title: "x", assignedWorkerId: b.agent.workerId }), "NOT_FOUND");
    await expectCode(svc.createTask(a.user, { projectId: a.projectId, type: "generate", title: "x", assignedWorkerId: "99999999" }), "NOT_FOUND");
    expect((await svc.createTask(a.agent, { projectId: a.projectId, type: "generate", title: "x", assignedWorkerId: a.agent2.workerId })).assignedWorkerId).toBe(a.agent2.workerId);
    const admin = (await world({ admin: true })).user;
    expect((await svc.createTask(admin, { projectId: a.projectId, type: "generate", title: "x", assignedWorkerId: b.agent.workerId })).assignedWorkerId).toBe(b.agent.workerId);
  });
});
