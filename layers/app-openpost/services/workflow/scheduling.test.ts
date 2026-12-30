import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { updateAccountSettings } from "./accountChanges.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { WorkflowError, canTransition, type AgentActor, type UserActor, type WorkflowService } from "./contracts.js";
import { computeRollup } from "./dto.js";
import { createWorkflowService, setSendMarker } from "./WorkflowServiceImpl.js";

/** v3: platform scheduling (publish.scheduled → verify / unschedule) and publishMode=openpost in the workflow. */

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const T0 = Date.parse("2026-12-01T10:00:00Z");
const GRACE_MIN = 10;

function makeService() {
  const clock = { ms: T0 };
  const svc = createWorkflowService({ now: () => new Date(clock.ms), leaseSeconds: 60, verifyGraceMinutes: GRACE_MIN });
  return { svc, clock, advance: (sec: number) => (clock.ms += sec * 1000) };
}

async function world() {
  const ownerId = await db.fixtures.user();
  const project = await db.fixtures.project(ownerId);
  const projectId = String(project.id);
  const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} });
  const tg = await AccountModel.create({
    projectId,
    name: "TG",
    socialNetwork: "telegram",
    category: "social",
    publishMode: "openpost",
    credentials: { botToken: "1:x", chatId: "@chan" },
  });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const mk = async () => {
    const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_t", keyHash: randomUUID() });
    return { type: "agent", workerId: String(w.id), ownerId, allowedProjectIds: [] } as AgentActor;
  };
  return { projectId, vkId: String(vk.id), tgId: String(tg.id), user, agent: await mk(), agent2: await mk() };
}

type W = Awaited<ReturnType<typeof world>>;

async function approvedPair(svc: WorkflowService, w: W, scheduledAt?: Date) {
  const pub = await svc.createPublication(w.user, {
    projectId: w.projectId,
    name: "Анонс",
    scheduledAt: scheduledAt ?? null,
    variants: [
      { accountId: w.vkId, revision: { content: "VK текст" } },
      { accountId: w.tgId, revision: { content: "TG текст" } },
    ],
  });
  const vk = pub.variants.find((v) => v.accountId === w.vkId)!;
  const tg = pub.variants.find((v) => v.accountId === w.tgId)!;
  const vkA = await svc.approve(w.user, vk.id, vk.currentRevisionId!);
  const tgA = await svc.approve(w.user, tg.id, tg.currentRevisionId!);
  return { pub, vk: vkA, tg: tgA };
}

/** VK approved → the agent claims its publish task → publishing. */
async function vkPublishing(svc: WorkflowService, w: W) {
  const { vk, tg } = await approvedPair(svc, w);
  const ctx = await svc.claimTask(w.agent, { projectId: w.projectId });
  expect(ctx?.task.type).toBe("publish");
  expect(ctx?.variant?.id).toBe(vk.id);
  return { vk, tg, publishTaskId: ctx!.task.id };
}

async function expectCode(p: Promise<unknown>, code: WorkflowError["code"]) {
  await expect(p).rejects.toBeInstanceOf(WorkflowError);
  await expect(p).rejects.toMatchObject({ code });
}

async function variantRow(id: string) {
  return (await PostVariantModel.findByPk(id))!;
}

async function openTasks(variantId: string) {
  return AgentTaskModel.findAll({ where: { variantId, status: ["pending", "claimed"] }, order: [["id", "ASC"]] });
}

describe("contract edges used by v3", () => {
  it("every v3 transition is in VARIANT_TRANSITIONS", () => {
    expect(canTransition("publishing", "scheduled", "agent")).toBe(true);
    expect(canTransition("approved", "scheduled", "system")).toBe(true);
    expect(canTransition("scheduled", "published", "agent")).toBe(true);
    expect(canTransition("scheduled", "published", "system")).toBe(true);
    expect(canTransition("scheduled", "failed", "agent")).toBe(true);
    expect(canTransition("scheduled", "failed", "system")).toBe(true);
    expect(canTransition("scheduled", "pending_review", "user")).toBe(true);
    expect(canTransition("scheduled", "cancelled", "user")).toBe(true);
    expect(canTransition("failed", "publishing", "user")).toBe(true); // openpost retry
    expect(canTransition("scheduled", "pending_review", "agent")).toBe(false);
  });

  it("rollup: scheduled is in flight like approved", () => {
    expect(computeRollup(["scheduled", "approved"])).toBe("approved");
    expect(computeRollup(["scheduled", "scheduled"])).toBe("approved");
    expect(computeRollup(["scheduled", "published"])).toBe("partially_published");
    expect(computeRollup(["scheduled", "pending_review"])).toBe("in_progress");
  });
});

