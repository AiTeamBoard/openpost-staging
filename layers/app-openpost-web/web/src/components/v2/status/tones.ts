import type { Tone } from "@/v2/statuses";

/** Badge classes per tone (light theme; text contrast ≥ 4.5:1 on the tinted background). */
export const TONE_BADGE_CLASSES: Record<Tone, string> = {
  neutral: "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700",
  info: "bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 border-sky-200 dark:border-sky-800",
  progress: "bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 border-indigo-200 dark:border-indigo-800",
  warning: "bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-800",
  revise: "bg-orange-50 dark:bg-orange-950/40 text-orange-800 dark:text-orange-200 border-orange-200 dark:border-orange-800",
  success: "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800",
  published: "bg-green-100 dark:bg-green-900/50 text-green-900 dark:text-green-200 border-green-300 dark:border-green-800",
  danger: "bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800",
  muted: "bg-muted text-muted-foreground border-border",
  scheduled: "bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800",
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
  muted: "bg-slate-300 dark:bg-slate-600",
  scheduled: "bg-blue-500",
};

export const TONE_TEXT_CLASSES: Record<Tone, string> = {
  neutral: "text-slate-600 dark:text-slate-400",
  info: "text-sky-700 dark:text-sky-300",
  progress: "text-indigo-700 dark:text-indigo-300",
  warning: "text-amber-700 dark:text-amber-300",
  revise: "text-orange-700 dark:text-orange-300",
  success: "text-emerald-700 dark:text-emerald-300",
  published: "text-green-700 dark:text-green-300",
  danger: "text-red-700 dark:text-red-300",
  muted: "text-muted-foreground",
  scheduled: "text-blue-700 dark:text-blue-300",
};
