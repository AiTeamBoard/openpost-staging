import { access, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Op } from "sequelize";
import { MediaFileModel } from "../../models/MediaFile.js";
import { WorkflowError, type MediaStorage } from "../workflow/contracts.js";
import {
  frame,
  type FrameCrop,
  needsProxy,
  probe,
  proxy,
  storyboard,
  storyboardLayout,
  waveform,
  type ProbeResult,
  type ProxyInfo,
  type StoryboardInfo,
  type Waveform,
} from "./ffmpeg.js";

/**
 * Background processing of uploaded video / audio (ffmpeg): duration and size (probe), a filmstrip
 * sprite for the review timeline (storyboard) and the sound wave (waveform). The result lives in
 * `media_files.metadata.av`; derived files under `<MEDIA_ROOT>/.derived/<mediaId>/`.
 * Two queues: the size and a poster of every new file at once (under a second each — what lists and the feed
 * show), then the long steps, one file at a time: the filmstrip and the wave, then the light playback copy.
 * One at a time on purpose: ffmpeg takes every core, so side by side each of them only ends later (measured).
 * Frames for the agent and the UI are cut on request and cached there too.
 *
 * Local disk only (needs MediaStorage.localPath). VIDEO_PROCESSING=off disables it.
 */

/** 2: + the light playback copy (proxy). A bump re-processes old files on the next start. */
export const AV_META_VERSION = 2;

export interface AvMeta extends Partial<ProbeResult> {
  status: "running" | "done" | "failed";
  error?: string;
  version: number;
  processedAt?: string;
  storyboard?: StoryboardInfo | null;
  waveform?: Waveform | null;
  /**
   * Light copy for playback in the review (GET /media/<id>/preview). `building` while ffmpeg works;
   * null = the original is light enough (play it) or the copy failed.
   */
  proxy?: (ProxyInfo & { status: "ready" }) | { status: "building" } | null;
}

