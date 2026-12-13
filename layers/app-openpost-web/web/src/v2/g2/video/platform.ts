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

/** Margins in px of a 1080×1920 frame that the platform's own interface covers. */
interface Margins {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** Right column starts this many px from the top (when the buttons only occupy the lower part). */
  rightFrom?: number;
}

/** Overlay zones (% of the frame) from margins of a 1080×1920 frame. */
function zonesFromMargins(m: Margins): SafeZone[] {
  const W = 1080;
  const H = 1920;
  const pw = (n: number) => Math.round((n / W) * 10000) / 100;
  const ph = (n: number) => Math.round((n / H) * 10000) / 100;
  const out: SafeZone[] = [];
  if (m.top > 0) out.push({ x: 0, y: 0, w: 100, h: ph(m.top), label: "шапка" });
  if (m.bottom > 0) out.push({ x: 0, y: 100 - ph(m.bottom), w: 100, h: ph(m.bottom), label: "подпись и автор" });
  if (m.right > 0) {
    const y0 = ph(Math.max(m.top, m.rightFrom ?? 0));
    out.push({ x: 100 - pw(m.right), y: y0, w: pw(m.right), h: 100 - y0 - ph(m.bottom), label: "кнопки" });
  }
  if (m.left > 0) out.push({ x: 0, y: ph(m.top), w: pw(m.left), h: 100 - ph(m.top) - ph(m.bottom), label: "край" });
  return out;
}

/*
 * Margins per platform, px at 1080×1920. Sources and confidence: discovery/product/code/notes/2026-12-13-platform-specs/<network>.md.
 *  - youtube: Google's official safe-zone sheet (made for ads; for organic Shorts the same elements overlay the frame);
 *  - pinterest: Pinterest help (official);
 *  - tiktok, instagram: third-party measurements (Meta/TikTok publish no pixels), cautious;
 *  - vk: measured 2026-12-13 on the owner's iPhone screenshots of a VK Клипы playback (nav tabs to ~270 px, author/caption/sound ~330 px,
 *    like/comment/share column ~190 px wide, starting ~1000 px from the top); the video is shown cover-cropped, a few % of the sides are lost;
 *  - facebook Reels: measured 2026-12-13 on the owner's iPhone screenshot (back/search/menu to ~300 px, author+«Подписаться»+caption+«Посмотреть перевод» ~340 px,
 *    like/comment/share/save column ~170 px wide from ~1100 px; cover-cropped, ~4% lost per side);
 *  - rutube: no published numbers, an estimate from the YouTube sheet.
 */
const MARGINS: Record<string, Margins> = {
  youtube: { top: 288, bottom: 672, left: 48, right: 192 },
  pinterest: { top: 270, bottom: 790, left: 65, right: 195 },
  tiktok: { top: 240, bottom: 660, left: 120, right: 120 },
  instagram: { top: 270, bottom: 480, left: 65, right: 120 },
  facebook: { top: 300, bottom: 340, left: 65, right: 170, rightFrom: 1100 },
  vk: { top: 270, bottom: 330, left: 48, right: 190, rightFrom: 1000 },
  rutube: { top: 288, bottom: 672, left: 48, right: 192 },
};

const verticalZones = (network: string): SafeZone[] => zonesFromMargins(MARGINS[network]);

export const VIDEO_PLATFORMS: Record<string, VideoPlatform> = {
  youtube: { label: "YouTube Shorts", maxSec: 180, vertical: true, zones: verticalZones("youtube") },
  tiktok: { label: "TikTok", maxSec: 600, vertical: true, zones: verticalZones("tiktok") },
  instagram: { label: "Reels", maxSec: 15 * 60, vertical: true, zones: verticalZones("instagram") },
  facebook: { label: "Facebook Reels", maxSec: 90, vertical: true, zones: verticalZones("facebook") },
  vk: { label: "VK Клипы", maxSec: 180, vertical: true, zones: verticalZones("vk") },
  rutube: { label: "Rutube Shorts", maxSec: 180, vertical: true, zones: verticalZones("rutube") },
  pinterest: { label: "Pinterest", maxSec: 300, vertical: true, zones: verticalZones("pinterest") },
  max: { label: "MAX", maxSec: null, vertical: false, zones: [] },
  telegram: { label: "Telegram", maxSec: null, vertical: false, zones: [] },
};

/** Networks where the video screen opens first (the post is the video). */
export const VIDEO_FIRST = new Set(["youtube", "tiktok", "instagram", "facebook", "rutube"]);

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
