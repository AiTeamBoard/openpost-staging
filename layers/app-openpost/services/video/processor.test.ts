/**
 * The order of the background processing and what is written when, with ffmpeg replaced by steps the test finishes
 * by hand: every file's poster and size first, then the long steps one file at a time. The real ffmpeg is covered
 * by video.test.ts.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Steps started so far, e.g. "proxy a.mp4"; a step in `held` waits until the test lets it go. */
const steps = vi.hoisted(() => ({
  started: [] as string[],
  held: new Map<string, { promise: Promise<void>; release: () => void; fail: (e: Error) => void }>(),
}));

vi.mock("./ffmpeg.js", async (original) => {
  const real = await original<typeof import("./ffmpeg.js")>();
  const fs = await import("node:fs/promises");
  const p = await import("node:path");
  const step = async (name: string, file: string) => {
    const id = `${name} ${p.basename(file)}`;
    steps.started.push(id);
    await steps.held.get(id)?.promise;
  };
  return {
    ...real,
    probe: async (file: string) => {
      await step("probe", file);
      const heavy = !file.endsWith("light.mp4");
      return {
        durationSec: 10, width: heavy ? 1080 : 540, height: heavy ? 1920 : 960, fps: 30, hasVideo: true, hasAudio: true,
        videoCodec: "h264", audioCodec: "aac", bitRate: heavy ? 8_000_000 : 900_000,
      };
    },
    frame: async (file: string, _t: number, out: string) => {
      await step("frame", file);
      await fs.writeFile(out, "jpeg");
    },
    storyboard: async (file: string, out: string) => {
      await step("storyboard", file);
      await fs.writeFile(out, "sprite");
    },
    waveform: async (file: string) => {
      await step("waveform", file);
      return { bucketSec: 1, peaks: [0.5] };
    },
    proxy: async (file: string, out: string) => {
      await step("proxy", file);
      await fs.writeFile(out, "copy");
      return { width: 540, height: 960 };
    },
  };
});

const { createTestDb } = await import("../../test/db.js");
const { MediaFileModel } = await import("../../models/MediaFile.js");
const { createLocalDiskStorage } = await import("../media/LocalDiskStorage.js");
const { avMetaOf, createVideoProcessor } = await import("./processor.js");

let db: Awaited<ReturnType<typeof createTestDb>>;
let root: string;
let projectId: string;

beforeAll(async () => {
  db = await createTestDb();
  root = await mkdtemp(path.join(os.tmpdir(), "op-processor-"));
  projectId = String((await db.fixtures.project(await db.fixtures.user())).id);
});
afterAll(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  steps.started.length = 0;
  steps.held.clear();
});

function hold(id: string) {
  let release!: () => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    release = res;
    fail = rej;
  });
  promise.catch(() => undefined);
  const step = { promise, release, fail };
  steps.held.set(id, step);
  return step;
}

async function video(name: string): Promise<string> {
  await mkdir(path.join(root, projectId), { recursive: true });
  await writeFile(path.join(root, projectId, name), "video");
  const row = await MediaFileModel.create({
    projectId, name, fileUrl: "/media/x", mimeType: "video/mp4", size: 5, kind: "video", source: "agent", status: "ready",
    storagePath: `${projectId}/${name}`, metadata: { note: "kept" },
  } as never);
  return String(row.id);
}

const stateOf = async (id: string) => {
  const row = (await MediaFileModel.findByPk(id))!;
  return { av: avMetaOf(row.metadata), previewUrl: row.previewUrl, metadata: row.metadata as Record<string, unknown> };
};
const processor = () => createVideoProcessor({ storage: createLocalDiskStorage(root), log: () => undefined });
const started = (id: string) => vi.waitFor(() => expect(steps.started).toContain(id));

