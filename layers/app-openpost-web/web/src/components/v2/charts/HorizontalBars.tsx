/* Interactive horizontal bar ranking used for audiences, rubrics, and channels. */
import * as React from "react";
import { cn } from "@/lib/utils";

export interface HorizontalBarItem {
  key: string;
  label: string;
  value: number;
  displayValue: string;
  sublabel?: string;
  color?: string | null;
  active?: boolean;
}

export function HorizontalBars({
  items,
  onSelect,
  emptyText = "Нет данных",
  defaultColor = "#0ea5e9",
}: {
  items: HorizontalBarItem[];
  onSelect?: (key: string) => void;
  emptyText?: string;
  defaultColor?: string;
}) {
  if (!items.length) {
    return <p className="py-4 text-center text-sm text-muted-foreground">{emptyText}</p>;
  }
  const max = Math.max(...items.map((it) => it.value), 1);

  return (
    <div className="space-y-2.5">
      {items.map((item) => {
        const pct = item.value > 0 ? Math.max(2, (item.value / max) * 100) : 0;
        const interactive = Boolean(onSelect);
        const content = (
          <>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="flex min-w-0 items-center gap-1.5 font-medium">
                {item.color !== undefined && (
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: item.color ?? "#94a3b8" }} aria-hidden />
                )}
                <span className="truncate">{item.label}</span>
              </span>
              <span className="shrink-0 tabular-nums font-semibold">{item.displayValue}</span>
            </div>
            <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${pct}%`, backgroundColor: item.color ?? defaultColor }}
              />
            </div>
            {item.sublabel && <div className="mt-0.5 truncate text-xs text-muted-foreground">{item.sublabel}</div>}
          </>
        );
        return interactive ? (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelect!(item.key)}
            className={cn(
              "block w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              item.active && "bg-primary/5 ring-1 ring-primary",
            )}
          >
            {content}
          </button>
        ) : (
          <div key={item.key} className="px-1 py-1">
            {content}
          </div>
        );
      })}
    </div>
  );
}
