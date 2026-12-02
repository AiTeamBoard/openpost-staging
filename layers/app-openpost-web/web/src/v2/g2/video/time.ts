/** Timecodes of the video review: seconds ↔ «0:07.4». */

export function formatTime(sec: number | null | undefined, opts: { tenths?: boolean } = {}): string {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const tenths = Math.floor((rest - whole) * 10 + 1e-6);
  const base = `${m}:${String(whole).padStart(2, "0")}`;
  return opts.tenths === false ? base : `${base}.${tenths}`;
}

export function formatRange(start: number, end: number | null): string {
  return end == null ? formatTime(start) : `${formatTime(start)}–${formatTime(end)}`;
}

/** «1:02.5», «62.5», «0:07» → seconds; null when it can't be read. */
export function parseTime(value: string): number | null {
  const v = value.trim().replace(",", ".");
  if (!v) return null;
  const parts = v.split(":");
  if (parts.length > 3) return null;
  let total = 0;
  for (const part of parts) {
    if (!/^\d+(\.\d+)?$/.test(part)) return null;
    total = total * 60 + Number(part);
  }
  return Math.round(total * 1000) / 1000;
}

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
