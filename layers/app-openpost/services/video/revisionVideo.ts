import type { RevisionVideo } from "../../models/VariantRevision.js";
import { WorkflowError } from "../workflow/contracts.js";

/** Limits of the agent's edit data, so one revision can't carry megabytes of JSON. */
const MAX_SCENES = 500;
const MAX_SUBTITLES = 5000;
const MAX_LABEL = 200;
const MAX_SUBTITLE = 1000;

function seconds(value: unknown, field: string): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
    throw new WorkflowError("VALIDATION", `${field} must be a number of seconds ≥ 0`, { field });
  }
  return Math.round(n * 1000) / 1000;
}

function spans<T extends { start: number; end: number }>(
  value: unknown,
  field: string,
  max: number,
  extra: (item: Record<string, unknown>, at: string) => Omit<T, "start" | "end">,
): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new WorkflowError("VALIDATION", `${field} must be an array`, { field });
  if (value.length > max) throw new WorkflowError("VALIDATION", `${field}: at most ${max} items`, { field });
  return value
    .map((raw, i) => {
      const at = `${field}[${i}]`;
      if (!raw || typeof raw !== "object") throw new WorkflowError("VALIDATION", `${at} must be an object`, { field: at });
      const item = raw as Record<string, unknown>;
      const start = seconds(item.start, `${at}.start`);
      const end = seconds(item.end, `${at}.end`);
      if (end <= start) throw new WorkflowError("VALIDATION", `${at}: end must be after start`, { field: at });
      return { start, end, ...extra(item, at) } as T;
    })
    .sort((a, b) => a.start - b.start);
}

function text(value: unknown, at: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new WorkflowError("VALIDATION", `${at} must be a non-empty string`, { field: at });
  return value.trim().slice(0, max);
}

/**
 * The agent's edit data of a video revision → normalized `{scenes, subtitles}` (times in seconds,
 * sorted). null/undefined → null (a revision without edit data).
 */
export function normalizeRevisionVideo(value: unknown): RevisionVideo | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new WorkflowError("VALIDATION", "video must be an object {scenes, subtitles}", { field: "video" });
  const v = value as Record<string, unknown>;
  const scenes = spans<RevisionVideo["scenes"][number]>(v.scenes, "video.scenes", MAX_SCENES, (item, at) => ({
    label: text(item.label, `${at}.label`, MAX_LABEL),
  }));
  const subtitles = spans<RevisionVideo["subtitles"][number]>(v.subtitles, "video.subtitles", MAX_SUBTITLES, (item, at) => ({
    text: text(item.text, `${at}.text`, MAX_SUBTITLE),
  }));
  if (!scenes.length && !subtitles.length) return null;
  return { scenes, subtitles };
}

/** Stored JSON (string on some dialects) → RevisionVideo | null, never throws. */
export function revisionVideoOf(value: unknown): RevisionVideo | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const r = v as Partial<RevisionVideo>;
  return { scenes: Array.isArray(r.scenes) ? r.scenes : [], subtitles: Array.isArray(r.subtitles) ? r.subtitles : [] };
}
