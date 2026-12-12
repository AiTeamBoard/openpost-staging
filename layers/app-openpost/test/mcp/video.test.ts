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
  let projectId: string;
  let accountId: string;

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
    projectId = String((await db.fixtures.project(ownerId)).id);
    accountId = String((await AccountModel.create({ projectId, name: "Shorts", socialNetwork: "youtube", category: "social", credentials: {} })).id);
    const worker = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_t", keyHash: randomUUID() });
    const actor: AgentActor = { type: "agent", workerId: String(worker.id), ownerId, allowedProjectIds: [] };
    agent = callerOfAgent(actor);
  });
  afterAll(async () => {
    resetServices();
    await db.close();
  });

  const video = async (name: string, av?: Record<string, unknown>) =>
    String(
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

  it("Telegram: the safe field reaches the agent (task context, probe, feed frame)", async () => {
    const tg = String((await AccountModel.create({ projectId, name: "TG", socialNetwork: "telegram", category: "social", credentials: {} })).id);
    const v = await video("tg.mp4", { durationSec: 30, width: 1080, height: 1920, hasVideo: true, hasAudio: true });
    const pub = (await call(server, agent, "openpost.content.publications.create", {
      projectId,
      name: "tg",
      variants: [{ accountId: tg, content: "x", mediaIds: [v], format: "short" }],
    })) as { variants: VariantDTO[] };
    const variantId = pub.variants[0].id;

    const probe = (await call(server, agent, "openpost.video.probe", { mediaId: v, variantId })) as {
      safeField: { shape: string; y: number; h: number; px: { y: number; h: number }; guide: string } | null;
    };
    expect(probe.safeField).toMatchObject({ shape: "square", y: 21.88, h: 56.25, px: { y: 420, h: 1080 } });
    expect(probe.safeField!.guide).toContain("captions");

    // the feed view is the platform's crop of the frame; the full view stays whole
    expect(await call(server, agent, "openpost.video.frame", { mediaId: v, t: 3, view: "feed", variantId })).toMatchObject({
      view: "feed",
      url: `/media/${v}/frame?t=3.00&w=640&crop=square`,
    });
    expect(await call(server, agent, "openpost.video.frame", { mediaId: v, t: 3 })).toMatchObject({ view: "full", url: `/media/${v}/frame?t=3.00&w=640` });
    expect((await callError(server, agent, "openpost.video.frame", { mediaId: v, t: 3, view: "feed" })).message).toMatch(/needs variantId/);

    // a platform that does not crop: the whole frame, with a note
    const yt = (await call(server, agent, "openpost.content.publications.create", {
      projectId,
      name: "yt",
      variants: [{ accountId, content: "x", mediaIds: [v] }],
    })) as { variants: VariantDTO[] };
    const whole = (await call(server, agent, "openpost.video.frame", { mediaId: v, t: 3, view: "feed", variantId: yt.variants[0].id })) as { url: string; note?: string };
    expect(whole.url).not.toContain("crop=");
    expect(whole.note).toContain("shown whole");
    const ytProbe = (await call(server, agent, "openpost.video.probe", { mediaId: v, variantId: yt.variants[0].id })) as { safeField: unknown };
    expect(ytProbe.safeField).toBeNull();

    // the task context carries the fields next to the formats
    await getServices().workflow.requestChanges(user, variantId, "Перемонтировать");
    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["revise"] })) as TaskContext;
    const account = ctx.accounts.find((a) => String(a.id) === tg) as unknown as { safeFields: Record<string, { shape: string; px: { y: number } }> };
    expect(account.safeFields.short).toMatchObject({ shape: "square", px: { y: 420 } });
    expect(account.safeFields.video_note.shape).toBe("circle");
    expect(WORKFLOW_GUIDE).toContain("safe field");
  });

  it("picture review: marks (spot, area, background, text) → revise task → agent redraws, answers, submits", async () => {
    const image = async (name: string) =>
      String(
        (
          await MediaFileModel.create({
            projectId,
            name,
            fileUrl: "/media/x",
            mimeType: "image/png",
            size: 10,
            kind: "image",
            source: "agent",
            status: "ready",
            storagePath: `${projectId}/${name}`,
            metadata: {},
          } as never)
        ).id,
      );
    const cover = await image("cover.png");
    const pub = (await call(server, agent, "openpost.content.publications.create", {
      projectId,
      name: "Обложка",
      variants: [{ accountId, content: "Пост с обложкой", mediaIds: [cover] }],
    })) as { variants: VariantDTO[] };
    const variantId = pub.variants[0].id;
    const { videoNotes, workflow } = getServices();

    // a spot, an area, the background, a text — picture notes have no time
    const spot = await videoNotes.add(user, variantId, { kind: "comment", text: "Здесь чашка кофе", props: { x: 30, y: 40 }, startSec: 99 });
    const area = await videoNotes.add(user, variantId, { kind: "comment", text: "Убрать людей", props: { x: 70, y: 60, w: 20, h: 30 } });
    const bg = await videoNotes.add(user, variantId, { kind: "comment", text: "Фон — тёплый закат", props: { fullFrame: true, x: 10, y: 10 } });
    const text = await videoNotes.add(user, variantId, { kind: "text", text: "−20%", props: { x: 50, y: 15, fontSize: 8 } });
    expect(spot).toMatchObject({ mediaKind: "image", mediaId: cover, startSec: 0, endSec: null, props: { x: 30, y: 40 }, frameUrl: `/media/${cover}` });
    expect(area.props).toEqual({ x: 70, y: 60, w: 20, h: 30 });
    expect(bg.props).toEqual({ fullFrame: true });
    expect(text.props).toMatchObject({ x: 50, y: 15, fontSize: 8 });
    await expect(videoNotes.add(user, variantId, { kind: "audio", assetMediaId: cover })).rejects.toThrow(/audio/);

    await workflow.requestChanges(user, variantId, "Переделай обложку");
    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["revise"] })) as TaskContext;
    expect(ctx.videoNotes.map((n) => n.id)).toEqual([spot.id, area.id, bg.id, text.id]);
    expect(ctx.task.instructions).toContain("Правки на картинках (обложках) (4)");
    expect(ctx.task.instructions).toContain("область: центр 70%/60%, 20% × 30%");
    expect(ctx.task.instructions).toContain("весь кадр / фон");
    expect(ctx.reporting.suggestedStages.map((s) => s.key)).toContain("redraw");

    const cover2 = await image("cover2.png");
    await call(server, agent, "openpost.tasks.plan", {
      taskId: ctx.task.id,
      message: "Перерисую обложку",
      stages: [{ key: "redraw", title: "Перерисовать" }, { key: "submit", title: "На проверку" }],
    });
    await call(server, agent, "openpost.content.variants.upsert", { variantId, taskId: ctx.task.id, mediaIds: [cover2], note: "новая обложка" });
    for (const n of [spot, area, bg]) await call(server, agent, "openpost.video.notes.resolve", { noteId: n.id, status: "done" });
    await call(server, agent, "openpost.video.notes.resolve", { noteId: text.id, status: "declined", reply: "Генератор не пишет кириллицу" });
    await call(server, agent, "openpost.tasks.progress", { taskId: ctx.task.id, stage: "redraw", message: "Не смог вписать текст «−20%»", level: "error" });
    await call(server, agent, "openpost.review.submit", { variantId, taskId: ctx.task.id });

    const all = await videoNotes.list(user, variantId);
    expect(all.map((n) => n.status)).toEqual(["done", "done", "done", "declined"]);
    // the agent's error report is in the task log, at level error (→ the bell)
    const log = await workflow.listTaskLog(user, ctx.task.id);
    expect(log.some((e) => e.level === "error" && e.message.includes("−20%"))).toBe(true);
  });

  it("the guide explains the video loop", () => {
    expect(WORKFLOW_GUIDE).toContain("openpost.video.notes.resolve");
    expect(WORKFLOW_GUIDE).toContain("Video posts and video review");
    expect(WORKFLOW_GUIDE).toContain("Picture and cover review");
  });
});
