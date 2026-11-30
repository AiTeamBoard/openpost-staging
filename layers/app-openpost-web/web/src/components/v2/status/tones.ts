import type { Tone } from "@/v2/statuses";

/** Badge classes per tone (light theme; text contrast ≥ 4.5:1 on the tinted background). */
export const TONE_BADGE_CLASSES: Record<Tone, string> = {
  neutral: "bg-slate-100 text-slate-700 border-slate-200",
  info: "bg-sky-50 text-sky-800 border-sky-200",
  progress: "bg-indigo-50 text-indigo-800 border-indigo-200",
  warning: "bg-amber-50 text-amber-900 border-amber-200",
  revise: "bg-orange-50 text-orange-800 border-orange-200",
  success: "bg-emerald-50 text-emerald-800 border-emerald-200",
  published: "bg-green-100 text-green-900 border-green-300",
  danger: "bg-red-50 text-red-800 border-red-200",
  muted: "bg-muted text-muted-foreground border-border",
  scheduled: "bg-blue-50 text-blue-800 border-blue-200",
};

/** Solid dot / icon colour per tone. */
export const TONE_DOT_CLASSES: Record<Tone, string> = {
  neutral: "bg-slate-400",
  info: "bg-sky-500",
  progress: "bg-indigo-500",
  warning: "bg-amber-500",
  revise: "bg-orange-500",
  success: "bg-emerald-500",
  published: "bg-green-600",
  danger: "bg-red-500",
  muted: "bg-slate-300",
  scheduled: "bg-blue-500",
};

export const TONE_TEXT_CLASSES: Record<Tone, string> = {
  neutral: "text-slate-600",
  info: "text-sky-700",
  progress: "text-indigo-700",
  warning: "text-amber-700",
  revise: "text-orange-700",
  success: "text-emerald-700",
  published: "text-green-700",
  danger: "text-red-700",
  muted: "text-muted-foreground",
  scheduled: "text-blue-700",
};