describe("video processing order", () => {
  it("the poster and the size are there before the filmstrip, the review before the light copy", async () => {
    const board = hold("storyboard a.mp4");
    const copy = hold("proxy a.mp4");
    const id = await video("a.mp4");
    const p = processor();
    p.enqueue(id);
    await started("storyboard a.mp4");

    const early = await stateOf(id);
    expect(early.previewUrl).toBe(`/media/${id}/frame?t=1.00&w=640`);
    expect(early.av).toMatchObject({ status: "running", durationSec: 10, width: 1080, height: 1920 });
    expect(steps.started).toEqual(["probe a.mp4", "frame a.mp4", "storyboard a.mp4"]);
    // the poster is the cached frame the address points to: opening it cuts nothing
    await p.frameFile(id, 1, 640);
    expect(steps.started.filter((s) => s === "frame a.mp4")).toHaveLength(1);

    board.release();
    await started("proxy a.mp4");
    expect((await stateOf(id)).av).toMatchObject({ status: "done", proxy: { status: "building" }, storyboard: { count: 10 } });
    copy.release();
    await p.idle();
    const end = await stateOf(id);
    expect(end.av).toMatchObject({ status: "done", proxy: { status: "ready", width: 540, size: 4 }, storyboard: { count: 10 }, waveform: { peaks: [0.5] } });
    expect(end.previewUrl).toBe(early.previewUrl);
    expect(end.metadata.note).toBe("kept");
  });

  it("every new video gets its poster at once; the long steps go one file at a time", async () => {
    const board = hold("storyboard q1.mp4");
    const names = ["q1.mp4", "q2.mp4", "q3.mp4"];
    const ids: string[] = [];
    for (const n of names) ids.push(await video(n));
    const p = processor();
    p.enqueue(ids[0]);
    await started("storyboard q1.mp4"); // its long steps are under way; then two more come
    ids.forEach((id) => p.enqueue(id));
    ids.forEach((id) => p.enqueue(id)); // already in the queue: not twice
    // the first one's filmstrip is not over, the posters of the others are already there
    await vi.waitFor(async () => {
      for (const id of ids) expect((await stateOf(id)).av).toMatchObject({ status: "running", width: 1080 });
    });
    for (const id of ids) expect((await stateOf(id)).previewUrl).toContain("/frame?t=1.00");
    expect(steps.started.filter((s) => s.startsWith("storyboard "))).toHaveLength(1);

    board.release();
    await p.idle(); // waits for both queues
    for (const id of ids) expect((await stateOf(id)).av).toMatchObject({ status: "done", proxy: { status: "ready" } });
    const long = steps.started.filter((s) => /^(storyboard|waveform|proxy) /.test(s));
    expect(long).toHaveLength(9);
    // a file's three steps stand together: no other file's step between them
    for (let i = 0; i < 9; i += 3) expect(new Set(long.slice(i, i + 3).map((s) => s.split(" ")[1])).size).toBe(1);
  });

  it("a video deleted while it waited is left alone; a broken one doesn't stop the queue", async () => {
    const board = hold("storyboard d1.mp4");
    hold("probe broken.mp4").fail(new Error("moov atom not found"));
    const [d1, d2, broken, d3] = [await video("d1.mp4"), await video("d2.mp4"), await video("broken.mp4"), await video("d3.mp4")];
    const p = processor();
    p.enqueue(d1);
    await started("storyboard d1.mp4"); // busy with the first: the others wait after their quick step
    [d2, broken, d3].forEach((id) => p.enqueue(id));
    await vi.waitFor(async () => {
      for (const id of [d2, d3]) expect((await stateOf(id)).previewUrl).toBeTruthy();
      expect((await stateOf(broken)).av?.status).toBe("failed");
    });
    await MediaFileModel.destroy({ where: { id: d2 } });
    board.release();
    await p.idle();
    expect(steps.started).not.toContain("storyboard d2.mp4");
    expect((await stateOf(broken)).av).toMatchObject({ status: "failed", error: "moov atom not found" });
    expect((await stateOf(d3)).av?.status).toBe("done");
    // and it can be queued again
    steps.held.clear();
    p.enqueue(broken);
    await p.idle();
    expect((await stateOf(broken)).av?.status).toBe("done");
  });

  it("a failed copy, poster or filmstrip leaves the video done", async () => {
    hold("proxy c.mp4").fail(new Error("no space"));
    hold("frame c.mp4").fail(new Error("no frame"));
    hold("storyboard c.mp4").fail(new Error("no tiles"));
    const id = await video("c.mp4");
    const p = processor();
    p.enqueue(id);
    await p.idle();
    const { av, previewUrl } = await stateOf(id);
    expect(av).toMatchObject({ status: "done", proxy: null, storyboard: null, waveform: { peaks: [0.5] } });
    expect(previewUrl).toContain("/frame?t=1.00"); // cut again when somebody opens it
  });

  it("a light original gets no copy", async () => {
    const id = await video("light.mp4");
    const p = processor();
    p.enqueue(id);
    await p.idle();
    expect(steps.started).not.toContain("proxy light.mp4");
    expect((await stateOf(id)).av).toMatchObject({ status: "done", proxy: null });
  });
});
