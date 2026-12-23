import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { createLocalDiskStorage } from "../media/LocalDiskStorage.js";
import { createMediaService } from "../media/MediaServiceImpl.js";
import { createProjectAccess } from "../workflow/access.js";
import { WorkflowError, type AgentActor, type UserActor } from "../workflow/contracts.js";
import { createWorkflowService } from "../workflow/WorkflowServiceImpl.js";
import { createChunk } from "../chunks.js";
import { createVideoNotesService, noteLine, normalizeProps } from "./notes.js";
import { createVideoProcessor, avMetaOf } from "./processor.js";
import { normalizeRevisionVideo } from "./revisionVideo.js";
import { storyboardLayout } from "./ffmpeg.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

async function expectCode(p: Promise<unknown>, code: WorkflowError["code"]) {
  await expect(p).rejects.toBeInstanceOf(WorkflowError);
  await expect(p).rejects.toMatchObject({ code });
}

async function world() {
  const ownerId = await db.fixtures.user();
  const project = await db.fixtures.project(ownerId);
  const projectId = String(project.id);
  const shorts = await AccountModel.create({ projectId, name: "Shorts", socialNetwork: "youtube", category: "social", credentials: {} });
  const worker = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: String(worker.id), ownerId, allowedProjectIds: [] };
  const media = async (kind: "video" | "image" | "audio", name: string) =>
    String(
      (
        await MediaFileModel.create({
          projectId,
          name,
          fileUrl: "/media/x",
          mimeType: kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : "image/png",
          size: 1,
          kind,
          source: "agent",
          status: "ready",
          storagePath: `${projectId}/${name}`,
          metadata: {},
        } as never)
      ).id,
    );
  return { projectId, shortsId: String(shorts.id), user, agent, media };
}

describe("revision video data", () => {
  it("normalizes scenes and subtitles, rejects bad spans", () => {
    expect(normalizeRevisionVideo(null)).toBeNull();
    expect(normalizeRevisionVideo({ scenes: [] })).toBeNull();
    const v = normalizeRevisionVideo({
      scenes: [
        { start: 5, end: 9, label: " Блюдо " },
        { start: 0, end: 5, label: "Интро" },
      ],
      subtitles: [{ start: "1.5", end: 3, text: "Привет" }],
    });
    expect(v!.scenes.map((s) => s.label)).toEqual(["Интро", "Блюдо"]);
    expect(v!.subtitles[0]).toEqual({ start: 1.5, end: 3, text: "Привет" });
    expect(() => normalizeRevisionVideo({ scenes: [{ start: 3, end: 2, label: "x" }] })).toThrow(WorkflowError);
    expect(() => normalizeRevisionVideo({ subtitles: [{ start: 0, end: 1, text: "" }] })).toThrow(WorkflowError);
    expect(() => normalizeRevisionVideo("nope")).toThrow(WorkflowError);
  });

  it("storyboard layout keeps at most 100 tiles in 10 columns", () => {
    expect(storyboardLayout(30, 1080, 1920)).toMatchObject({ intervalSec: 1, count: 30, cols: 10, rows: 3, tileW: 160, tileH: 284 });
    const long = storyboardLayout(600, 1920, 1080);
    expect(long.count).toBeLessThanOrEqual(100);
    expect(long.intervalSec).toBe(6);
  });

  it("props get defaults and are clamped", () => {
    expect(normalizeProps("text", { x: 150, fontSize: 99, color: "#FFF" })).toMatchObject({ x: 100, y: 20, fontSize: 30, color: "#fff", bold: true });
    expect(normalizeProps("audio", { audioMode: "duck" })).toMatchObject({ audioMode: "duck", duckDb: 12, volume: 1 });
    expect(() => normalizeProps("audio", { audioMode: "loud" })).toThrow(WorkflowError);
    expect(() => normalizeProps("text", { color: "red" })).toThrow(WorkflowError);
    expect(normalizeProps("comment", { x: 10 })).toEqual({});
  });
});