/** metadata.av of a media row (or null when not processed). */
export function avMetaOf(metadata: unknown): AvMeta | null {
  let m = metadata;
  if (typeof m === "string") {
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  const av = (m as { av?: unknown } | null)?.av;
  return av && typeof av === "object" ? (av as AvMeta) : null;
}

/**
 * The folder name of a row's derived files: its id, or for rows from before uuids the former number
 * (`metadata.derivedKey`, set by migration v18 — the files were not moved).
 */
export function derivedKeyOf(mediaId: string, metadata: unknown): string {
  let m = metadata;
  if (typeof m === "string") {
    try {
      m = JSON.parse(m);
    } catch {
      m = null;
    }
  }
  const key = (m as { derivedKey?: unknown } | null)?.derivedKey;
  return typeof key === "string" && /^[0-9]+$/.test(key) ? key : mediaId;
}

/** Derived files of a media row: relative to MEDIA_ROOT. */
export const derivedDir = (key: string) => `.derived/${key}`;
const storyboardPath = (key: string) => `${derivedDir(key)}/storyboard.jpg`;
const proxyPath = (key: string) => `${derivedDir(key)}/preview.mp4`;
const framePath = (key: string, ms: number, width: number, crop?: FrameCrop) =>
  `${derivedDir(key)}/frames/${ms}_${width}${crop ? `_${crop}` : ""}.jpg`;

export const FRAME_WIDTHS = [160, 320, 640, 1280] as const;
const POSTER_WIDTH = 640;
/** Files probed at once. */
const QUICK_AT_ONCE = 2;

const exists = (file: string) => access(file).then(() => true, () => false);

export interface VideoProcessor {
  /** Queue a media row for processing (no-op for images / other / remote storage). */
  enqueue(mediaId: string): void;
  /** Queue every ready video/audio row not processed yet or failed before (e.g. no ffmpeg then); returns how many. */
  sweep(): Promise<number>;
  /** Wait until the queue is empty (tests). */
  idle(): Promise<void>;
  /** Process one row now (tests and the queue). */
  process(mediaId: string): Promise<AvMeta | null>;
  /** Absolute path of a cached JPEG frame at `atSec`, cut on first request. `crop`: only what the platform's feed shows. */
  frameFile(mediaId: string, atSec: number, width?: number, crop?: FrameCrop): Promise<string>;
  /** Absolute path of the storyboard sprite, or null when there is none (yet). */
  storyboardFile(mediaId: string): Promise<string | null>;
  /** Absolute path of the light playback copy, or null when there is none (yet). */
  proxyFile(mediaId: string): Promise<string | null>;
  /** Remove the derived files of a deleted media row (`key`: derivedKeyOf, taken before the row was gone). */
  removeDerived(key: string): Promise<void>;
}

export function createVideoProcessor(deps: { storage: MediaStorage; now?: () => Date; log?: (msg: string, err?: unknown) => void }): VideoProcessor {
  const { storage } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((msg: string, err?: unknown) => console.warn(`[openpost/video] ${msg}`, err ?? ""));
  const enabled = () => process.env.VIDEO_PROCESSING !== "off" && typeof storage.localPath === "function";

  /** What the first step found, for the long ones. */
  interface Prepared {
    mediaId: string;
    file: string;
    key: string;
    info: ProbeResult;
  }

  const fresh: string[] = [];
  const prepared: Prepared[] = [];
  const queued = new Set<string>();
  const quick = new Set<Promise<void>>();
  let long: Promise<void> | null = null;

  /** Small semaphore so a burst of frame requests doesn't start dozens of ffmpeg processes. */
  let frameSlots = 2;
  const frameWaiters: Array<() => void> = [];
  const frameInFlight = new Map<string, Promise<string>>();
  async function withFrameSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (frameSlots === 0) await new Promise<void>((r) => frameWaiters.push(r));
    else frameSlots -= 1;
    try {
      return await fn();
    } finally {
      const next = frameWaiters.shift();
      if (next) next();
      else frameSlots += 1;
    }
  }

  const local = (storagePath: string) => storage.localPath!(storagePath);

  const keyOf = async (mediaId: string) => derivedKeyOf(mediaId, (await MediaFileModel.findByPk(mediaId, { attributes: ["id", "metadata"] }))?.metadata);

  async function writeMeta(mediaId: string, av: AvMeta, extra: Record<string, unknown> = {}) {
    const row = await MediaFileModel.findByPk(mediaId);
    if (!row) return;
    const metadata = { ...((typeof row.metadata === "object" && row.metadata) || {}), av };
    await row.update({ metadata, ...extra });
  }

  /** Cut one frame (or take the cached one); simultaneous requests for the same frame share one ffmpeg. */
  async function cutFrame(row: MediaFileModel, sec: number, width: number, crop?: FrameCrop): Promise<string> {
    const ms = Math.round(sec * 1000);
    const rel = framePath(derivedKeyOf(String(row.id), row.metadata), ms, width, crop);
    const pending = frameInFlight.get(rel);
    if (pending) return pending;
    const out = local(rel);
    const job = (async () => {
      if (await exists(out)) return out;
      return withFrameSlot(async () => {
        await mkdir(path.dirname(out), { recursive: true });
        await frame(local(row.storagePath!), ms / 1000, out, width, crop);
        if (!(await exists(out))) throw new WorkflowError("NOT_FOUND", "No frame at this time");
        return out;
      });
    })().finally(() => frameInFlight.delete(rel));
    frameInFlight.set(rel, job);
    return job;
  }

  async function failed(mediaId: string, e: unknown): Promise<AvMeta> {
    const error = e instanceof Error ? e.message : String(e);
    log(`processing media ${mediaId} failed`, error);
    const av: AvMeta = { status: "failed", error: error.slice(0, 500), version: AV_META_VERSION, processedAt: now().toISOString() };
    await writeMeta(mediaId, av).catch(() => undefined);
    return av;
  }

  /** The quick step: the size, the length and a poster. Null = nothing to process, or it failed (written down). */
  async function prepare(mediaId: string): Promise<Prepared | null> {
    if (!enabled()) return null;
    const row = await MediaFileModel.findByPk(mediaId);
    if (!row || row.status !== "ready" || !row.storagePath || (row.kind !== "video" && row.kind !== "audio")) return null;
    const file = local(row.storagePath);
    await writeMeta(mediaId, { status: "running", version: AV_META_VERSION });
    try {
      const info = await probe(file);
      // A video without a poster gets one from its own frame (shown in previews and the library). Cut now, so that
      // the first person to open the list doesn't wait for ffmpeg; if that fails, it is cut when somebody asks.
      const extra: Record<string, unknown> = {};
      if (info.hasVideo && !row.previewUrl) {
        const t = Math.min(1, info.durationSec / 2).toFixed(2);
        await cutFrame(row, Number(t), POSTER_WIDTH).catch((e) => log(`poster of media ${mediaId} failed`, e));
        extra.previewUrl = `/media/${mediaId}/frame?t=${t}&w=${POSTER_WIDTH}`;
      }
      await writeMeta(mediaId, { status: "running", version: AV_META_VERSION, ...info }, extra);
      return { mediaId, file, key: derivedKeyOf(mediaId, row.metadata), info };
    } catch (e) {
      await failed(mediaId, e);
      return null;
    }
  }

  /** The long steps: the filmstrip and the wave (the review can start), then the light copy. */
  async function finish({ mediaId, file, key, info }: Prepared): Promise<AvMeta | null> {
    // Deleted while it waited for its turn.
    if (!(await MediaFileModel.findByPk(mediaId, { attributes: ["id"] }))) return null;
    try {
      let board: StoryboardInfo | null = null;
      if (info.hasVideo && info.durationSec > 0) {
        board = storyboardLayout(info.durationSec, info.width, info.height);
        const out = local(storyboardPath(key));
        await mkdir(path.dirname(out), { recursive: true });
        try {
          await storyboard(file, out, board);
        } catch (e) {
          log(`storyboard of media ${mediaId} failed`, e);
          board = null;
        }
      }
      let wave: Waveform | null = null;
      if (info.hasAudio) {
        try {
          wave = await waveform(file, info.durationSec);
        } catch (e) {
          log(`waveform of media ${mediaId} failed`, e);
        }
      }
      const wantProxy = info.hasVideo && needsProxy(info);
      const av: AvMeta = {
        status: "done",
        version: AV_META_VERSION,
        processedAt: now().toISOString(),
        ...info,
        storyboard: board,
        waveform: wave,
        proxy: wantProxy ? { status: "building" } : null,
      };
      // The review can start now (with the original); the light copy follows.
      await writeMeta(mediaId, av);
      if (wantProxy) {
        const out = local(proxyPath(key));
        try {
          const size = await proxy(file, out, info);
          av.proxy = { status: "ready", ...size, size: (await stat(out)).size };
        } catch (e) {
          log(`playback copy of media ${mediaId} failed`, e);
          av.proxy = null;
        }
        await writeMeta(mediaId, av);
      }
      return av;
    } catch (e) {
      return failed(mediaId, e);
    }
  }

  async function processOne(mediaId: string): Promise<AvMeta | null> {
    const found = await prepare(mediaId);
    if (found) return finish(found);
    const av = avMetaOf((await MediaFileModel.findByPk(mediaId, { attributes: ["id", "metadata"] }))?.metadata);
    return av?.status === "failed" ? av : null;
  }

  function pump() {
    while (fresh.length && quick.size < QUICK_AT_ONCE) {
      const id = fresh.shift()!;
      const job: Promise<void> = prepare(id)
        .catch((e) => {
          log(`processing media ${id} crashed`, e);
          return null;
        })
        .then((found) => {
          if (found) prepared.push(found);
          else queued.delete(id);
          quick.delete(job);
          pump();
        });
      quick.add(job);
    }
    if (!long && prepared.length) {
      const next = prepared.shift()!;
      long = finish(next)
        .then(
          () => undefined,
          (e) => log(`processing media ${next.mediaId} crashed`, e),
        )
        .then(() => {
          queued.delete(next.mediaId);
          long = null;
          pump();
        });
    }
  }

  async function loadForFrame(mediaId: string) {
    const row = await MediaFileModel.findByPk(mediaId, { attributes: ["id", "kind", "status", "storagePath", "metadata"] });
    if (!row || row.status !== "ready" || !row.storagePath) throw new WorkflowError("NOT_FOUND", "Media not found");
    if (row.kind !== "video") throw new WorkflowError("VALIDATION", "Frames exist only for videos");
    if (!enabled()) throw new WorkflowError("CONFLICT", "Video processing is not available on this server");
    return row;
  }

  return {
    enqueue(mediaId) {
      if (!enabled() || queued.has(mediaId)) return;
      queued.add(mediaId);
      fresh.push(mediaId);
      pump();
    },

    async sweep() {
      if (!enabled()) return 0;
      const rows = await MediaFileModel.findAll({
        attributes: ["id", "metadata"],
        where: { status: "ready", kind: { [Op.in]: ["video", "audio"] } },
        order: [["id", "ASC"]],
      });
      let n = 0;
      for (const row of rows) {
        const av = avMetaOf(row.metadata);
        // Failed ones are retried on every start: the usual cause is a missing ffmpeg, fixed by installing it.
        // …and a copy that was still being built when the server stopped.
        if (av && av.version === AV_META_VERSION && av.status === "done" && av.proxy?.status !== "building") continue;
        this.enqueue(String(row.id));
        n += 1;
      }
      return n;
    },

    async idle() {
      while (quick.size || long) await Promise.all([...quick, long]);
    },

    process: processOne,

    async frameFile(mediaId, atSec, width = 640, crop) {
      const row = await loadForFrame(mediaId);
      const w = FRAME_WIDTHS.reduce((best, x) => (Math.abs(x - width) < Math.abs(best - width) ? x : best), FRAME_WIDTHS[0] as number);
      const duration = avMetaOf(row.metadata)?.durationSec ?? null;
      let t = Number.isFinite(atSec) && atSec > 0 ? atSec : 0;
      // The last frame starts a bit before the end; asking past it yields no picture.
      if (duration && duration > 0) t = Math.min(t, Math.max(0, duration - 0.05));
      return cutFrame(row, t, w, crop);
    },

    async storyboardFile(mediaId) {
      if (!enabled()) return null;
      const out = local(storyboardPath(await keyOf(mediaId)));
      return (await exists(out)) ? out : null;
    },

    async proxyFile(mediaId) {
      if (!enabled()) return null;
      const out = local(proxyPath(await keyOf(mediaId)));
      return (await exists(out)) ? out : null;
    },

    async removeDerived(key) {
      if (!enabled()) return;
      await rm(local(derivedDir(key)), { recursive: true, force: true });
    },
  };
}
