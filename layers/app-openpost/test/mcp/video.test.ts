import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { callerOfAgent } from "../../mcp/access.js";
import { WORKFLOW_GUIDE } from "../../mcp/tools/overview.js";
import { platformChecks } from "../../mcp/tools/video.js";
import { createLocalDiskStorage } from "../../services/media/LocalDiskStorage.js";
import { createMediaService } from "../../services/media/MediaServiceImpl.js";
import { getServices, resetServices, setServices } from "../../services/registry.js";
import { createVideoNotesService, type VideoNoteDTO } from "../../services/video/notes.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { AgentActor, TaskContext, UserActor, VariantDTO } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

describe("OpenPost MCP video tools", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let agent: IMcpCaller;
  let user: UserActor;
  let projectId: number;
  let accountId: number;

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    const access = createProjectAccess();
    const storage = createLocalDiskStorage("/tmp/op-mcp-video-unused");
    setServices({
      access,
      workflow: createWorkflowService({ access }),
      storage,
      media: createMediaService({ storage, access }),
      videoNotes: createVideoNotesService({ access }),
      scheduler: fakeScheduler(),
    });
    server = serverWithTools();
    const ownerId = await db.fixtures.user();
    user = { type: "user", userId: ownerId, isAdmin: false };
    projectId = Number((await db.fixtures.project(ownerId)).id);
    accountId = Number((await AccountModel.create({ projectId, name: "Shorts", socialNetwork: "youtube", category: "social", credentials: {} })).id);
    const worker = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_t", keyHash: randomUUID() });
    const actor: AgentActor = { type: "agent", workerId: Number(worker.id), ownerId, allowedProjectIds: [] };
    agent = callerOfAgent(actor);
  });
  afterAll(async () => {
    resetServices();
    await db.close();
  });

  const video = async (name: string, av?: Record<string, unknown>) =>
    Number(
      (
        await MediaFileModel.create({
          projectId,
          name,
          fileUrl: "/media/x",
          mimeType: "video/mp4",
          size: 10,
          kind: "video",
          source: "agent",
          status: "ready",
          storagePath: `${projectId}/${name}`,
          metadata: av ? { av: { status: "done", version: 1, ...av, waveform: { bucketSec: 0.05, peaks: [0.1] } } } : {},
        } as never)
      ).id,
    );

  it("revise loop: claim with videoNotes → upsert with video data → resolve each → submit", async () => {
    const v1 = await video("v1.mp4");
    const pub = (await call(server, agent, "openpost.content.publications.create", {
      projectId,
      name: "Шортс",
      variants: [{ accountId, content: "Шортс", mediaIds: [v1], video: { scenes: [{ start: 0, end: 3, label: "Интро" }] } }],
    })) as { variants: VariantDTO[] };
    const variantId = pub.variants[0].id;

    const { videoNotes, workflow } = getServices();
    const n1 = await videoNotes.add(user, variantId, { kind: "comment", startSec: 1, endSec: 2, text: "Темно, осветлить" });
    const n2 = await videoNotes.add(user, variantId, { kind: "text", startSec: 2, endSec: 4, text: "Скидка" });
    await workflow.requestChanges(user, variantId, "Посмотри метки");

    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["revise"] })) as TaskContext;
    expect(ctx.videoNotes.map((n) => n.id)).toEqual([n1.id, n2.id]);
    expect(ctx.task.instructions).toContain("Посмотри метки");
    expect(ctx.currentRevision!.video!.scenes[0].label).toBe("Интро");

    const listed = (await call(server, agent, "openpost.video.notes.list", { variantId })) as { notes: VideoNoteDTO[] };
    expect(listed.notes[0].frameUrl).toBe(`/media/${v1}/frame?t=1.00&w=640`);

    const v2 = await video("v2.mp4");
    await call(server, agent, "openpost.content.variants.upsert", {
      variantId,
      taskId: ctx.task.id,
      mediaIds: [v2],
      video: { subtitles: [{ start: 2, end: 4, text: "Скидка" }] },
      note: "осветлил, добавил текст",
    });
    await call(server, agent, "openpost.video.notes.resolve", { noteId: n1.id, status: "done", reply: "осветлил" });
    const err = await callError(server, agent, "openpost.video.notes.resolve", { noteId: n2.id, status: "declined" });
    expect(err.message).toMatch(/^VALIDATION/);
    const half = (await call(server, agent, "openpost.review.submit", { variantId, taskId: ctx.task.id })) as { warnings?: string[] };
    expect(half.warnings?.[0]).toContain(`#${n2.id}`);
    // after submit the agent may still answer the note it missed
    await call(server, agent, "openpost.video.notes.reply", { noteId: n2.id, text: "Какой шрифт?" });
    const done = (await call(server, agent, "openpost.video.notes.resolve", { noteId: n2.id, status: "done", newStartSec: 1.5, newEndSec: 3.5 })) as VideoNoteDTO;
    expect(done).toMatchObject({ status: "done", newStartSec: 1.5, reply: "Сделано" });
    expect(done.thread.map((m) => m.text)).toEqual(["Какой шрифт?", "Сделано"]);

    const history = (await call(server, agent, "openpost.content.variants.history", { variantId })) as { revisions: Array<{ video: unknown }> };
    expect(history.revisions.at(-1)!.video).toEqual({ scenes: [], subtitles: [{ start: 2, end: 4, text: "Скидка" }] });

    // no tool lets the agent place or reopen notes
    for (const name of ["openpost.video.notes.add", "openpost.video.notes.reopen", "openpost.video.notes.delete"]) {
      expect((await callError(server, agent, name, {})).message).toBeTruthy();
    }
  });

  it("frame and probe", async () => {
    const v = await video("p.mp4", { durationSec: 240, width: 1920, height: 1080, hasVideo: true, hasAudio: true });
    const pub = (await call(server, agent, "openpost.content.publications.create", {
      projectId,
      name: "probe",
      variants: [{ accountId, content: "x", mediaIds: [v] }],
    })) as { variants: VariantDTO[] };
    expect(await call(server, agent, "openpost.video.frame", { mediaId: v, t: 12.5 })).toMatchObject({ url: `/media/${v}/frame?t=12.50&w=640` });
    const probe = (await call(server, agent, "openpost.video.probe", { mediaId: v, variantId: pub.variants[0].id })) as {
      av: Record<string, unknown>;
      checks: Array<{ ok: boolean }>;
    };
    expect(probe.av.durationSec).toBe(240);
    expect(probe.av.waveform).toBeUndefined();
    expect(probe.checks.map((c) => c.ok)).toEqual([false, false]); // > 3 min, not 9:16
    expect(platformChecks("youtube", 30, 1080, 1920).every((c) => c.ok)).toBe(true);
    expect(platformChecks("dzen", 30, 1080, 1920)).toEqual([]);
  });

  it("the guide explains the video loop", () => {
    expect(WORKFLOW_GUIDE).toContain("openpost.video.notes.resolve");
    expect(WORKFLOW_GUIDE).toContain("Video posts and video review");
  });
});
