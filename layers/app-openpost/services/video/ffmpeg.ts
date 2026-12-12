import { spawn } from "node:child_process";

/**
 * Thin wrappers over the ffmpeg / ffprobe binaries (FFMPEG_PATH / FFPROBE_PATH, default from PATH).
 * Only read local files and write the derived ones we ask for; arguments are passed as an array
 * (no shell), so file names can't inject anything.
 */

const FFMPEG = () => process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = () => process.env.FFPROBE_PATH || "ffprobe";

export class FfmpegError extends Error {
  constructor(message: string, public stderr = "") {
    super(message);
    this.name = "FfmpegError";
  }
}

function run(bin: string, args: string[], opts: { timeoutMs?: number; maxStdoutBytes?: number } = {}): Promise<Buffer> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const maxStdout = opts.maxStdoutBytes ?? 64 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let outBytes = 0;
    let err = "";
    let settled = false;
    const finish = (e: Error | null, value?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e) reject(e);
      else resolve(value!);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new FfmpegError(`${bin} timed out after ${Math.round(timeoutMs / 1000)} s`, err));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > maxStdout) {
        child.kill("SIGKILL");
        finish(new FfmpegError(`${bin} output is too large`, err));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 8000) err += chunk.toString("utf8");
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      finish(new FfmpegError(e.code === "ENOENT" ? `${bin} is not installed (set FFMPEG_PATH / FFPROBE_PATH)` : e.message, err));
    });
    child.on("close", (code) => {
      if (code === 0) finish(null, Buffer.concat(out));
      else finish(new FfmpegError(`${bin} exited with code ${code}: ${err.trim().split("\n").slice(-3).join(" ")}`, err));
    });
  });
}

// ---- probe ---------------------------------------------------------------------------------

export interface ProbeResult {
  durationSec: number;
  /** Displayed size (rotation applied); null for audio-only files. */
  width: number | null;
  height: number | null;
  fps: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  /** Container bitrate, bits/s. */
  bitRate: number | null;
}

function ratio(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const [a, b] = value.split("/").map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0 || a === 0) return null;
  return Math.round((a / b) * 100) / 100;
}

function rotationOf(stream: Record<string, any>): number {
  const tag = Number(stream?.tags?.rotate);
  if (Number.isFinite(tag) && tag !== 0) return tag;
  const side = Array.isArray(stream?.side_data_list) ? stream.side_data_list.find((d: any) => d?.rotation != null) : null;
  const r = Number(side?.rotation);
  return Number.isFinite(r) ? r : 0;
}

export async function probe(file: string): Promise<ProbeResult> {
  const raw = await run(FFPROBE(), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { timeoutMs: 30_000 });
  let json: { format?: Record<string, any>; streams?: Array<Record<string, any>> };
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new FfmpegError("ffprobe returned invalid JSON");
  }
  const streams = json.streams ?? [];
  // Cover art in audio files is a «video» stream with attached_pic: not a real video.
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === "audio");
  const durations = [json.format?.duration, video?.duration, audio?.duration].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const durationSec = durations.length ? Math.round(Math.max(...durations) * 1000) / 1000 : 0;
  let width = video ? Number(video.width) || null : null;
  let height = video ? Number(video.height) || null : null;
  if (video && Math.abs(rotationOf(video)) % 180 === 90) [width, height] = [height, width];
  const bitRate = Number(json.format?.bit_rate);
  return {
    durationSec,
    width,
    height,
    fps: video ? ratio(video.avg_frame_rate) ?? ratio(video.r_frame_rate) : null,
    hasVideo: !!video,
    hasAudio: !!audio,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    bitRate: Number.isFinite(bitRate) && bitRate > 0 ? bitRate : null,
  };
}

// ---- storyboard (filmstrip sprite) -----------------------------------------------------------

export interface StoryboardInfo {
  /** Seconds between tiles; tile i shows the frame at i * intervalSec. */
  intervalSec: number;
  count: number;
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
}

export const STORYBOARD_TILE_W = 160;
const STORYBOARD_MAX_TILES = 100;
const STORYBOARD_COLS = 10;