describe("markScheduled → verify", () => {
  it("publishing → scheduled; closes the publish task, creates verify at scheduledFor + grace; verify → published", async () => {
    const { svc, advance } = makeService();
    const w = await world();
    const { vk, publishTaskId } = await vkPublishing(svc, w);
    const shot = await MediaFileModel.create({
      projectId: w.projectId, name: "q.png", fileUrl: "", mimeType: "image/png", size: 1, metadata: {}, kind: "image", source: "agent", status: "ready", storagePath: "x/q.png",
    } as never);
    const scheduledFor = new Date(T0 + 3600_000);

    const dto = await svc.markScheduled(w.agent, vk.id, {
      scheduledFor,
      externalUrl: "https://vk.com/wall-1_postponed",
      screenshotMediaId: String(shot.id),
      note: "отложенная запись VK",
    }, { taskId: publishTaskId });
    expect(dto).toMatchObject({
      status: "scheduled",
      platformScheduledAt: scheduledFor.toISOString(),
      externalUrl: "https://vk.com/wall-1_postponed",
      screenshotMediaId: String(shot.id),
      publishMode: "agent",
    });
    expect((await AgentTaskModel.findByPk(publishTaskId))!.status).toBe("done");
    const [verify] = await openTasks(vk.id);
    expect(verify.type).toBe("verify");
    expect(verify.instructions).toContain("Проверьте, что пост вышел");
    expect(new Date(verify.runAt).getTime()).toBe(scheduledFor.getTime() + GRACE_MIN * 60_000);
    expect(verify.projectId).toBe(w.projectId);
    expect(verify.accountIds).toEqual([w.vkId]);
    const ev = await ReviewEventModel.findOne({ where: { variantId: vk.id, action: "scheduled" } });
    expect(ev).toMatchObject({ fromStatus: "publishing", toStatus: "scheduled", actorType: "agent", comment: "отложенная запись VK" });
    expect(ev!.data).toMatchObject({ scheduledFor: scheduledFor.toISOString(), verifyTaskId: String(verify.id) });

    // Not due yet.
    expect(await svc.claimTask(w.agent, { projectId: w.projectId })).toBeNull();
    advance(3600 + GRACE_MIN * 60);
    const ctx = await svc.claimTask(w.agent2, { projectId: w.projectId });
    expect(ctx?.task.type).toBe("verify");
    expect((await variantRow(vk.id)).status).toBe("scheduled"); // claim does not move it

    // Only the holder of the verify task can report.
    await expectCode(svc.markPublished(w.agent, vk.id, { externalUrl: "https://vk.com/wall-1_1" }, { taskId: ctx!.task.id }), "LEASE_LOST");
    const done = await svc.markPublished(w.agent2, vk.id, { externalUrl: "https://vk.com/wall-1_1" }, { taskId: ctx!.task.id });
    expect(done).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall-1_1", openTaskId: null });
    expect((await AgentTaskModel.findByPk(ctx!.task.id))!.status).toBe("done");
    const published = await ReviewEventModel.findOne({ where: { variantId: vk.id, action: "published" } });
    expect(published).toMatchObject({ fromStatus: "scheduled", actorType: "agent" });
  });

  it("a disconnected account keeps verification and a human can still request removal", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, publishTaskId } = await vkPublishing(svc, w);
    await svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0) }, { taskId: publishTaskId });
    await updateAccountSettings((await AccountModel.findByPk(w.vkId))!, { isActive: false });
    expect(await variantRow(vk.id)).toMatchObject({ status: "scheduled", needsHuman: true });
    const check = await svc.claimTask(w.agent, { types: ["verify"] });
    expect(check?.task.variantId).toBe(vk.id);
    await svc.releaseTask(w.agent, check!.task.id);
    await svc.revokeApproval(w.user, vk.id);
    expect((await svc.claimTask(w.agent, { types: ["unschedule"] }))?.task.variantId).toBe(vk.id);
  });

  it("scheduledFor in the past → verify is due now; markFailed via verify → failed + needsHuman", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, publishTaskId } = await vkPublishing(svc, w);
    await svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0 - 60_000) }, { taskId: publishTaskId });
    const [verify] = await openTasks(vk.id);
    expect(new Date(verify.runAt).getTime()).toBe(T0);
    const ctx = await svc.claimTask(w.agent, { types: ["verify"] });
    expect(ctx?.task.id).toBe(String(verify.id));
    const failed = await svc.markFailed(w.agent, vk.id, "поста нет в ленте", { taskId: ctx!.task.id });
    expect(failed).toMatchObject({ status: "failed", needsHuman: true, errorReason: "поста нет в ленте" });
    expect((await AgentTaskModel.findByPk(verify.id))!.status).toBe("failed");
  });

  it("validation: the agent must hold the publish task; screenshot must be a ready media of the project; agent-only", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, publishTaskId } = await vkPublishing(svc, w);
    await expectCode(svc.markScheduled(w.agent2, vk.id, { scheduledFor: new Date(T0) }, { taskId: publishTaskId }), "LEASE_LOST");
    await expectCode(svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0) }, { taskId: "999999" }), "LEASE_LOST");
    await expectCode(svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date("nope") }, { taskId: publishTaskId }), "VALIDATION");
    await expectCode(
      svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0), screenshotMediaId: "987654" }, { taskId: publishTaskId }),
      "VALIDATION",
    );
    await expectCode(svc.markScheduled(w.user as never, vk.id, { scheduledFor: new Date(T0) }, { taskId: publishTaskId }), "FORBIDDEN");
    expect((await variantRow(vk.id)).status).toBe("publishing");
  });

  it("verify lease: expiry and release leave the variant scheduled; exhausted attempts fail it", async () => {
    const { svc, advance } = makeService();
    const w = await world();
    const { vk, publishTaskId } = await vkPublishing(svc, w);
    await svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0) }, { taskId: publishTaskId });
    const ctx = await svc.claimTask(w.agent, { types: ["verify"] });
    await svc.releaseTask(w.agent, ctx!.task.id);
    expect((await variantRow(vk.id)).status).toBe("scheduled");
    expect((await AgentTaskModel.findByPk(ctx!.task.id))!.status).toBe("pending");

    await svc.claimTask(w.agent, { types: ["verify"] });
    advance(120);
    expect(await svc.expireLeases()).toBeGreaterThanOrEqual(1);
    expect((await variantRow(vk.id)).status).toBe("scheduled");

    await AgentTaskModel.update({ maxAttempts: 3 }, { where: { id: ctx!.task.id } });
    await svc.claimTask(w.agent, { types: ["verify"] }); // attempt 3
    advance(120);
    await svc.expireLeases();
    const row = await variantRow(vk.id);
    expect(row.status).toBe("failed");
    expect(row.needsHuman).toBe(true);
  });

  it("completeTask on verify: needs a link; with result.externalUrl it publishes", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk, publishTaskId } = await vkPublishing(svc, w);
    await svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0) }, { taskId: publishTaskId });
    const ctx = await svc.claimTask(w.agent, { types: ["verify"] });
    await expectCode(svc.completeTask(w.agent, ctx!.task.id, {}), "VALIDATION");
    await svc.completeTask(w.agent, ctx!.task.id, { externalUrl: "https://vk.com/wall-1_9" });
    expect(await variantRow(vk.id)).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall-1_9" });
  });

  it("verify tasks can't be created directly", async () => {
    const { svc } = makeService();
    const w = await world();
    await expectCode(svc.createTask(w.agent, { projectId: w.projectId, type: "verify", title: "x" }), "VALIDATION");
  });
});

