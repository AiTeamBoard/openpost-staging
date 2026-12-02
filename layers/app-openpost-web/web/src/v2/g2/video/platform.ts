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
