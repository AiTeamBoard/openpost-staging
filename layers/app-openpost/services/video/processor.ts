import { access, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Op } from "sequelize";
import { MediaFileModel } from "../../models/MediaFile.js";
import { WorkflowError, type MediaStorage } from "../workflow/contracts.js";
import { frame, probe, storyboard, storyboardLayout, waveform, type ProbeResult, type StoryboardInfo, type Waveform } from "./ffmpeg.js";

/**
 * Background processing of uploaded video / audio (ffmpeg): duration and size (probe), a filmstrip
 * sprite for the review timeline (storyboard) and the sound wave (waveform). The result lives in
 * `media_files.metadata.av`; derived files under `<MEDIA_ROOT>/.derived/<mediaId>/`.
 * Frames for the agent and the UI are cut on request and cached there too.
 *
 * Local disk only (needs MediaStorage.localPath). VIDEO_PROCESSING=off disables it.
 */

export const AV_META_VERSION = 1;

export interface AvMeta extends Partial<ProbeResult> {
  status: "running" | "done" | "failed";
  error?: string;
  version: number;
  processedAt?: string;
  storyboard?: StoryboardInfo | null;
  waveform?: Waveform | null;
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

/** Derived files of a media row: relative to MEDIA_ROOT. */
export const derivedDir = (mediaId: number) => `.derived/${mediaId}`;
const storyboardPath = (mediaId: number) => `${derivedDir(mediaId)}/storyboard.jpg`;
const framePath = (mediaId: number, ms: number, width: number) => `${derivedDir(mediaId)}/frames/${ms}_${width}.jpg`;

export const FRAME_WIDTHS = [160, 320, 640, 1280] as const;

const exists = (file: string) => access(file).then(() => true, () => false);

export interface VideoProcessor {
  /** Queue a media row for processing (no-op for images / other / remote storage). */
  enqueue(mediaId: number): void;
  /** Queue every ready video/audio row without metadata.av (old uploads); returns how many. */
  sweep(): Promise<number>;
  /** Wait until the queue is empty (tests). */
  idle(): Promise<void>;
  /** Process one row now (tests and the queue). */
  process(mediaId: number): Promise<AvMeta | null>;
  /** Absolute path of a cached JPEG frame at `atSec`, cut on first request. */
  frameFile(mediaId: number, atSec: number, width?: number): Promise<string>;
  /** Absolute path of the storyboard sprite, or null when there is none (yet). */
  storyboardFile(mediaId: number): Promise<string | null>;
  /** Remove the derived files of a deleted media row. */
  removeDerived(mediaId: number): Promise<void>;
}

export function createVideoProcessor(deps: { storage: MediaStorage; now?: () => Date; log?: (msg: string, err?: unknown) => void }): VideoProcessor {
  const { storage } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((msg: string, err?: unknown) => console.warn(`[openpost/video] ${msg}`, err ?? ""));
  const enabled = () => process.env.VIDEO_PROCESSING !== "off" && typeof storage.localPath === "function";

  const queue: number[] = [];
  const queued = new Set<number>();
  let running: Promise<void> | null = null;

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

  async function writeMeta(mediaId: number, av: AvMeta, extra: Record<string, unknown> = {}) {
    const row = await MediaFileModel.findByPk(mediaId);
    if (!row) return;
    const metadata = { ...((typeof row.metadata === "object" && row.metadata) || {}), av };
    await row.update({ metadata, ...extra });
  }

  async function processOne(mediaId: number): Promise<AvMeta | null> {
    if (!enabled()) return null;
    const row = await MediaFileModel.findByPk(mediaId);
    if (!row || row.status !== "ready" || !row.storagePath || (row.kind !== "video" && row.kind !== "audio")) return null;
    const file = local(row.storagePath);
    await writeMeta(mediaId, { status: "running", version: AV_META_VERSION });
    try {
      const info = await probe(file);
      let board: StoryboardInfo | null = null;
      if (info.hasVideo && info.durationSec > 0) {
        board = storyboardLayout(info.durationSec, info.width, info.height);
        const out = local(storyboardPath(mediaId));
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
      const av: AvMeta = {
        status: "done",
        version: AV_META_VERSION,
        processedAt: now().toISOString(),
        ...info,
        storyboard: board,
        waveform: wave,
      };
      // A video without a poster gets one from its own frame (shown in previews and the library).
      const extra = info.hasVideo && !row.previewUrl ? { previewUrl: `/media/${mediaId}/frame?t=${Math.min(1, info.durationSec / 2).toFixed(2)}&w=640` } : {};
      await writeMeta(mediaId, av, extra);
      return av;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      log(`processing media ${mediaId} failed`, error);
      const av: AvMeta = { status: "failed", error: error.slice(0, 500), version: AV_META_VERSION, processedAt: now().toISOString() };
      await writeMeta(mediaId, av).catch(() => undefined);
      return av;
    }
  }

  function pump() {
    if (running) return;
    running = (async () => {
      while (queue.length) {
        const id = queue.shift()!;
        try {
          await processOne(id);
        } catch (e) {
          log(`processing media ${id} crashed`, e);
        } finally {
          queued.delete(id);
        }
      }
    })().finally(() => {
      running = null;
      if (queue.length) pump();
    });
  }

  async function loadForFrame(mediaId: number) {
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
      queue.push(mediaId);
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
        if (av && av.version === AV_META_VERSION && av.status !== "running") continue;
        this.enqueue(Number(row.id));
        n += 1;
      }
      return n;
    },

    async idle() {
      while (running) await running;
    },

    process: processOne,

    async frameFile(mediaId, atSec, width = 640) {
      const row = await loadForFrame(mediaId);
      const w = FRAME_WIDTHS.reduce((best, x) => (Math.abs(x - width) < Math.abs(best - width) ? x : best), FRAME_WIDTHS[0] as number);
      const duration = avMetaOf(row.metadata)?.durationSec ?? null;
      let t = Number.isFinite(atSec) && atSec > 0 ? atSec : 0;
      // The last frame starts a bit before the end; asking past it yields no picture.
      if (duration && duration > 0) t = Math.min(t, Math.max(0, duration - 0.05));
      const ms = Math.round(t * 1000);
      const rel = framePath(mediaId, ms, w);
      const out = local(rel);
      if (await exists(out)) return out;
      const pending = frameInFlight.get(rel);
      if (pending) return pending;
      const job = withFrameSlot(async () => {
        await mkdir(path.dirname(out), { recursive: true });
        await frame(local(row.storagePath!), ms / 1000, out, w);
        if (!(await exists(out))) throw new WorkflowError("NOT_FOUND", "No frame at this time");
        return out;
      }).finally(() => frameInFlight.delete(rel));
      frameInFlight.set(rel, job);
      return job;
    },

    async storyboardFile(mediaId) {
      if (!enabled()) return null;
      const out = local(storyboardPath(mediaId));
      return (await exists(out)) ? out : null;
    },

    async removeDerived(mediaId) {
      if (!enabled()) return;
      await rm(local(derivedDir(mediaId)), { recursive: true, force: true });
    },
  };
}
