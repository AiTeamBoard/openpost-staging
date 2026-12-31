import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { accountAudienceInput, createAudience } from "../audiences.js";
import { newId } from "../../models/ids.js";
import type { AgentActor, UserActor } from "./contracts.js";
import { createWorkflowService } from "./WorkflowServiceImpl.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.close(); });

async function fixture() {
  let currentTime = new Date("2026-12-31T10:00:00.000Z");
  const ownerId = await db.fixtures.user();
  const { id: projectId } = await db.fixtures.project(ownerId);
  const audience = await createAudience(projectId, { name: "Resto", language: "ru" });
  const aud = await accountAudienceInput(projectId, audience.id);
  const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {}, ...aud });
  const tg = await AccountModel.create({ projectId, name: "TG", socialNetwork: "telegram", category: "social", credentials: {}, ...aud });
  const manual = await AccountModel.create({ projectId, name: "Manual", socialNetwork: "facebook", category: "social", publishMode: "human", credentials: {}, ...aud });
  const worker = await AgentWorkerModel.create({ ownerId, name: "builder", keyPrefix: "opw_vb", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: worker.id, ownerId, allowedProjectIds: [projectId] };
  const svc = createWorkflowService({ now: () => currentTime });
  const advance = (ms: number) => { currentTime = new Date(currentTime.getTime() + ms); };
  const variant = async (accountId: string, content = "Исходный пост", format: "post" | "short" = "post") =>
    (await svc.createPublication(user, {
      name: "Рецепт", projectId,
      variants: [{ accountId, format, revision: { content } }],
    })).variants[0];
  const media = (overrides: Partial<{
    kind: "image" | "video" | "audio";
    status: "uploading" | "ready" | "failed";
    mimeType: string;
    metadata: Record<string, unknown>;
  }> = {}) => MediaFileModel.create({
    projectId,
    name: "clip.mp4",
    fileUrl: `/api/media/${newId()}`,
    kind: overrides.kind ?? "video",
    source: "upload",
    mimeType: overrides.mimeType ?? "video/mp4",
    size: 1024,
    storagePath: `test/${newId()}.mp4`,
    status: overrides.status ?? "ready",
    metadata: overrides.metadata ?? { av: { status: "done", version: 2, hasVideo: true, width: 1080, height: 1920, durationSec: 30 } },
  });
  return { projectId, vk, tg, manual, user, agent, svc, advance, now: () => currentTime, variant, media };
}

