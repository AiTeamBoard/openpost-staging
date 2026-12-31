/* Shared formatting helpers and badges for the stats dashboard tabs and sheets. */
import * as React from "react";
import { cn } from "@/lib/utils";
import { FORMAT_META, isVariantFormat } from "@/v2/formats";

export const VERDICT_META = {
  better: {
    label: "лучше обычного",
    short: "лучше",
    className: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  },
  usual: {
    label: "как обычно",
    short: "обычно",
    className: "bg-muted text-muted-foreground",
  },
  worse: {
    label: "хуже обычного",
    short: "хуже",
    className: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  },
} as const;

export const fmtNum = (value: number | null | undefined): string =>
  value === null || value === undefined ? "—" : Math.round(value).toLocaleString("ru-RU");

export const fmtPct = (value: number | null | undefined, digits = 1): string =>
  value === null || value === undefined
    ? "—"
    : `${value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;

export const fmtRatio = (value: number | null | undefined): string =>
  value === null || value === undefined ? "—" : `×${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}`;

export const fmtDelta = (value: number | null | undefined): string =>
  value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${Math.round(value).toLocaleString("ru-RU")}`;

export const fmtDeltaPct = (value: number | null | undefined): string =>
  value === null || value === undefined
    ? "—"
    : `${value > 0 ? "+" : ""}${value.toLocaleString("ru-RU", { maximumFractionDigits: 0 })}%`;

export function formatLabelRu(format: string): string {
  if (isVariantFormat(format)) return FORMAT_META[format].label;
  return format || "Пост";
}

export function VerdictBadge({
  ratio,
  verdict,
  emptyLabel = "нет цифр",
}: {
  ratio: number | null;
  verdict: "better" | "usual" | "worse" | null;
  emptyLabel?: string;
}) {
  if (!verdict || ratio === null) {
    return <span className="text-xs text-muted-foreground">{emptyLabel}</span>;
  }
  const meta = VERDICT_META[verdict];
  return (
    <span className={cn("inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium tabular-nums", meta.className)}>
      {fmtRatio(ratio)} {meta.label}
    </span>
  );
}

export function DeltaBadge({ value, suffix = "", className }: { value: number | null | undefined; suffix?: string; className?: string }) {
  if (value === null || value === undefined) return null;
  const tone =
    value > 0
      ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-200"
      : value < 0
        ? "bg-red-100 text-red-900 dark:bg-red-950/80 dark:text-red-200"
        : "bg-muted text-muted-foreground";
  const text = suffix === "%" ? fmtDeltaPct(value) : `${fmtDelta(value)}${suffix}`;
  return <span className={cn("inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums", tone, className)}>{text}</span>;
}

export function TopicDot({ name, color, empty = "Без рубрики" }: { name: string | null; color: string | null; empty?: string }) {
  if (!name) return <span className="text-xs text-muted-foreground">{empty}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color ?? "#94a3b8" }} aria-hidden />
      <span className="truncate">{name}</span>
    </span>
  );
}
