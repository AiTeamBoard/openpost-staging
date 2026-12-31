/* Lightweight SSR-safe inline SVG sparkline for compact table cells. */
import * as React from "react";
import { cn } from "@/lib/utils";

export interface SparklinePoint {
  day: number;
  reach: number;
}

export function Sparkline({
  points,
  className,
  stroke = "currentColor",
  width = 68,
  height = 22,
}: {
  points: SparklinePoint[];
  className?: string;
  stroke?: string;
  width?: number;
  height?: number;
}) {
  if (!points.length) {
    return <span className={cn("inline-block text-xs text-muted-foreground", className)}>—</span>;
  }
  const pad = 3;
  const xs = points.map((p) => p.day);
  const ys = points.map((p) => p.reach);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);

  const sx = (x: number) => (points.length === 1 ? width / 2 : pad + ((x - minX) / spanX) * (width - pad * 2));
  const sy = (y: number) => (maxY === minY ? height / 2 : height - pad - ((y - minY) / spanY) * (height - pad * 2));

  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.day).toFixed(1)},${sy(p.reach).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("inline-block overflow-visible text-sky-600 dark:text-sky-400", className)}
      aria-hidden
    >
      {points.length > 1 && <path d={d} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />}
      <circle cx={sx(last.day)} cy={sy(last.reach)} r={2.2} fill={stroke} />
    </svg>
  );
}