export function storyboardLayout(durationSec: number, width: number | null, height: number | null): StoryboardInfo {
  const intervalSec = Math.max(1, Math.round((durationSec / STORYBOARD_MAX_TILES) * 100) / 100);
  const count = Math.max(1, Math.min(STORYBOARD_MAX_TILES, Math.ceil(durationSec / intervalSec)));
  const cols = Math.min(STORYBOARD_COLS, count);
  const rows = Math.ceil(count / cols);
  const aspect = width && height ? height / width : 16 / 9;
  const tileH = Math.max(2, Math.round((STORYBOARD_TILE_W * aspect) / 2) * 2);
  return { intervalSec, count, cols, rows, tileW: STORYBOARD_TILE_W, tileH };
}

/** One JPEG with `count` tiles in a cols×rows grid. */
export async function storyboard(file: string, out: string, layout: StoryboardInfo): Promise<void> {
  const vf = [
    `fps=fps=1/${layout.intervalSec}:round=down`,
    `scale=${layout.tileW}:${layout.tileH}:force_original_aspect_ratio=decrease`,
    `pad=${layout.tileW}:${layout.tileH}:(ow-iw)/2:(oh-ih)/2`,
    `tile=${layout.cols}x${layout.rows}`,
  ].join(",");
  await run(FFMPEG(), ["-v", "error", "-y", "-i", file, "-vf", vf, "-frames:v", "1", "-q:v", "5", out], { timeoutMs: 10 * 60_000 });
}

// ---- waveform ------------------------------------------------------------------------------

export interface Waveform {
  bucketSec: number;
  /** Peak amplitude per bucket, 0..1. */
  peaks: number[];
}

const WAVE_RATE = 8000;
const WAVE_MAX_SEC = 30 * 60;
const WAVE_MAX_BUCKETS = 1500;

export async function waveform(file: string, durationSec: number): Promise<Waveform> {
  const seconds = Math.min(durationSec || WAVE_MAX_SEC, WAVE_MAX_SEC);
  const pcm = await run(
    FFMPEG(),
    ["-v", "error", "-i", file, "-t", String(seconds), "-vn", "-ac", "1", "-ar", String(WAVE_RATE), "-f", "s16le", "pipe:1"],
    { timeoutMs: 10 * 60_000, maxStdoutBytes: WAVE_RATE * 2 * WAVE_MAX_SEC + 1024 },
  );
  const samples = Math.floor(pcm.length / 2);
  const bucketSec = Math.max(0.05, Math.round((seconds / WAVE_MAX_BUCKETS) * 1000) / 1000);
  const perBucket = Math.max(1, Math.round(bucketSec * WAVE_RATE));
  const peaks: number[] = [];
  for (let start = 0; start < samples; start += perBucket) {
    let max = 0;
    const end = Math.min(samples, start + perBucket);
    for (let i = start; i < end; i++) {
      const v = Math.abs(pcm.readInt16LE(i * 2));
      if (v > max) max = v;
    }
    peaks.push(Math.round((max / 32768) * 1000) / 1000);
  }
  return { bucketSec, peaks };
}

// ---- single frame ----------------------------------------------------------------------------

/**
 * `crop` = what a platform shows of the frame (see the safe field in services/formats.ts): `square` is the
 * centre square, `circle` the same with the corners blacked out (a Telegram «кружок»).
 */
export type FrameCrop = "square" | "circle";

export function frameFilter(width: number, crop?: FrameCrop): string {
  if (!crop) return `scale=${width}:-2`;
  const square = `crop='min(iw,ih)':'min(iw,ih)',scale=${width}:${width}`;
  if (crop === "square") return square;
  const inside = "lte(hypot(X-W/2,Y-H/2),min(W,H)/2)";
  return `${square},format=yuv420p,geq=lum='if(${inside},lum(X,Y),16)':cb='if(${inside},cb(X,Y),128)':cr='if(${inside},cr(X,Y),128)'`;
}

export async function frame(file: string, atSec: number, out: string, width: number, crop?: FrameCrop): Promise<void> {
  // -ss before -i seeks fast (to the nearest keyframe, then decodes up to the exact time).
  await run(
    FFMPEG(),
    ["-v", "error", "-y", "-ss", atSec.toFixed(3), "-i", file, "-frames:v", "1", "-vf", frameFilter(width, crop), "-q:v", "3", out],
    { timeoutMs: 60_000 },
  );
}