describe("video notes: review → revise → answers", () => {
  it("human notes go to the agent with the revise task; the agent answers each; the human reopens", async () => {
    const w = await world();
    const access = createProjectAccess();
    const workflow = createWorkflowService({ access });
    const notes = createVideoNotesService({ access });
    const video1 = await w.media("video", "v1.mp4");
    const logo = await w.media("image", "logo.png");
    const music = await w.media("audio", "music.mp3");

    const pub = await workflow.createPublication(w.agent, {
      projectId: w.projectId,
      name: "Летнее меню",
      variants: [
        {
          accountId: w.shortsId,
          revision: { content: "Шортс", mediaIds: [video1], video: { scenes: [{ start: 0, end: 4, label: "Интро" }] } },
        },
      ],
      submit: true,
    });
    const variantId = pub.variants[0].id;

    // agent can't place notes; the human can
    await expectCode(notes.add(w.agent as never, variantId, { kind: "comment", startSec: 1, text: "x" }), "FORBIDDEN");
    const c = await notes.add(w.user, variantId, { kind: "comment", startSec: 3, endSec: 5, text: "Убрать логотип в углу" });
    expect(c).toMatchObject({ kind: "comment", mediaId: video1, revisionNumber: 1, status: "open" });
    expect(c.frameUrl).toBe(`/media/${video1}/frame?t=3.00&w=640`);
    const t = await notes.add(w.user, variantId, { kind: "text", startSec: 7, endSec: 11, text: "−20% до 31.12", props: { y: 18 } });
    expect(t.props).toMatchObject({ x: 50, y: 18, color: "#ffffff" });
    const img = await notes.add(w.user, variantId, { kind: "image", startSec: 12, endSec: 15, assetMediaId: logo, props: { x: 85, y: 10, w: 20 } });
    expect(img.asset?.name).toBe("logo.png");
    const aud = await notes.add(w.user, variantId, { kind: "audio", startSec: 0, assetMediaId: music, props: { audioMode: "duck" } });
    expect(aud.endSec).toBeNull();

    // validation
    await expectCode(notes.add(w.user, variantId, { kind: "text", startSec: 1, text: "no range" }), "VALIDATION");
    await expectCode(notes.add(w.user, variantId, { kind: "image", startSec: 1, endSec: 2 }), "VALIDATION");
    await expectCode(notes.add(w.user, variantId, { kind: "image", startSec: 1, endSec: 2, assetMediaId: music }), "VALIDATION");
    await expectCode(notes.add(w.user, variantId, { kind: "comment", startSec: 5, endSec: 4, text: "x" }), "VALIDATION");
    await expectCode(notes.add(w.user, variantId, { kind: "comment", startSec: 1, text: "x", mediaId: logo }), "VALIDATION");

    // edit + delete an open note
    const moved = await notes.update(w.user, t.id, { startSec: 6.5 });
    expect(moved.startSec).toBe(6.5);
    const extra = await notes.add(w.user, variantId, { kind: "comment", startSec: 20, text: "лишняя" });
    await notes.remove(w.user, extra.id);
    expect((await notes.list(w.user, variantId)).map((n) => n.id)).toEqual([aud.id, c.id, t.id, img.id]);

    // placed but not sent: drafts, listed for the project
    expect([c, t, img, aud].every((n) => n.sentAt === null)).toBe(true);
    const unsent = await notes.unsent(w.user, w.projectId);
    expect(unsent).toHaveLength(1);
    expect(unsent[0]).toMatchObject({ variantId, publicationName: "Летнее меню", count: 4 });

    // «На доработку» without a comment: allowed because notes are open
    const changed = await workflow.requestChanges(w.user, variantId, "");
    const task = await AgentTaskModel.findByPk(changed.openTaskId!);
    expect(task!.type).toBe("revise");
    expect(task!.instructions).toContain("Правки на видео (4)");
    expect(task!.instructions).toContain(`#${c.id} 0:03–0:05 · замечание: Убрать логотип в углу`);
    expect(task!.instructions).toContain("вставить текст «−20% до 31.12»");
    expect((task!.payload as { videoNoteIds: string[] }).videoNoteIds).toHaveLength(4);

    // sent: no longer drafts
    expect((await notes.list(w.user, variantId)).every((n) => n.sentAt !== null)).toBe(true);
    expect(await notes.unsent(w.user, w.projectId)).toEqual([]);

    // the agent may not answer before it claims the task
    await expectCode(notes.resolve(w.agent, c.id, { status: "done" }), "FORBIDDEN");
    const ctx = await workflow.claimTask(w.agent, { types: ["revise"], projectId: w.projectId });
    expect(ctx!.videoNotes.map((n) => n.id)).toEqual([aud.id, c.id, t.id, img.id]);
    expect(ctx!.currentRevision!.video!.scenes[0].label).toBe("Интро");

    // new video, then the answers
    const video2 = await w.media("video", "v2.mp4");
    const rev2 = await workflow.addRevision(w.agent, variantId, { content: "Шортс", mediaIds: [video2], note: "перемонтировал" }, { taskId: task!.id });
    expect(rev2.video).toBeNull(); // new media, no edit data given → no stale scenes
    await expectCode(notes.resolve(w.agent, c.id, { status: "declined" }), "VALIDATION");
    const done = await notes.resolve(w.agent, c.id, { status: "done", reply: "убрал", newStartSec: 2, newEndSec: 4 });
    expect(done).toMatchObject({ status: "done", reply: "убрал", resolvedRevisionId: rev2.id, newStartSec: 2 });
    await notes.resolve(w.agent, t.id, { status: "done" });
    await notes.resolve(w.agent, img.id, { status: "declined", reply: "логотип перекрывает лицо" });
    await expectCode(notes.resolve(w.agent, img.id, { status: "done" }), "CONFLICT");
    await workflow.submitForReview(w.agent, variantId, { taskId: task!.id });
    // after submit the author of the waiting revision may still answer the rest
    await notes.resolve(w.agent, aud.id, { status: "done", reply: "музыку подложил" });

    // answered notes can't be edited or deleted, only reopened
    await expectCode(notes.update(w.user, c.id, { text: "x" }), "CONFLICT");
    await expectCode(notes.remove(w.user, c.id), "CONFLICT");
    const reopened = await notes.reopen(w.user, img.id, "Тогда в правый нижний угол");
    expect(reopened.status).toBe("open");
    expect(reopened.sentAt).toBeNull(); // a reopened edit is a draft again
    expect((await notes.unsent(w.user, w.projectId))[0]).toMatchObject({ variantId, count: 1, noteIds: [img.id] });
    expect(reopened.thread.map((m) => m.status)).toEqual(["declined", "reopened"]);
    await expectCode(notes.reopen(w.user, img.id), "CONFLICT");

    const journal = await ReviewEventModel.findAll({ where: { variantId }, order: [["id", "ASC"]] });
    expect(journal.filter((e) => e.action === "note_resolved")).toHaveLength(4);
    expect(journal.filter((e) => e.action === "note_reopened")).toHaveLength(1);

    // a human text-only edit keeps the agent's edit data
    await workflow.addRevision(w.agent, variantId, { content: "Шортс", mediaIds: [video2], video: { scenes: [{ start: 0, end: 2, label: "A" }] } });
    const humanRev = await workflow.addRevision(w.user, variantId, { content: "Шортс!", mediaIds: [video2] });
    expect(humanRev.video?.scenes[0].label).toBe("A");

    // requestChanges without comment and without open notes is still rejected
    await notes.resolve(w.user, img.id, { status: "done", reply: "сам поправлю" });
    await expectCode(workflow.requestChanges(w.user, variantId, " "), "VALIDATION");
  });

  it("cancel unsent edits: a new one is deleted, a reopened one goes back to the agent's answer", async () => {
    const w = await world();
    const access = createProjectAccess();
    const workflow = createWorkflowService({ access });
    const notes = createVideoNotesService({ access });
    const clip = await w.media("video", "cancel.mp4");
    const pub = await workflow.createPublication(w.user, {
      projectId: w.projectId,
      name: "Отмена",
      variants: [{ accountId: w.shortsId, revision: { content: "s", mediaIds: [clip] } }],
      submit: true,
    });
    const variantId = pub.variants[0].id;
    const answered = await notes.add(w.user, variantId, { kind: "comment", startSec: 1, text: "темно" });
    await notes.resolve(w.user, answered.id, { status: "declined", reply: "так задумано" });
    await notes.reopen(w.user, answered.id, "всё же осветлить");
    await notes.add(w.user, variantId, { kind: "comment", startSec: 2, text: "передумал" });
    expect((await notes.unsent(w.user, w.projectId))[0]).toMatchObject({ variantId, count: 2 });

    await expectCode(notes.discardUnsent(w.agent as never, [variantId]), "FORBIDDEN");
    expect(await notes.discardUnsent(w.user, [variantId, variantId])).toBe(2);
    expect(await notes.unsent(w.user, w.projectId)).toEqual([]);
    const after = await notes.list(w.user, variantId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: answered.id, status: "declined" });
    expect(after[0].thread.map((m) => m.status)).toEqual(["declined", "reopened", "declined"]);

    // sent edits are not drafts: cancelling leaves them with the agent
    const sent = await notes.add(w.user, variantId, { kind: "comment", startSec: 3, text: "обрезать конец" });
    await workflow.requestChanges(w.user, variantId, "");
    expect(await notes.discardUnsent(w.user, [variantId])).toBe(0);
    expect((await notes.list(w.user, variantId)).map((n) => n.id)).toContain(sent.id);
  });

  it("sending without «все площадки» goes to this variant only", async () => {
    const w = await world();
    const access = createProjectAccess();
    const workflow = createWorkflowService({ access });
    const notes = createVideoNotesService({ access });
    const clip = await w.media("video", "same.mp4");
    const vk = String((await AccountModel.create({ projectId: w.projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} })).id);
    const pub = await workflow.createPublication(w.user, {
      projectId: w.projectId,
      name: "Двое",
      variants: [
        { accountId: w.shortsId, revision: { content: "s", mediaIds: [clip] } },
        { accountId: vk, revision: { content: "v", mediaIds: [clip] } },
      ],
      submit: true,
    });
    const [shorts, vkV] = [w.shortsId, vk].map((a) => pub.variants.find((v) => v.accountId === a)!.id);
    await notes.add(w.user, shorts, { kind: "comment", startSec: 1, text: "Осветлить" });
    await workflow.requestChanges(w.user, shorts, "");
    const tasks = await AgentTaskModel.findAll({ where: { publicationId: pub.id, type: "revise" } });
    expect(tasks.map((x) => String(x.variantId))).toEqual([shorts]);
    expect((await PostVariantModel.findByPk(vkV))!.status).toBe("pending_review");
  });

  it("an edit applies to every platform with the same video, unless marked for one platform", async () => {
    const w = await world();
    const vk = String((await AccountModel.create({ projectId: w.projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} })).id);
    const tg = String((await AccountModel.create({ projectId: w.projectId, name: "TG", socialNetwork: "telegram", category: "social", credentials: {} })).id);
    const access = createProjectAccess();
    const workflow = createWorkflowService({ access });
    const notes = createVideoNotesService({ access });
    const clip = await w.media("video", "same.mp4");
    const other = await w.media("video", "other.mp4");
    const pub = await workflow.createPublication(w.user, {
      projectId: w.projectId,
      name: "Один ролик везде",
      variants: [
        { accountId: w.shortsId, revision: { content: "s", mediaIds: [clip] } },
        { accountId: vk, revision: { content: "v", mediaIds: [clip] } },
        { accountId: tg, revision: { content: "t", mediaIds: [other] } },
      ],
      submit: true,
    });
    const [shorts, vkV, tgV] = [w.shortsId, vk, tg].map((a) => pub.variants.find((v) => v.accountId === a)!.id);

    const all = await notes.add(w.user, shorts, { kind: "comment", startSec: 1, text: "Осветлить" });
    const only = await notes.add(w.user, shorts, { kind: "comment", startSec: 2, text: "Только для шортс: вертикальный титр", shared: false });
    expect(all.shared).toBe(true);
    expect(all.audience.map((a) => a.variantId)).toEqual([shorts, vkV]);
    expect(only.audience.map((a) => a.variantId)).toEqual([shorts]);
    // VK sees the shared edit, not the Shorts-only one; Telegram (another video) sees none
    expect((await notes.list(w.user, vkV)).map((n) => n.id)).toEqual([all.id]);
    expect(await notes.list(w.user, tgV)).toEqual([]);
    // an edit placed on VK is shared back to Shorts
    const fromVk = await notes.add(w.user, vkV, { kind: "comment", startSec: 3, text: "Логотип меньше" });
    expect((await notes.list(w.user, shorts)).map((n) => n.id)).toEqual([all.id, only.id, fromVk.id]);
    // the toggle can be switched later
    const narrowed = await notes.update(w.user, fromVk.id, { shared: false });
    expect(narrowed.audience.map((a) => a.variantId)).toEqual([vkV]);
    await notes.update(w.user, fromVk.id, { shared: true });

    // by default sending from Shorts is for Shorts alone; the shared edits stay drafts on VK's side
    // ... unless «все площадки» is asked: revise tasks for Shorts and VK (same shared edits), Telegram untouched
    await workflow.requestChanges(w.user, shorts, "", { allPlatforms: true });
    const tasks = await AgentTaskModel.findAll({ where: { publicationId: pub.id, type: "revise" }, order: [["id", "ASC"]] });
    expect(tasks.map((x) => String(x.variantId))).toEqual([shorts, vkV]);
    expect(tasks[0].instructions).toContain("[только для этой площадки]");
    expect(tasks[0].instructions).toContain("VK (#");
    expect(tasks[1].instructions).toContain("Общие правки видео, отправлены вместе с вариантом «Shorts»");
    expect(tasks[1].instructions).not.toContain("Только для шортс");
    const tgRow = await PostVariantModel.findByPk(tgV);
    expect(tgRow!.status).toBe("pending_review");

    // the agent fixes the clip once: answers on the Shorts task, the VK task then sees them answered
    const c1 = await workflow.claimTask(w.agent, { types: ["revise"], projectId: w.projectId });
    expect(c1!.variant!.id).toBe(shorts);
    const fixed = await w.media("video", "fixed.mp4");
    await workflow.addRevision(w.agent, shorts, { content: "s", mediaIds: [fixed] }, { taskId: c1!.task.id });
    for (const n of c1!.videoNotes) await notes.resolve(w.agent, n.id, { status: "done" });
    await workflow.submitForReview(w.agent, shorts, { taskId: c1!.task.id });
    const c2 = await workflow.claimTask(w.agent, { types: ["revise"], projectId: w.projectId });
    expect(c2!.variant!.id).toBe(vkV);
    expect(c2!.videoNotes.map((n) => [n.id, n.status])).toEqual([[all.id, "done"], [fromVk.id, "done"]]);
    // VK still sees them after it switches to the fixed clip (they were on the clip it used)
    await workflow.addRevision(w.agent, vkV, { content: "v", mediaIds: [fixed] }, { taskId: c2!.task.id });
    expect((await notes.list(w.user, vkV)).map((n) => n.id)).toEqual([all.id, fromVk.id]);
  });

  it("«+ Чанк» edit: the revise task gets that chunk with the moment and what to do", async () => {
    const w = await world();
    const access = createProjectAccess();
    const workflow = createWorkflowService({ access });
    const notes = createVideoNotesService({ access });
    const clip = await w.media("video", "clip.mp4");
    const logoFile = await w.media("image", "logo.png");
    const logo = await createChunk(w.projectId, { name: "Логотип", kind: "logo", auto: false, mediaIds: [logoFile] }, w.user);
    const other = await world();
    const foreign = await createChunk(other.projectId, { name: "Чужой", text: "…" }, other.user);
    const pub = await workflow.createPublication(w.agent, {
      projectId: w.projectId,
      name: "Ролик",
      variants: [{ accountId: w.shortsId, revision: { content: "s", mediaIds: [clip] } }],
      submit: true,
    });
    const variantId = pub.variants[0].id;

    await expectCode(notes.add(w.user, variantId, { kind: "chunk", startSec: 1 }), "VALIDATION");
    await expectCode(notes.add(w.user, variantId, { kind: "chunk", startSec: 1, props: { chunkId: String(foreign.id) } }), "VALIDATION");
    const n = await notes.add(w.user, variantId, { kind: "chunk", startSec: 12, text: "Поставь логотип в правый верхний угол", props: { chunkId: String(logo.id), x: 90, y: 8 } });
    expect(n).toMatchObject({ kind: "chunk", chunk: { id: String(logo.id), name: "Логотип", kind: "logo" }, props: { chunkId: String(logo.id), x: 90, y: 8 } });
    expect(noteLine(n)).toContain("используй чанк «Логотип»");

    // Only the chunk edit: no comment needed.
    await workflow.requestChanges(w.user, variantId, "");
    const ctx = (await workflow.claimTask(w.agent, { projectId: w.projectId }))!;
    expect(ctx.task.type).toBe("revise");
    expect(ctx.videoNotes.map((x) => x.id)).toEqual([n.id]);
    expect(ctx.chunks).toMatchObject([{ name: "Логотип", source: "explicit", media: [{ id: logoFile }] }]);
    expect(ctx.chunks[0].note).toContain("0:12: Поставь логотип в правый верхний угол");
    expect(ctx.task.instructions).toContain("«Логотип»: 0:12: Поставь логотип");
    await notes.resolve(w.agent, n.id, { status: "done", reply: "Логотип стоит с 0:12" });
  });

  it("notes of another owner's project are not found", async () => {
    const w = await world();
    const stranger: UserActor = { type: "user", userId: await db.fixtures.user(), isAdmin: false };
    const access = createProjectAccess();
    const workflow = createWorkflowService({ access });
    const notes = createVideoNotesService({ access });
    const video = await w.media("video", "v.mp4");
    const pub = await workflow.createPublication(w.agent, {
      projectId: w.projectId,
      name: "x",
      variants: [{ accountId: w.shortsId, revision: { content: "x", mediaIds: [video] } }],
    });
    const note = await notes.add(w.user, pub.variants[0].id, { kind: "comment", startSec: 0, text: "x" });
    await expectCode(notes.list(stranger, pub.variants[0].id), "NOT_FOUND");
    await expectCode(notes.get(stranger, note.id), "NOT_FOUND");
    expect(noteLine(note)).toMatch(/^#[0-9a-f-]{36} 0:00 · замечание: x$/);
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)("video processing (ffmpeg)", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "op-video-"));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("an uploaded video gets probe data, a storyboard, a waveform, frames and a poster", async () => {
    const w = await world();
    const src = path.join(root, "src.mp4");
    // 3 s, 360×640 (9:16), 25 fps, with a 440 Hz tone
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=360x640:rate=25:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", src,
    ]);
    const storage = createLocalDiskStorage(path.join(root, "media"));
    const video = createVideoProcessor({ storage, log: () => undefined });
    const media = createMediaService({
      storage,
      access: createProjectAccess(),
      onReady: (m) => {
        if (m.kind === "video" || m.kind === "audio") video.enqueue(m.id);
      },
    });
    const { createReadStream } = await import("node:fs");
    const dto = await media.upload(w.user, { projectId: w.projectId, name: "clip.mp4", mimeType: "video/mp4", body: createReadStream(src) });
    await new Promise((r) => setTimeout(r, 10));
    await video.idle();

    const row = await MediaFileModel.findByPk(dto.id);
    const av = avMetaOf(row!.metadata)!;
    expect(av.status).toBe("done");
    expect(av.durationSec).toBeGreaterThan(2.9);
    expect(av).toMatchObject({ width: 360, height: 640, fps: 25, hasVideo: true, hasAudio: true });
    expect(av.storyboard).toMatchObject({ count: 3, cols: 3, rows: 1, tileW: 160 });
    expect(av.waveform!.peaks.length).toBeGreaterThan(10);
    expect(Math.max(...av.waveform!.peaks)).toBeGreaterThan(0.1);
    expect(row!.previewUrl).toBe(`/media/${dto.id}/frame?t=1.00&w=640`);
    expect((await media.get(w.user, dto.id)).av?.durationSec).toBeGreaterThan(2.9);

    const board = await video.storyboardFile(dto.id);
    expect((await stat(board!)).size).toBeGreaterThan(1000);
    const frame = await video.frameFile(dto.id, 1.5, 300);
    expect(frame).toMatch(/frames\/1500_320\.jpg$/);
    expect((await stat(frame)).size).toBeGreaterThan(1000);
    // past the end → clamped to the last frame, still a picture
    const last = await video.frameFile(dto.id, 99, 160);
    expect((await stat(last)).size).toBeGreaterThan(500);

    // what a feed shows of it: the centre square, or its circle; cached apart from the whole frame
    const square = await video.frameFile(dto.id, 1.5, 320, "square");
    expect(square).toMatch(/frames\/1500_320_square\.jpg$/);
    const size = (f: string) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", f]).toString()).streams[0];
    expect(size(square)).toMatchObject({ width: 320, height: 320 });
    expect(size(frame)).toMatchObject({ width: 320, height: 568 });
    const circle = await video.frameFile(dto.id, 1.5, 320, "circle");
    expect(size(circle)).toMatchObject({ width: 320, height: 320 });
    expect(circle).not.toBe(square);

    // a small h264 original plays as is: no copy
    expect(av.proxy).toBeNull();
    expect((await media.get(w.user, dto.id)).av?.proxy).toBeNull();

    // a heavy original gets a light copy with the same duration
    const big = path.join(root, "big.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", big,
    ]);
    const heavy = await media.upload(w.user, { projectId: w.projectId, name: "big.mp4", mimeType: "video/mp4", body: createReadStream(big) });
    await new Promise((r) => setTimeout(r, 10));
    await video.idle();
    const hav = avMetaOf((await MediaFileModel.findByPk(heavy.id))!.metadata)!;
    expect(hav.proxy).toMatchObject({ status: "ready", width: 540, height: 960 });
    const copy = await video.proxyFile(heavy.id);
    expect((await stat(copy!)).size).toBeLessThan((await stat(big)).size);
    const copyInfo = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", copy!]).toString());
    expect(Math.abs(Number(copyInfo.format.duration) - hav.durationSec!)).toBeLessThan(0.1);
    expect((await media.get(w.user, heavy.id)).av?.proxy?.url).toBe(`/media/${heavy.id}/preview`);

    // audio files get the waveform too; images are ignored
    const wav = path.join(root, "a.wav");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=2", wav]);
    const audio = await media.upload(w.user, { projectId: w.projectId, name: "a.wav", mimeType: "audio/wav", body: createReadStream(wav) });
    expect(audio.kind).toBe("audio");
    await new Promise((r) => setTimeout(r, 10));
    await video.idle();
    const aav = avMetaOf((await MediaFileModel.findByPk(audio.id))!.metadata)!;
    expect(aav).toMatchObject({ status: "done", hasVideo: false, hasAudio: true, storyboard: null });
    await expectCode(video.frameFile(audio.id, 0), "VALIDATION");

    // a broken file → failed, not a crash
    const bad = await media.upload(w.user, { projectId: w.projectId, name: "bad.mp4", mimeType: "video/mp4", body: Readable.from([Buffer.from("not a video")]) });
    await new Promise((r) => setTimeout(r, 10));
    await video.idle();
    expect(avMetaOf((await MediaFileModel.findByPk(bad.id))!.metadata)!.status).toBe("failed");

    // sweep queues rows never processed or failed (the broken file, fake rows of the other tests), not the done ones
    const notDone = async () =>
      (await MediaFileModel.findAll({ where: { status: "ready" } })).filter((m) => (m.kind === "video" || m.kind === "audio") && avMetaOf(m.metadata)?.status !== "done").length;
    const pending = await notDone();
    expect(pending).toBeGreaterThan(0);
    expect(await video.sweep()).toBe(pending);
    await video.idle();
    expect(avMetaOf((await MediaFileModel.findByPk(dto.id))!.metadata)!.status).toBe("done");
    await video.removeDerived(dto.id);
    expect(await video.storyboardFile(dto.id)).toBeNull();
  }, 60_000);
});
