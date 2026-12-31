/* SSR-safe multi-series SVG line chart with optional dashed reference line and hover tooltip. */
import * as React from "react";
import { cn } from "@/lib/utils";
import type { LineSeries } from "@/v2/statsAnalytics";

const W = 680;
const H = 220;
const PAD = { top: 18, right: 20, bottom: 30, left: 52 };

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

export function LineChart({
  series,
  referenceLine,
  emptyText = "Данных пока недостаточно",
  heightClass = "h-56",
  valueSuffix = "",
}: {
  series: LineSeries[];
  referenceLine?: { value: number; label: string; color?: string } | null;
  emptyText?: string;
  heightClass?: string;
  valueSuffix?: string;
}) {
  const [hoverIdx, setHoverIdx] = React.useState<number | null>(null);

  const xKeys = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const s of series) {
      for (const p of s.points) map.set(p.x, p.label);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [series]);

  if (!series.length || !xKeys.length) {
    return (
      <div className={cn("flex items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground", heightClass)}>
        {emptyText}
      </div>
    );
  }

  const allY = series.flatMap((s) => s.points.map((p) => p.y));
  if (referenceLine) allY.push(referenceLine.value);
  const rawMin = Math.min(...allY);
  const rawMax = Math.max(...allY);
  const minY = rawMin > 10 && rawMin / Math.max(rawMax, 1) > 0.6 ? Math.max(0, Math.floor(rawMin * 0.9)) : 0;
  const maxY = Math.max(minY + 1, niceMax(rawMax));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const xPosByKey = new Map<string, number>();
  xKeys.forEach(([key], i) => {
    xPosByKey.set(key, xKeys.length === 1 ? PAD.left + plotW / 2 : PAD.left + (i / (xKeys.length - 1)) * plotW);
  });
  const yPos = (y: number) => PAD.top + plotH - ((y - minY) / (maxY - minY)) * plotH;

  const yTicks = [0, 0.5, 1].map((t) => minY + t * (maxY - minY));
  const xStep = Math.max(1, Math.ceil(xKeys.length / 7));

  const activeKey = hoverIdx !== null ? xKeys[hoverIdx]?.[0] : null;
  const activeLabel = hoverIdx !== null ? xKeys[hoverIdx]?.[1] : null;
  const activeX = activeKey ? xPosByKey.get(activeKey) ?? null : null;

  return (
    <div className="space-y-2">
      <div className={cn("relative w-full", heightClass)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full" role="img">
          {yTicks.map((t, i) => {
            const y = yPos(t);
            return (
              <g key={i}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className="stroke-border" strokeDasharray={i === 0 ? undefined : "3 3"} />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="fill-muted-foreground text-[11px]">
                  {fmt(t)}
                </text>
              </g>
            );
          })}

          {xKeys.map(([key, label], i) => {
            if (i !== 0 && i !== xKeys.length - 1 && i % xStep !== 0) return null;
            return (
              <text key={key} x={xPosByKey.get(key)} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[11px]">
                {label}
              </text>
            );
          })}

          {referenceLine && (
            <g>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={yPos(referenceLine.value)}
                y2={yPos(referenceLine.value)}
                stroke={referenceLine.color ?? "#64748b"}
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
              <text
                x={W - PAD.right}
                y={Math.max(12, yPos(referenceLine.value) - 5)}
                textAnchor="end"
                className="fill-muted-foreground text-[11px]"
              >
                {referenceLine.label}
              </text>
            </g>
          )}

          {series.map((s) => {
            const d = s.points
              .map((p, i) => `${i === 0 ? "M" : "L"}${(xPosByKey.get(p.x) ?? 0).toFixed(1)},${yPos(p.y).toFixed(1)}`)
              .join(" ");
            return (
              <g key={s.key}>
                {s.points.length > 1 && (
                  <path d={d} fill="none" stroke={s.color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
                )}
                {s.points.map((p) => {
                  const isActive = p.x === activeKey;
                  return (
                    <circle
                      key={p.x}
                      cx={xPosByKey.get(p.x)}
                      cy={yPos(p.y)}
                      r={isActive ? 4.5 : s.points.length <= 12 ? 3 : 2}
                      fill={s.color}
                      className="stroke-background"
                      strokeWidth={isActive ? 2 : 1}
                    />
                  );
                })}
              </g>
            );
          })}

          {activeX !== null && (
            <line x1={activeX} x2={activeX} y1={PAD.top} y2={H - PAD.bottom} className="stroke-muted-foreground/50" strokeDasharray="2 2" />
          )}

          {/* Invisible hover columns for keyboard/pointer inspection */}
          {xKeys.map(([key], i) => {
            const cx = xPosByKey.get(key) ?? 0;
            const colW = xKeys.length === 1 ? plotW : plotW / (xKeys.length - 1);
            return (
              <rect
                key={key}
                x={Math.max(PAD.left, cx - colW / 2)}
                y={PAD.top}
                width={colW}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
              />
            );
          })}
        </svg>

        {activeKey && activeLabel && (
          <div className="pointer-events-none absolute right-2 top-1 z-10 min-w-36 rounded-md border bg-popover/95 p-2 text-xs shadow-md backdrop-blur">
            <div className="mb-1 font-medium text-foreground">{activeLabel}</div>
            {series.map((s) => {
              const p = s.points.find((pt) => pt.x === activeKey);
              if (!p) return null;
              return (
                <div key={s.key} className="flex items-center justify-between gap-3 tabular-nums">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
                    <span className="max-w-36 truncate">{s.label}</span>
                  </span>
                  <span className="font-medium text-foreground">
                    {fmt(p.y)}
                    {valueSuffix}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {series.length > 1 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
              <span className="max-w-44 truncate">{s.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