describe("taking a scheduled post back", () => {
  async function scheduledVk(svc: WorkflowService, w: W) {
    const { vk, tg, publishTaskId } = await vkPublishing(svc, w);
    await svc.markScheduled(w.agent, vk.id, { scheduledFor: new Date(T0 + 86400_000), externalUrl: "https://vk.com/q/1" }, { taskId: publishTaskId });
    return { vk, tg };
  }

  it("revokeApproval: → pending_review, verify cancelled, unschedule task with the time and link", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await scheduledVk(svc, w);
    const [verify] = await openTasks(vk.id);
    const dto = await svc.revokeApproval(w.user, vk.id, "передумали");
    expect(dto).toMatchObject({ status: "pending_review", platformScheduledAt: null, approvedRevisionId: null });
    expect((await AgentTaskModel.findByPk(verify.id))!.status).toBe("cancelled");
    const [unschedule] = await openTasks(vk.id);
    expect(unschedule.type).toBe("unschedule");
    expect(unschedule.title).toContain("Снять с площадки");
    expect(unschedule.instructions).toContain("Снимите отложенный пост с площадки");
    expect(unschedule.payload).toMatchObject({ platformScheduledAt: new Date(T0 + 86400_000).toISOString(), externalUrl: "https://vk.com/q/1" });
    const ev = await ReviewEventModel.findOne({ where: { variantId: vk.id, action: "unschedule_requested" } });
    expect(ev?.taskId).toBe(String(unschedule.id));

    // Revocation in OpenPost alone cannot guarantee disappearance from the platform queue.
    await expectCode(svc.approve(w.user, vk.id, dto.currentRevisionId!), "CONFLICT");
    const ctx = await svc.claimTask(w.agent, { types: ["unschedule"] });
    expect(ctx?.task.id).toBe(String(unschedule.id));
    await expectCode(svc.completeTask(w.agent, ctx!.task.id, { removed: false }), "VALIDATION");
    expect((await variantRow(vk.id)).status).toBe("pending_review");
    const completed = await svc.completeTask(w.agent, ctx!.task.id, { removed: true });
    expect(completed.status).toBe("done");
    expect((await svc.approve(w.user, vk.id, dto.currentRevisionId!)).status).toBe("approved");
  });

  it("a failed removal needs explicit human confirmation before another approval", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await scheduledVk(svc, w);
    const dto = await svc.revokeApproval(w.user, vk.id);
    const ctx = await svc.claimTask(w.agent, { types: ["unschedule"] });
    const id = ctx!.task.id;
    await svc.failTask(w.agent, id, "check manually");
    await expectCode(svc.approve(w.user, vk.id, dto.currentRevisionId!), "CONFLICT");
    await expectCode(svc.completeTask(w.agent, id, { removed: true }), "INVALID_TRANSITION");
    await expectCode(svc.completeTask(w.user, id), "VALIDATION");
    await svc.completeTask(w.user, id, { removed: true });
    expect((await svc.approve(w.user, vk.id, dto.currentRevisionId!)).status).toBe("approved");
  });

  it("cancelVariant: → cancelled + unschedule task", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await scheduledVk(svc, w);
    const dto = await svc.cancelVariant(w.user, vk.id);
    expect(dto.status).toBe("cancelled");
    const open = await openTasks(vk.id);
    expect(open.map((t) => t.type)).toEqual(["unschedule"]);
  });

  it("a new revision: user → unschedule + pending_review; agent → CONFLICT", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await scheduledVk(svc, w);
    await expectCode(svc.addRevision(w.agent, vk.id, { content: "правка агента" }), "CONFLICT");
    expect((await variantRow(vk.id)).status).toBe("scheduled");
    await svc.addRevision(w.user, vk.id, { content: "правка человека" });
    const row = await variantRow(vk.id);
    expect(row.status).toBe("pending_review");
    expect(row.approvedRevisionId).toBeNull();
    expect((await openTasks(vk.id)).map((t) => t.type)).toEqual(["unschedule"]);
  });

  it("human can mark an agent-scheduled post published; reschedule is refused", async () => {
    const { svc } = makeService();
    const w = await world();
    const { vk } = await scheduledVk(svc, w);
    await expectCode(svc.setVariantSchedule(w.user, vk.id, new Date(T0 + 7200_000)), "INVALID_TRANSITION");
    const dto = await svc.markPublishedManually(w.user, vk.id, { externalUrl: "https://vk.com/wall-1_5" });
    expect(dto.status).toBe("published");
    expect(await openTasks(vk.id)).toHaveLength(0);
  });
});

