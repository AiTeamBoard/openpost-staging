/* SSR-safe SVG combined chart: bars for reach totals + line/dots for published post counts. */
import * as React from "react";
import { cn } from "@/lib/utils";
import type { TimelineBucket } from "@/v2/statsAnalytics";

const W = 680;
const H = 220;
const PAD = { top: 20, right: 32, bottom: 30, left: 52 };

function niceMax(value: number): number {
  if (value <= 0) return 10;
  const pow = 10 ** Math.floor(Math.log10(value));
  const n = value / pow;
  if (n <= 1) return pow;
  if (n <= 2) return 2 * pow;
  if (n <= 5) return 5 * pow;
  return 10 * pow;
}

const fmt = (n: number) => Math.round(n).toLocaleString("ru-RU");

export function BarLineChart({
  buckets,
  emptyText = "Нет публикаций в выбранном периоде",
  heightClass = "h-56",
}: {
  buckets: TimelineBucket[];
  emptyText?: string;
  heightClass?: string;
}) {
  const [hoverIdx, setHoverIdx] = React.useState<number | null>(null);

  if (!buckets.length) {
    return (
      <div className={cn("flex items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground", heightClass)}>
        {emptyText}
      </div>
    );
  }

  const maxReach = niceMax(Math.max(...buckets.map((b) => b.reach), 1));
  const maxPosts = Math.max(...buckets.map((b) => b.posts), 1);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const step = plotW / buckets.length;
  const barW = Math.min(34, Math.max(8, step * 0.56));

  const cx = (i: number) => PAD.left + step * i + step / 2;
  const yReach = (v: number) => PAD.top + plotH - (v / maxReach) * plotH;
  const yPosts = (v: number) => PAD.top + plotH - (v / maxPosts) * (plotH * 0.85);
  const lineD = buckets.map((b, i) => `${i === 0 ? "M" : "L"}${cx(i).toFixed(1)},${yPosts(b.posts).toFixed(1)}`).join(" ");
  const xStep = Math.max(1, Math.ceil(buckets.length / 8));
  const active = hoverIdx !== null ? buckets[hoverIdx] : null;

  return (
    <div className="space-y-1.5">
      <div className={cn("relative w-full", heightClass)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full" role="img">
          {[0, 0.5, 1].map((t, i) => {
            const val = t * maxReach;
            const y = yReach(val);
            return (
              <g key={i}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className="stroke-border" strokeDasharray={i === 0 ? undefined : "3 3"} />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="fill-muted-foreground text-[11px]">
                  {fmt(val)}
                </text>
              </g>
            );
          })}

          {buckets.map((b, i) => {
            const x = cx(i) - barW / 2;
            const y = yReach(b.reach);
            const h = Math.max(b.reach > 0 ? 3 : 0, PAD.top + plotH - y);
            const isHover = hoverIdx === i;
            return (
              <g key={b.dateKey} onMouseEnter={() => setHoverIdx(i)} onMouseLeave={() => setHoverIdx(null)}>
                <rect x={PAD.left + step * i} y={PAD.top} width={step} height={plotH} fill="transparent" />
                <rect
                  x={x}
                  y={PAD.top + plotH - h}
                  width={barW}
                  height={h}
                  rx={3}
                  className={cn(isHover ? "fill-sky-600 dark:fill-sky-400" : "fill-sky-500/75 dark:fill-sky-500/65")}
                />
                {(i === 0 || i === buckets.length - 1 || i % xStep === 0) && (
                  <text x={cx(i)} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[11px]">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}

          {buckets.length > 1 && <path d={lineD} fill="none" className="stroke-amber-500" strokeWidth={2} strokeLinejoin="round" />}
          {buckets.map((b, i) => (
            <circle
              key={`p-${b.dateKey}`}
              cx={cx(i)}
              cy={yPosts(b.posts)}
              r={hoverIdx === i ? 4.5 : 3}
              className="fill-amber-500 stroke-background"
              strokeWidth={1.5}
              pointerEvents="none"
            />
          ))}
          <text x={W - PAD.right + 6} y={yPosts(maxPosts) + 4} className="fill-amber-600 dark:fill-amber-400 text-[10px]">
            {maxPosts} п.
          </text>
        </svg>

        {active && (
          <div className="pointer-events-none absolute right-2 top-1 z-10 w-64 rounded-md border bg-popover/95 p-2.5 text-xs shadow-md backdrop-blur">
            <div className="mb-1 flex items-center justify-between font-medium">
              <span>{active.label}</span>
              <span className="tabular-nums text-sky-600 dark:text-sky-400">{fmt(active.reach)} просм.</span>
            </div>
            <div className="mb-1 text-[11px] text-muted-foreground">Опубликовано постов: {active.posts}</div>
            <ul className="max-h-28 space-y-0.5 overflow-hidden text-[11px]">
              {active.items.slice(0, 4).map((it, idx) => (
                <li key={idx} className="flex justify-between gap-2">
                  <span className="truncate text-muted-foreground">
                    {it.title}
                    {it.accountName ? ` · ${it.accountName}` : ""}
                  </span>
                  <span className="shrink-0 tabular-nums font-medium">{it.reach === null ? "—" : fmt(it.reach)}</span>
                </li>
              ))}
              {active.items.length > 4 && <li className="text-muted-foreground">…и ещё {active.items.length - 4}</li>}
            </ul>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-sky-500/80" /> Суммарный охват (просмотры)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-amber-500" /> Кол-во вышедших постов
        </span>
      </div>
    </div>
  );
}
