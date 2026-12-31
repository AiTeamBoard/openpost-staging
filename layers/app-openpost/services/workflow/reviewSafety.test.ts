import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { adaptPublication, buildAdaptPlan, type AdaptRequest } from "../adaptPlan.js";
import { accountAudienceInput, createAudience, updateAudience } from "../audiences.js";
import { createLocalDiskStorage } from "../media/LocalDiskStorage.js";
import { createMediaService } from "../media/MediaServiceImpl.js";
import { createProjectAccess } from "./access.js";
import { variantReadiness } from "../readiness.js";
import { claimForSend, dueForSender } from "./sender.js";
import type { AgentActor, UserActor } from "./contracts.js";
import { createWorkflowService } from "./WorkflowServiceImpl.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
const root = mkdtempSync(join(tmpdir(), "op-review-"));
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => {
  rmSync(root, { recursive: true, force: true });
  await db.close();
});

// Identical language and network are deliberately insufficient to select a channel.
// No scheduler loop, publisher, bot credentials or external worker in this fixture.
async function fixture() {
  const ownerId = await db.fixtures.user();
  const { id: projectId } = await db.fixtures.project(ownerId);
  const audience = (name: string) => createAudience(projectId, { name, language: "en" });
  const restaurants = await audience("Restaurants");
  const developers = await audience("Developers");
  const account = async (name: string, socialNetwork: string, audienceId: string, extra: Partial<AccountModel> = {}) =>
    AccountModel.create({
      projectId, name, socialNetwork, category: "social", credentials: {},
      ...await accountAudienceInput(projectId, audienceId), ...extra,
    });
  const tg = await account("News", "telegram", restaurants.id);
  const community = await account("Group", "telegram", restaurants.id, { category: "community" });
  const channel = await account("Kitchen", "youtube", restaurants.id);
  const other = await account("Code", "youtube", developers.id);
  const vk = await account("Delivery", "vk", restaurants.id);
  const disabled = await account("Closed", "vk", restaurants.id, { isActive: false });
  const manual = await account("Manual", "facebook", restaurants.id, { publishMode: "human" });
  const worker = await AgentWorkerModel.create({ ownerId, name: "test", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: worker.id, ownerId, allowedProjectIds: [projectId] };
  const svc = createWorkflowService();
  const generate = (id: string) => svc.createTask(user, { projectId, type: "generate", title: "Delivery", accountIds: [id] });
  const pending = async (id: string) => (await svc.createPublication(user, {
    name: "Delivery", projectId, variants: [{ accountId: id, revision: { content: "Lunch" } }],
  })).variants[0];
  return { projectId, restaurants, tg, community, channel, other, vk, disabled, manual, user, agent, svc, generate, pending };
}

async function confirmTarget(id: string) {
  const { targetReview } = await variantReadiness(id, { live: false });
  expect(targetReview).not.toBeNull();
  return { expectedTargetVersion: targetReview!.version };
}

describe("post preparation with explicit destinations", () => {
  it("keeps an uploaded image in a draft, returns a video for review and cancels a queued job", async () => {
    const w = await fixture();
    const media = createMediaService({ storage: createLocalDiskStorage(root), access: createProjectAccess() });
    const upload = async (name: string, mimeType: string) => {
      const slot = await media.createUploadSlot(w.agent, { projectId: w.projectId, name, mimeType });
      return media.receiveUpload(w.agent, slot.mediaId, Readable.from([Buffer.from(name)]), mimeType);
    };
    const image = await upload("cover.png", "image/png");
    const video = await upload("clip.mp4", "video/mp4");
    const v = await w.pending(w.vk.id);
    await w.svc.addRevision(w.user, v.id, { content: "Lunch", mediaIds: [image.id] });
    const change = await w.svc.requestChanges(w.user, v.id, "Make a clip");
    const job = await w.svc.claimTask(w.agent);
    expect(job?.task.id).toBe(change.openTaskId);
    expect(job?.currentRevision?.mediaIds).toEqual([image.id]);
    const opts = { taskId: job!.task.id };
    await w.svc.addRevision(w.agent, v.id, { content: "Lunch", mediaIds: [video.id] }, opts);
    const submitted = await w.svc.submitForReview(w.agent, v.id, opts);
    expect(submitted).toMatchObject({ status: "pending_review", mediaIds: [video.id], approvedRevisionId: null });
    const later = await w.svc.createTask(w.user, {
      projectId: w.projectId, type: "generate", title: "Later", accountIds: [w.tg.id], runAt: new Date(Date.now() + 15000),
    });
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    await w.svc.cancelTask(w.user, later.id);
    expect((await AgentTaskModel.findByPk(later.id))?.status).toBe("cancelled");
  });

  it("does not send when a text post becomes a clip in another tab", async () => {
    const w = await fixture();
    const v = await w.pending(w.vk.id);
    const changed = await w.svc.setVariantFormat(w.user, v.id, "short");
    expect(changed.currentRevisionId).not.toBe(v.currentRevisionId);
    await expect(w.svc.approve(w.user, v.id, v.currentRevisionId!)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.approve(w.user, v.id, changed.currentRevisionId!)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await AgentTaskModel.count({ where: { variantId: v.id } })).toBe(0);
    expect(await dueForSender(new Date())).not.toContain(v.id);
    const text = await w.svc.setVariantFormat(w.user, v.id, "post");
    expect((await w.svc.setVariantFormat(w.user, v.id, "post")).currentRevisionId).toBe(text.currentRevisionId);
    await expect(w.svc.approve(w.user, v.id, v.currentRevisionId!)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await w.svc.approve(w.user, v.id, text.currentRevisionId!)).status).toBe("approved");
  });

  it("rejects a different account even on the same network or in the same audience", async () => {
    const w = await fixture();
    for (const [given, returned] of [[w.tg, w.community], [w.channel, w.other], [w.tg, w.vk]]) {
      const task = await w.generate(given.id);
      expect((await w.svc.claimTask(w.agent))?.accounts.map(a => a.id)).toEqual([given.id]);
      await expect(w.svc.createPublication(w.agent, {
        projectId: w.projectId, taskId: task.id, name: "Wrong channel",
        variants: [{ accountId: returned.id, revision: { content: "x" } }],
      })).rejects.toMatchObject({ code: "VALIDATION" });
      expect((await AgentTaskModel.findByPk(task.id))?.publicationId).toBeNull();
      await w.svc.cancelTask(w.user, task.id);
    }
  });

  it("blocks a changed audience before claim and after claim, even with the same language", async () => {
    const w = await fixture();
    const first = await w.generate(w.tg.id);
    await w.tg.update({ audienceId: w.other.audienceId });
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    expect(await AgentTaskModel.findByPk(first.id)).toMatchObject({ status: "cancelled" });
    const second = await w.generate(w.tg.id);
    await w.svc.claimTask(w.agent);
    await w.tg.update({ audienceId: w.vk.audienceId });
    await expect(w.svc.getTask(w.agent, second.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.createPublication(w.agent, {
      projectId: w.projectId, taskId: second.id, name: "Stale",
      variants: [{ accountId: w.tg.id, revision: { content: "Text" } }],
    })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("limits an explicit assignment on an existing publication to the requested account", async () => {
    const w = await fixture();
    const v = await w.pending(w.tg.id);
    await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    const task = await w.svc.createTask(w.user, {
      projectId: w.projectId, type: "generate", title: "Add VK", publicationId: v.publicationId, accountIds: [w.vk.id],
    });
    expect((await w.svc.claimTask(w.agent, { types: ["generate"] }))?.task.id).toBe(task.id);
    await expect(w.svc.addVariant(w.agent, v.publicationId, w.community.id, { content: "Wrong" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.addVariant(w.agent, v.publicationId, w.vk.id, { content: "OK" })).resolves.toMatchObject({ accountId: w.vk.id });
  });

  it("rechecks the deferred audience at continuation, claim and delivery of the result", async () => {
    const w = await fixture();
    const { svc, user, agent, projectId, tg, vk, other } = w;
    const task = await svc.createTask(user, { projectId, type: "generate", title: "Two", accountIds: [tg.id, vk.id] });
    await svc.claimTask(agent);
    const pub = await svc.createPublication(agent, {
      projectId, taskId: task.id, name: "Test", variants: [{ accountId: tg.id, revision: { content: "Original" } }],
    });
    await svc.completeTask(agent, task.id);
    await svc.approve(user, pub.variants[0].id, pub.variants[0].currentRevisionId!);
    const next = () => svc.continuePrototype(user, pub.id, [vk.id]);
    const claim = () => svc.claimTask(agent, { types: ["generate"] });
    await vk.update({ audienceId: other.audienceId });
    await expect(next()).rejects.toMatchObject({ code: "CONFLICT" });
    await vk.update({ audienceId: tg.audienceId });
    await next();
    await vk.update({ isActive: false });
    expect(await claim()).toBeNull();
    await vk.update({ isActive: true });
    const last = await next();
    await expect(svc.addVariant(agent, pub.id, vk.id, { content: "Too early" })).rejects.toMatchObject({ code: "LEASE_LOST" });
    expect((await claim())?.task.id).toBe(last.id);
    await expect(svc.addVariant(agent, pub.id, other.id, { content: "Wrong channel" })).rejects.toMatchObject({ code: "CONFLICT" });
    await vk.update({ audienceId: other.audienceId });
    await expect(svc.addVariant(agent, pub.id, vk.id, { content: "Old audience" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await svc.getPublication(user, pub.id)).variants).toHaveLength(1);
  });

  it("does not approve over a pending or claimed replacement, even through save and approve", async () => {
    const w = await fixture();
    const v = await w.pending(w.vk.id);
    const job = await w.svc.createTask(w.user, { projectId: w.projectId, type: "revise", variantId: v.id, title: "Rebuild" });
    await expect(w.svc.approve(w.user, v.id, v.currentRevisionId!)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await w.svc.claimTask(w.agent))?.task.id).toBe(job.id);
    await expect(w.svc.addRevision(w.user, v.id, { content: "Replacement" }, {
      expectedRevisionId: v.currentRevisionId!, approve: true,
    })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await w.svc.listRevisions(w.user, v.id)).toHaveLength(1);
    expect(await AgentTaskModel.findByPk(job.id)).toMatchObject({ status: "claimed" });
    await w.svc.cancelTask(w.user, job.id);
    expect((await w.svc.approve(w.user, v.id, v.currentRevisionId!)).status).toBe("approved");
  });

  it("refuses a changed format while an agent prepares a replacement", async () => {
    const w = await fixture();
    const variant = await w.pending(w.vk.id);
    const change = await w.svc.requestChanges(w.user, variant.id, "Update");
    await w.svc.claimTask(w.agent);
    const opts = { taskId: change.openTaskId! };
    await w.svc.setVariantFormat(w.user, variant.id, "short");
    await expect(w.svc.addRevision(w.agent, variant.id, { content: "Old post" }, opts)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.submitForReview(w.agent, variant.id, opts)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.submitForReview(w.agent, variant.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.addRevision(w.agent, variant.id, { content: "No id" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("a language change stops pending work and a claimed revision while retaining the draft", async () => {
    const w = await fixture();
    const v = await w.pending(w.tg.id);
    const task = await w.svc.requestChanges(w.user, v.id, "Rewrite");
    const next = await w.generate(w.vk.id);
    await w.svc.claimTask(w.agent, { types: ["revise"] });
    await updateAudience(w.restaurants, { name: "Same readers", language: "en" });
    expect(await AgentTaskModel.findByPk(next.id)).toMatchObject({ status: "pending" });
    await updateAudience(w.restaurants, { language: "es" });
    for (const id of [next.id, task.openTaskId!]) {
      expect(await AgentTaskModel.findByPk(id)).toMatchObject({ status: "cancelled" });
    }
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({
      status: "changes_requested", currentRevisionId: v.currentRevisionId, needsHuman: true,
    });
    await expect(w.svc.addRevision(w.agent, v.id, { content: "Old language" }, { taskId: task.openTaskId! })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(w.svc.addRevision(w.user, v.id, { content: "Old client" })).rejects.toMatchObject({ code: "CONFLICT" });
    const revised = await w.svc.addRevision(w.user, v.id, { content: "Almuerzo" }, await confirmTarget(v.id));
    await w.svc.submitForReview(w.user, v.id);
    expect(await w.svc.approve(w.user, v.id, revised.id)).toMatchObject({ status: "approved", needsHuman: false });
  });

  it("checks activity at launch, approval, publish claim and retry", async () => {
    const w = await fixture();
    await expect(w.generate(w.disabled.id)).rejects.toMatchObject({ code: "VALIDATION" });
    const v = await w.pending(w.vk.id);
    await w.vk.update({ isActive: false });
    await expect(w.svc.approve(w.user, v.id, v.currentRevisionId!)).rejects.toMatchObject({ code: "VALIDATION" });
    await w.vk.update({ isActive: true });
    await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    await w.vk.update({ isActive: false });
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({ needsHuman: true, status: "pending_review", approvedRevisionId: null });
    const tg = await w.pending(w.tg.id);
    await w.svc.approve(w.user, tg.id, tg.currentRevisionId!);
    const claimed = await w.svc.claimTask(w.agent);
    await w.svc.markFailed(w.agent, tg.id, "offline", { taskId: claimed!.task.id });
    await w.tg.update({ isActive: false });
    await expect(w.svc.retryPublish(w.user, tg.id)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await w.svc.claimTask(w.agent)).toBeNull();
  });

  it("rechecks the approved channel in the built-in sender and keeps manual posts out of both queues", async () => {
    const w = await fixture();
    const manual = await w.pending(w.manual.id);
    expect((await w.svc.approve(w.user, manual.id, manual.currentRevisionId!)).openTaskId).toBeNull();
    await w.tg.update({ publishMode: "openpost", credentials: { chatId: "@original" } });
    const v = await w.pending(w.tg.id);
    await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    await w.tg.update({ credentials: { chatId: "@another" } });
    const now = new Date(Date.now() + 1000);
    expect(await claimForSend(v.id, now)).toBeNull();
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({ needsHuman: true, status: "failed" });
    expect(await dueForSender(now)).not.toContain(manual.id);
    expect(await w.svc.claimTask(w.agent)).toBeNull();
  });

  it("uses the exact preview, including the target audience, and creates no stray draft on error", async () => {
    const w = await fixture();
    const base = await w.pending(w.tg.id);
    await w.svc.approve(w.user, base.id, base.currentRevisionId!);
    const request = { publicationId: base.publicationId, accountId: w.vk.id, note: "Translate" };
    const plan = await buildAdaptPlan(request);
    const adapt = (extra: Partial<AdaptRequest> = {}) => adaptPublication(w.svc, w.user, { ...request, ...extra });
    await expect(adapt({ assignedWorkerId: randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await PostVariantModel.count({ where: { publicationId: base.publicationId } })).toBe(1);
    await w.vk.update({ audienceId: w.other.audienceId });
    await expect(adapt({ expectedPlanVersion: plan.version })).rejects.toMatchObject({ code: "CONFLICT" });
    await w.vk.update({ audienceId: w.tg.audienceId });
    await w.svc.addRevision(w.user, base.id, { content: "A different menu" });
    await expect(adapt({ expectedPlanVersion: plan.version })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await PostVariantModel.count({ where: { publicationId: base.publicationId } })).toBe(1);
    expect(await AgentTaskModel.count({ where: { projectId: w.projectId, type: "revise" } })).toBe(0);
  });

  it("never substitutes a different post's source, an inactive channel or a manual destination", async () => {
    const w = await fixture();
    const base = await w.pending(w.tg.id);
    const foreign = await w.pending(w.community.id);
    await w.svc.approve(w.user, base.id, base.currentRevisionId!);
    const request = { publicationId: base.publicationId, accountId: w.vk.id, note: "Shorten" };
    await expect(adaptPublication(w.svc, w.user, { ...request, sourceVariantId: foreign.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(adaptPublication(w.svc, w.user, { ...request, accountId: w.manual.id })).rejects.toMatchObject({ code: "VALIDATION" });
    await w.tg.update({ isActive: false });
    await expect(adaptPublication(w.svc, w.user, request)).rejects.toThrow();
    expect((await w.svc.getPublication(w.user, base.publicationId)).variants).toHaveLength(1);
  });

  it("pins the reviewed source and rejects withdrawn work before claim and after claim", async () => {
    const w = await fixture();
    for (const claimed of [false, true]) {
      const base = await w.pending(w.tg.id);
      await w.svc.approve(w.user, base.id, base.currentRevisionId!);
      const req = { publicationId: base.publicationId, accountId: w.vk.id, note: "Adapt" };
      const preview = await buildAdaptPlan(req);
      const done = await adaptPublication(w.svc, w.user, { ...req, expectedPlanVersion: preview.version });
      expect(done.task.payload).toMatchObject({ adaptFromVariantId: base.id, adaptFromRevisionId: base.currentRevisionId });
      const claim = () => w.svc.claimTask(w.agent, { types: ["revise"] });
      if (claimed) expect((await claim())?.task.id).toBe(done.task.id);
      await w.svc.revokeApproval(w.user, base.id);
      if (claimed) {
        await expect(w.svc.addRevision(w.agent, done.variant.id, { content: "Obsolete" }, { taskId: done.task.id })).rejects.toThrow();
      }
      expect(await claim()).toBeNull();
      expect(await AgentTaskModel.findByPk(done.task.id)).toMatchObject({ status: "cancelled" });
      expect(await PostVariantModel.findByPk(done.variant.id)).toMatchObject({ content: "Lunch", status: "draft", needsHuman: true });
    }
  });

  it("does not let a late adaptation overwrite the editor's revision", async () => {
    const w = await fixture();
    const base = await w.pending(w.tg.id);
    const result = await adaptPublication(w.svc, w.user, {
      publicationId: base.publicationId, accountId: w.vk.id, sourceVariantId: base.id, note: "Improve",
    });
    const job = await w.svc.claimTask(w.agent, { types: ["revise"] });
    expect(job?.task.id).toBe(result.task.id);
    const edit = await w.svc.addRevision(w.user, result.variant.id, { content: "Edited by a person" });
    await expect(w.svc.addRevision(w.agent, result.variant.id, { content: "Late reply" }, { taskId: result.task.id })).rejects.toThrow();
    await expect(w.svc.addRevision(w.agent, result.variant.id, { content: "Late reply without id" })).rejects.toThrow();
    await expect(w.svc.submitForReview(w.agent, result.variant.id)).rejects.toThrow();
    expect(await PostVariantModel.findByPk(result.variant.id)).toMatchObject({ currentRevisionId: edit.id });
  });

  it("does not deliver old tasks and approvals with no record of who they were for", async () => {
    const w = await fixture();
    const job = await w.generate(w.tg.id);
    await AgentTaskModel.update({ payload: {} }, { where: { id: job.id } });
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    expect(await AgentTaskModel.findByPk(job.id)).toMatchObject({ status: "cancelled" });
    const v = await w.pending(w.vk.id);
    const approved = await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    await PostVariantModel.update({ automationFlags: {} }, { where: { id: v.id } });
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    expect(await AgentTaskModel.findByPk(approved.openTaskId!)).toMatchObject({ status: "cancelled" });
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({ status: "pending_review", needsHuman: true });
    await w.tg.update({ publishMode: "openpost" });
    const local = await w.pending(w.tg.id);
    await w.svc.approve(w.user, local.id, local.currentRevisionId!);
    await PostVariantModel.update({ automationFlags: {} }, { where: { id: local.id } });
    expect(await claimForSend(local.id, new Date(Date.now() + 1000))).toBeNull();
    expect(await PostVariantModel.findByPk(local.id)).toMatchObject({ status: "pending_review", needsHuman: true });
    const fresh = await w.svc.addRevision(w.user, local.id, { content: "Checked again" }, await confirmTarget(local.id));
    expect((await w.svc.approve(w.user, local.id, fresh.id)).status).toBe("scheduled");
  });

  it("keeps external schedules with their original sender even when a legacy account is now local", async () => {
    const w = await fixture();
    const v = await w.pending(w.tg.id);
    await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    const publish = await w.svc.claimTask(w.agent, { types: ["publish"] });
    const scheduledFor = new Date(Date.now() + 10000);
    await w.svc.markScheduled(w.agent, v.id, { scheduledFor, externalUrl: "https://example.org/1" }, { taskId: publish!.task.id });
    await PostVariantModel.update({ automationFlags: {} }, { where: { id: v.id } });
    await w.tg.update({ publishMode: "openpost" });
    expect(await claimForSend(v.id, scheduledFor)).toBeNull();
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({ status: "scheduled" });
    await expect(w.svc.setVariantSchedule(w.user, v.id, new Date())).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await w.svc.revokeApproval(w.user, v.id);
    const removal = await w.svc.claimTask(w.agent, { types: ["unschedule"] });
    expect(removal?.task.payload).toMatchObject({ confirmRemoval: true, externalUrl: "https://example.org/1" });
    const checked = await w.svc.addRevision(w.user, v.id, { content: "Checked for the new account" }, await confirmTarget(v.id));
    await expect(w.svc.approve(w.user, v.id, checked.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await w.svc.completeTask(w.agent, removal!.task.id, { removed: true });
    expect((await w.svc.approve(w.user, v.id, checked.id)).status).toBe("scheduled");
  });

  it("refuses a changed source after claim and a superseded result at submit", async () => {
    const w = await fixture();
    const base = await w.pending(w.tg.id);
    const request = { publicationId: base.publicationId, accountId: w.vk.id, note: "Shorten" };
    const job = await adaptPublication(w.svc, w.user, request);
    const opts = { taskId: job.task.id };
    await w.svc.claimTask(w.agent);
    await w.svc.addRevision(w.agent, job.variant.id, { content: "New text" }, opts);
    await w.tg.update({ audienceId: w.other.audienceId });
    await expect(w.svc.getTask(w.agent, job.task.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(w.svc.submitForReview(w.agent, job.variant.id, opts)).rejects.toMatchObject({ code: "CONFLICT" });
    await w.svc.addRevision(w.user, base.id, { content: "New source" }, await confirmTarget(base.id));
    expect(await AgentTaskModel.findByPk(job.task.id)).toMatchObject({ status: "cancelled" });
    expect(await PostVariantModel.findByPk(job.variant.id)).toMatchObject({ content: "New text", status: "draft", needsHuman: true });
  });
});
