/**
 * Platform rules for vertical video: where the platform's own UI covers the picture (safe zones) and
 * the basic limits. Rough, for a reviewer's eye — not a spec. Server twin: mcp/tools/video.ts VIDEO_LIMITS.
 */

export interface SafeZone {
  /** % of the frame. */
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

/**
 * The part of the frame a platform shows (Telegram's feed: the centre square of a tall video, a «кружок»: a circle).
 * % of the frame. Server twin: services/formats.ts `fieldBox`; the shape comes from `Account.safeFields`.
 */
export interface FieldBox {
  shape: "square" | "circle";
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The field for the real frame: centred, as large as the frame's shorter side. */
export function fieldBox(shape: FieldBox["shape"], frameW: number, frameH: number): FieldBox {
  const side = Math.min(frameW, frameH);
  const pct = (n: number, of: number) => Math.round((n / of) * 10000) / 100;
  return { shape, x: pct((frameW - side) / 2, frameW), y: pct((frameH - side) / 2, frameH), w: pct(side, frameW), h: pct(side, frameH) };
}

/** The picture outside a square field, as zones (an insert there is not seen in the feed, only when the video is opened). */
export function fieldZones(f: FieldBox): SafeZone[] {
  if (f.shape === "circle") return [];
  const label = "вне ленты";
  const out: SafeZone[] = [];
  if (f.y > 0) out.push({ x: 0, y: 0, w: 100, h: f.y, label }, { x: 0, y: f.y + f.h, w: 100, h: 100 - f.y - f.h, label });
  if (f.x > 0) out.push({ x: 0, y: 0, w: f.x, h: 100, label }, { x: f.x + f.w, y: 0, w: 100 - f.x - f.w, h: 100, label });
  return out;
}

/** One line under the player: what the feed shows. */
export function fieldNote(platform: string, f: FieldBox, frameW: number, frameH: number): string {
  if (f.shape === "circle") return `${platform}: кружок обрезается по кругу, углы не видны`;
  const side = Math.round((f.w / 100) * frameW);
  const tall = frameH > frameW;
  const from = Math.round(((tall ? f.y : f.x) / 100) * (tall ? frameH : frameW));
  return `${platform} в ленте: центральный квадрат ${side}×${Math.round((f.h / 100) * frameH)} (${tall ? "высота" : "ширина"} ${from}–${from + side} px), остальное видно на весь экран`;
}

export interface VideoPlatform {
  label: string;
  maxSec: number | null;
  vertical: boolean;
  zones: SafeZone[];
}

const verticalZones = (bottom: number, right: number, top: number): SafeZone[] => [
  { x: 0, y: 0, w: 100, h: top, label: "шапка" },
  { x: 0, y: 100 - bottom, w: 100, h: bottom, label: "подпись и автор" },
  { x: 100 - right, y: 35, w: right, h: 65 - bottom, label: "кнопки" },
];

export const VIDEO_PLATFORMS: Record<string, VideoPlatform> = {
  youtube: { label: "YouTube Shorts", maxSec: 180, vertical: true, zones: verticalZones(20, 15, 8) },
  tiktok: { label: "TikTok", maxSec: 600, vertical: true, zones: verticalZones(20, 15, 10) },
  instagram: { label: "Reels", maxSec: 180, vertical: true, zones: verticalZones(20, 13, 8) },
  vk: { label: "VK Клипы", maxSec: 180, vertical: true, zones: verticalZones(20, 15, 8) },
  max: { label: "MAX", maxSec: null, vertical: false, zones: [] },
  telegram: { label: "Telegram", maxSec: null, vertical: false, zones: [] },
};

/** Networks where the video screen opens first (the post is the video). */
export const VIDEO_FIRST = new Set(["youtube", "tiktok", "instagram"]);

export interface PlatformCheck {
  ok: boolean;
  text: string;
}

export function platformChecks(network: string, durationSec: number | null, width: number | null, height: number | null): PlatformCheck[] {
  const p = VIDEO_PLATFORMS[network];
  if (!p) return [];
  const out: PlatformCheck[] = [];
  if (p.maxSec && durationSec) {
    out.push({
      ok: durationSec <= p.maxSec,
      text: durationSec <= p.maxSec ? `${p.label} ≤ ${p.maxSec / 60} мин` : `${p.label}: дольше ${p.maxSec / 60} мин`,
    });
  }
  if (p.vertical && width && height) {
    const ok = Math.abs(width / height - 9 / 16) < 0.02;
    out.push({ ok, text: ok ? "9:16" : `не 9:16 (${width}×${height})` });
  }
  return out;
}

/** Inserts overlapping a safe zone (box in % of the frame). */
export function hitsZone(box: { x: number; y: number; w: number; h: number }, zones: SafeZone[]): SafeZone | null {
  return (
    zones.find((z) => box.x < z.x + z.w && box.x + box.w > z.x && box.y < z.y + z.h && box.y + box.h > z.y) ?? null
  );
}