// ---- light copy for playback ---------------------------------------------------------------

export interface ProxyInfo {
  width: number;
  height: number;
  size: number;
}

/** Short side of the playback copy (VIDEO_PREVIEW_SHORT_SIDE, default 540: 540×960 for 9:16). */
export function proxyShortSide(): number {
  const n = Number(process.env.VIDEO_PREVIEW_SHORT_SIDE);
  return Number.isFinite(n) && n >= 144 ? Math.round(n) : 540;
}

/** Is the original already light enough to play as is? */
export function needsProxy(info: Pick<ProbeResult, "width" | "height" | "bitRate" | "videoCodec">, shortSide = proxyShortSide()): boolean {
  if (!info.width || !info.height) return false;
  const short = Math.min(info.width, info.height);
  return short > shortSide || (info.bitRate ?? 0) > 2_500_000 || (info.videoCodec !== null && info.videoCodec !== "h264");
}

/** Size of the copy: the short side shrinks to `shortSide` (never upscales), both sides even. */
export function proxySize(width: number, height: number, shortSide = proxyShortSide()): { width: number; height: number } {
  const scale = Math.min(1, shortSide / Math.min(width, height));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/**
 * H.264 + AAC MP4 with faststart (plays while loading), same timeline as the original, so review
 * timecodes mean the same in both.
 */
export async function proxy(file: string, out: string, info: Pick<ProbeResult, "width" | "height" | "hasAudio">): Promise<{ width: number; height: number }> {
  const size = proxySize(info.width!, info.height!);
  const args = [
    "-v", "error", "-y", "-i", file,
    "-map", "0:v:0", ...(info.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", `scale=${size.width}:${size.height}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
    ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "96k", "-ac", "2"] : ["-an"]),
    "-movflags", "+faststart", out,
  ];
  await run(FFMPEG(), args, { timeoutMs: 30 * 60_000 });
  return size;
}

// ---- platform-ready copies for OpenPost's sender (Telegram video notes and stories) -------------

/** Telegram «кружок»: centre square crop, ≤ 640 px, ≤ 60 s, H.264 + AAC. Returns the side. */
export async function videoNoteCopy(file: string, out: string, info: Pick<ProbeResult, "width" | "height" | "hasAudio">): Promise<number> {
  const side = Math.min(640, Math.floor(Math.min(info.width ?? 640, info.height ?? 640) / 2) * 2);
  const args = [
    "-v", "error", "-y", "-i", file, "-t", "60",
    "-map", "0:v:0", ...(info.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", `crop='min(iw,ih)':'min(iw,ih)',scale=${side}:${side}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p",
    ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "96k", "-ac", "2"] : ["-an"]),
    "-movflags", "+faststart", out,
  ];
  await run(FFMPEG(), args, { timeoutMs: 10 * 60_000 });
  return side;
}

/**
 * Telegram story video (Bot API InputStoryContentVideo): 720×1280, H.265 in MP4, a key frame every
 * second, ≤ 60 s, ≤ 30 MB. The picture is scaled to cover 9:16 and centre-cropped.
 */
export async function storyVideoCopy(file: string, out: string, info: Pick<ProbeResult, "hasAudio">): Promise<void> {
  const args = [
    "-v", "error", "-y", "-i", file, "-t", "60",
    "-map", "0:v:0", ...(info.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=30",
    "-c:v", "libx265", "-preset", "fast", "-b:v", "2500k", "-maxrate", "3000k", "-bufsize", "6000k",
    "-x265-params", "keyint=30:min-keyint=30:scenecut=0:log-level=error", "-tag:v", "hvc1", "-pix_fmt", "yuv420p",
    ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"] : ["-an"]),
    "-movflags", "+faststart", out,
  ];
  await run(FFMPEG(), args, { timeoutMs: 15 * 60_000 });
}

/** Telegram story photo (InputStoryContentPhoto): 1080×1920 JPEG, cover + centre crop, ≤ 10 MB. */
export async function storyPhotoCopy(file: string, out: string): Promise<void> {
  const args = [
    "-v", "error", "-y", "-i", file, "-frames:v", "1",
    "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920", "-q:v", "3", out,
  ];
  await run(FFMPEG(), args, { timeoutMs: 120_000 });
}