describe("video build ordering (Stage 2)", () => {
  it("keeps a 15-second cancel window, deduplicates requestId and preserves source on cancel", async () => {
    const w = await fixture();
    const v = await w.variant(w.vk.id);
    const requestId = newId();
    const input = {
      requestId,
      expectedRevisionId: v.currentRevisionId!,
      format: "short" as const,
      separate: false,
      frame: "9:16",
      durationSec: 30,
      content: "Черновик клипа",
      title: null,
      mediaIds: [],
      note: "Сделать динамично",
    };

    const first = await w.svc.queueVideoBuild(w.user, v.id, input);
    const second = await w.svc.queueVideoBuild(w.user, v.id, input);
    expect(second.id).toBe(first.id);
    expect(new Date(first.runAt).getTime() - w.now().getTime()).toBe(15_000);
    await expect(w.svc.queueVideoBuild(w.user, v.id, { ...input, content: "Другой текст" }))
      .rejects.toMatchObject({ code: "CONFLICT" });

    // Status exposes serverTime and the queued task.
    const status = await w.svc.videoBuild(w.user, v.id);
    expect(status.task?.id).toBe(first.id);
    expect(status.serverTime).toBe(w.now().toISOString());

    // At 14s the agent still cannot claim the task; user can cancel and keep source intact.
    w.advance(14_000);
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    const cancelled = await w.svc.cancelTask(w.user, first.id);
    expect(cancelled.status).toBe("cancelled");
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({
      currentRevisionId: v.currentRevisionId,
      format: "post",
      content: "Исходный пост",
      status: "pending_review",
    });

    // At 15s+ the cancelled task stays unclaimable.
    w.advance(2_000);
    expect(await w.svc.claimTask(w.agent)).toBeNull();
    const after = await w.svc.videoBuild(w.user, v.id);
    expect(after.task?.status).toBe("cancelled");
    expect((after.task?.payload.videoBuild as { draft: { content: string } }).draft.content).toBe("Черновик клипа");
  });

  it("validates format, frame, duration and file before accepting a build result", async () => {
    const w = await fixture();
    const v = await w.variant(w.vk.id);
    await expect(w.svc.queueVideoBuild(w.user, v.id, {
      requestId: newId(), expectedRevisionId: v.currentRevisionId!, format: "short", separate: false, frame: "16:9", content: "x",
    })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.queueVideoBuild(w.user, v.id, {
      requestId: newId(), expectedRevisionId: v.currentRevisionId!, format: "short", separate: false, frame: "9:16", durationSec: -1, content: "x",
    })).rejects.toMatchObject({ code: "VALIDATION" });
    const manualV = await w.variant(w.manual.id);
    await expect(w.svc.queueVideoBuild(w.user, manualV.id, {
      requestId: newId(), expectedRevisionId: manualV.currentRevisionId!, format: "post", separate: false, frame: "16:9", content: "x",
    })).rejects.toMatchObject({ code: "VALIDATION" });

    const task = await w.svc.queueVideoBuild(w.user, v.id, {
      requestId: newId(), expectedRevisionId: v.currentRevisionId!, format: "short", separate: false, frame: "9:16", durationSec: 30, content: "Клип",
    });
    w.advance(15_000);
    const job = await w.svc.claimTask(w.agent);
    expect(job?.task.id).toBe(task.id);
    expect(job?.accounts[0]?.format).toBe("short");
    expect(job?.reporting.suggestedStages.some((s) => s.key === "render")).toBe(true);

    // Wrong submission shortcuts must fail.
    await expect(w.svc.completeTask(w.agent, task.id, {})).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.submitForReview(w.agent, v.id, { taskId: task.id })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.addRevision(w.agent, v.id, { content: "Клип" }, { taskId: task.id })).rejects.toMatchObject({ code: "VALIDATION" });

    const wrongAspect = await w.media({ metadata: { av: { status: "done", version: 2, hasVideo: true, width: 1920, height: 1080, durationSec: 30 } } });
    const wrongDuration = await w.media({ metadata: { av: { status: "done", version: 2, hasVideo: true, width: 1080, height: 1920, durationSec: 12 } } });
    const audioOnly = await w.media({ kind: "video", metadata: { av: { status: "done", version: 2, hasVideo: false, width: null, height: null, durationSec: 30 } } });
    const unready = await w.media({ status: "uploading" });
    const valid = await w.media({ metadata: { av: { status: "done", version: 2, hasVideo: true, width: 1080, height: 1920, durationSec: 30.2 } } });

    await expect(w.svc.addRevision(w.agent, v.id, { content: "Клип", mediaIds: [wrongAspect.id] }, { taskId: task.id, submitVideoBuild: true }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.addRevision(w.agent, v.id, { content: "Клип", mediaIds: [wrongDuration.id] }, { taskId: task.id, submitVideoBuild: true }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.addRevision(w.agent, v.id, { content: "Клип", mediaIds: [audioOnly.id] }, { taskId: task.id, submitVideoBuild: true }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.addRevision(w.agent, v.id, { content: "Клип", mediaIds: [unready.id] }, { taskId: task.id, submitVideoBuild: true }))
      .rejects.toMatchObject({ code: "VALIDATION" });
    await expect(w.svc.addRevision(w.agent, v.id, { content: "Клип", mediaIds: [valid.id, wrongAspect.id] }, { taskId: task.id, submitVideoBuild: true }))
      .rejects.toMatchObject({ code: "VALIDATION" });

    // Valid video completes the task and moves the variant to pending_review with the new format.
    const completed = await w.svc.addRevision(w.agent, v.id, { content: "Готовый клип", mediaIds: [valid.id] }, { taskId: task.id, submitVideoBuild: true });
    expect((await AgentTaskModel.findByPk(task.id))?.status).toBe("done");
    expect(await PostVariantModel.findByPk(v.id)).toMatchObject({
      status: "pending_review",
      format: "short",
      currentRevisionId: completed.id,
      mediaIds: [valid.id],
      content: "Готовый клип",
    });
    const event = await ReviewEventModel.findOne({ where: { variantId: v.id, action: "submitted" }, order: [["id", "DESC"]] });
    expect(event?.data).toMatchObject({ sourceRevisionId: v.currentRevisionId, format: { from: "post", to: "short" } });
    // MCP's follow-up submitForReview is idempotent after the build revision was submitted.
    expect((await w.svc.submitForReview(w.agent, v.id, { taskId: task.id })).status).toBe("pending_review");
  });

  it("supports separate variants, blocks replacement during external removal and rejects stale results", async () => {
    const w = await fixture();
    const base = await w.variant(w.vk.id);
    await w.svc.approve(w.user, base.id, base.currentRevisionId!);
    const pubTask = await w.svc.claimTask(w.agent, { types: ["publish"] });
    await w.svc.markScheduled(w.agent, base.id, { scheduledFor: new Date(w.now().getTime() + 60_000), externalUrl: "https://vk.com/wall-1_2" }, { taskId: pubTask!.task.id });

    // Separate build is allowed from a scheduled post and visible on the source tab for lost-response recovery.
    const sep = await w.svc.queueVideoBuild(w.user, base.id, {
      requestId: newId(), expectedRevisionId: base.currentRevisionId!, format: "short", separate: true, frame: "9:16", content: "Отдельный клип",
    });
    expect(sep.variantId).not.toBe(base.id);
    expect((await w.svc.videoBuild(w.user, base.id)).task?.id).toBe(sep.id);
    expect((await w.svc.videoBuild(w.user, sep.variantId!)).task?.id).toBe(sep.id);

    // Revoking an externally scheduled post blocks in-place replacement until removal is confirmed.
    await w.svc.revokeApproval(w.user, base.id);
    const rev = (await PostVariantModel.findByPk(base.id))!;
    await expect(w.svc.queueVideoBuild(w.user, base.id, {
      requestId: newId(), expectedRevisionId: rev.currentRevisionId!, format: "post", separate: false, frame: "16:9", content: "Замена",
    })).rejects.toMatchObject({ code: "CONFLICT" });

    // Editing the source cancels the queued separate build.
    const removal = await w.svc.claimTask(w.agent, { types: ["unschedule"] });
    await w.svc.completeTask(w.agent, removal!.task.id, { removed: true });
    await w.svc.addRevision(w.user, base.id, { content: "Обновлённый исходник" });
    expect((await AgentTaskModel.findByPk(sep.id))?.status).toBe("cancelled");

    // A claimed build cannot overwrite after the user cancels it.
    const refreshed = (await PostVariantModel.findByPk(base.id))!;
    const replace = await w.svc.queueVideoBuild(w.user, base.id, {
      requestId: newId(), expectedRevisionId: refreshed.currentRevisionId!, format: "post", separate: false, frame: "16:9", content: "Видео",
    });
    w.advance(15_000);
    await w.svc.claimTask(w.agent);
    await w.svc.cancelTask(w.user, replace.id);
    expect((await PostVariantModel.findByPk(base.id))?.status).toBe("pending_review");
    const valid = await w.media({ metadata: { av: { status: "done", version: 2, hasVideo: true, width: 1920, height: 1080, durationSec: 20 } } });
    await expect(w.svc.addRevision(w.agent, base.id, { content: "Поздний ответ", mediaIds: [valid.id] }, { taskId: replace.id, submitVideoBuild: true }))
      .rejects.toThrow();
    expect((await PostVariantModel.findByPk(base.id))?.currentRevisionId).toBe(refreshed.currentRevisionId);
  });
});