describe("publishMode = openpost", () => {
  it("approve → scheduled (system) at max(now, scheduledAt), no agent publish task", async () => {
    const { svc } = makeService();
    const w = await world();
    const later = new Date(T0 + 3 * 3600_000);
    const { tg } = await approvedPair(svc, w, later);
    expect(tg).toMatchObject({ status: "scheduled", platformScheduledAt: later.toISOString(), publishMode: "openpost", openTaskId: null });
    expect(await AgentTaskModel.count({ where: { variantId: tg.id, type: "publish" } })).toBe(0);
    const events = await ReviewEventModel.findAll({ where: { variantId: tg.id }, order: [["id", "ASC"]] });
    const sched = events.find((e) => e.action === "scheduled")!;
    expect(sched).toMatchObject({ fromStatus: "approved", toStatus: "scheduled", actorType: "system" });
    expect(sched.data).toMatchObject({ sender: "openpost", scheduledFor: later.toISOString() });

    // Without scheduledAt → now.
    const { tg: tg2 } = await approvedPair(svc, w);
    expect(tg2.platformScheduledAt).toBe(new Date(T0).toISOString());
  });

  it("uses the scheduling journal to stop legacy OpenPost jobs without a destination snapshot", async () => {
    const { svc } = makeService();
    const w = await world();
    const { tg } = await approvedPair(svc, w);
    await PostVariantModel.update({ automationFlags: {} }, { where: { id: tg.id } });
    const account = (await AccountModel.findByPk(w.tgId))!;
    await updateAccountSettings(account, { isActive: false });
    await updateAccountSettings(account, { isActive: true });
    expect(await variantRow(tg.id)).toMatchObject({ status: "pending_review", platformScheduledAt: null, approvedRevisionId: null });
    expect(await openTasks(tg.id)).toHaveLength(0);
  });

  it("a change of sender cancels the stale publish task and requires a new approval", async () => {
    const { svc } = makeService();
    const w = await world();
    // Account switched to openpost after approval: a pending agent publish task remains.
    await AccountModel.update({ publishMode: "agent" }, { where: { id: w.tgId } });
    const { tg } = await approvedPair(svc, w);
    expect(tg.status).toBe("approved");
    const stale = (await openTasks(tg.id))[0];
    expect(stale.type).toBe("publish");
    await AccountModel.update({ publishMode: "openpost" }, { where: { id: w.tgId } });

    const got: string[] = [];
    for (;;) {
      const ctx = await svc.claimTask(w.agent, { types: ["publish", "verify"] });
      if (!ctx) break;
      got.push(ctx.variant!.id);
      expect(ctx.variant!.publishMode).toBe("agent");
    }
    expect(got).not.toContain(tg.id);
    expect((await AgentTaskModel.findByPk(stale.id))!.status).toBe("cancelled");
    expect(await variantRow(tg.id)).toMatchObject({ status: "pending_review", approvedRevisionId: null, needsHuman: true, platformScheduledAt: null });
  });

  it("revoke / cancel just leave the sender's queue (no unschedule); blocked while sending", async () => {
    const { svc } = makeService();
    const w = await world();
    const { tg } = await approvedPair(svc, w);
    const revoked = await svc.revokeApproval(w.user, tg.id);
    expect(revoked).toMatchObject({ status: "pending_review", platformScheduledAt: null });
    expect(await openTasks(tg.id)).toHaveLength(0);

    const again = await svc.approve(w.user, tg.id, revoked.currentRevisionId!);
    expect(again.status).toBe("scheduled");
    const row = await variantRow(tg.id);
    setSendMarker(row, { token: "t", claimedAt: new Date(T0).toISOString(), until: new Date(T0 + 60_000).toISOString() });
    await row.save();
    await expectCode(svc.cancelVariant(w.user, tg.id), "CONFLICT");
    setSendMarker(row, null);
    await row.save();
    expect((await svc.cancelVariant(w.user, tg.id)).status).toBe("cancelled");
    expect(await openTasks(tg.id)).toHaveLength(0);
  });

  it("reschedule moves platformScheduledAt; retryPublish after failure → publishing for the sender, no agent task", async () => {
    const { svc, advance } = makeService();
    const w = await world();
    const { tg } = await approvedPair(svc, w);
    const at = new Date(T0 + 5 * 3600_000);
    const moved = await svc.setVariantSchedule(w.user, tg.id, at);
    expect(moved.platformScheduledAt).toBe(at.toISOString());

    await PostVariantModel.update({ status: "failed", errorReason: "boom", needsHuman: true }, { where: { id: tg.id } });
    advance(60);
    const retried = await svc.retryPublish(w.user, tg.id);
    expect(retried).toMatchObject({ status: "publishing", platformScheduledAt: new Date(T0 + 60_000).toISOString(), needsHuman: false, openTaskId: null });
    expect(await AgentTaskModel.count({ where: { variantId: tg.id, type: "publish" } })).toBe(0);
  });
});
