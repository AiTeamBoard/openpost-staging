import * as React from "react";
import { Image as ImageIcon, MessageSquare, Minus, Music, Plus, Puzzle, Type } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { RevisionVideo } from "@/v2/types";
import type { GWaveform, VideoNoteKind, VideoNoteStatus } from "../api";
import { clamp, formatTime } from "./time";

export interface TimelineNote {
  key: string;
  kind: VideoNoteKind;
  start: number;
  /** Drawn end (audio without an end → start + file length). */
  end: number | null;
  status: VideoNoteStatus | "draft";
  label: string;
  selected: boolean;
  editable: boolean;
  /** Placed on another revision. */
  ghost: boolean;
}

export interface Storyboard {
  url: string;
  intervalSec: number;
  count: number;
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
}

export interface Selection {
  start: number;
  end: number;
}

export interface TimelineProps {
  duration: number;
  time: number;
  onSeek: (t: number) => void;
  storyboard: Storyboard | null;
  waveform: GWaveform | null;
  edit: RevisionVideo | null;
  notes: TimelineNote[];
  selection: Selection | null;
  onSelection: (s: Selection | null) => void;
  /** Buttons for the selected span, shown right above the timeline (the editor's «Замечание», «Текст», …). */
  selectionActions?: React.ReactNode;
  onSelectNote: (key: string) => void;
  /** Note moved / resized on the timeline (commit). */
  onNoteTime: (key: string, start: number, end: number | null) => void;
  /** «Правка на всю сцену». */
  onSceneNote?: (s: Selection, label: string) => void;
}

const LABEL_W = 84;
const KIND_COLORS: Record<VideoNoteKind, string> = {
  comment: "bg-violet-500 border-violet-700",
  text: "bg-sky-500 border-sky-700",
  image: "bg-emerald-500 border-emerald-700",
  audio: "bg-orange-500 border-orange-700",
  chunk: "bg-pink-500 border-pink-700",
};
const KIND_ICONS: Record<VideoNoteKind, typeof MessageSquare> = { comment: MessageSquare, text: Type, image: ImageIcon, audio: Music, chunk: Puzzle };
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

/** Greedy lanes so overlapping notes don't cover each other. */
function lanesOf(notes: TimelineNote[], duration: number): Map<string, number> {
  const ends: number[] = [];
  const out = new Map<string, number>();
  const minW = duration / 150; // a point note still takes some room
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    const end = Math.max(n.end ?? n.start, n.start + minW);
    let lane = ends.findIndex((e) => e <= n.start);
    if (lane < 0) lane = ends.length;
    ends[lane] = end;
    out.set(n.key, lane);
  }
  return out;
}

export function Timeline({
  duration,
  time,
  onSeek,
  storyboard,
  waveform,
  edit,
  notes,
  selection,
  onSelection,
  selectionActions,
  onSelectNote,
  onNoteTime,
  onSceneNote,
}: TimelineProps) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = React.useState(800);
  const [zoom, setZoom] = React.useState(1);
  const [hover, setHover] = React.useState<number | null>(null);
  /** Local preview while a note bar is dragged. */
  const [dragNote, setDragNote] = React.useState<{ key: string; start: number; end: number | null } | null>(null);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(Math.max(200, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const D = Math.max(duration, 0.1);
  const W = viewW * zoom;
  const px = (t: number) => (t / D) * W;
  const tAt = (clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return clamp(((clientX - r.left + el.scrollLeft) / W) * D, 0, D);
  };

  // Keep the playhead in view while playing / seeking.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el || zoom === 1) return;
    const x = px(time);
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 20) el.scrollLeft = Math.max(0, x - el.clientWidth * 0.2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time, zoom]);

  const zoomTo = (z: number) => {
    const el = scrollRef.current;
    const next = clamp(z, 1, 40);
    if (el) {
      const center = (el.scrollLeft + el.clientWidth / 2) / W;
      requestAnimationFrame(() => (el.scrollLeft = center * viewW * next - el.clientWidth / 2));
    }
    setZoom(next);
  };

  // Ctrl/⌘ + wheel zooms.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => clamp(z * (e.deltaY < 0 ? 1.25 : 0.8), 1, 40));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  /** Click = seek; drag = select a range. */
  const onTrackDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const t0 = tAt(e.clientX);
    const x0 = e.clientX;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientX - x0) < 4) return;
      dragging = true;
      const t1 = tAt(ev.clientX);
      onSelection({ start: Math.min(t0, t1), end: Math.max(t0, t1) });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (!dragging) {
        onSelection(null);
        onSeek(t0);
      } else {
        const t1 = tAt(ev.clientX);
        onSeek(Math.min(t0, t1));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onNoteDown = (e: React.PointerEvent, n: TimelineNote, mode: "move" | "start" | "end") => {
    e.stopPropagation();
    onSelectNote(n.key);
    if (!n.editable || e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const s0 = n.start;
    const e0 = n.end;
    const hasEnd = e0 != null && n.kind !== "audio";
    let last: { start: number; end: number | null } | null = null;
    const move = (ev: PointerEvent) => {
      const dt = ((ev.clientX - x0) / W) * D;
      if (mode === "move") {
        const len = hasEnd ? e0! - s0 : 0;
        const start = clamp(s0 + dt, 0, D - len);
        last = { start: r3(start), end: hasEnd ? r3(start + len) : null };
      } else if (mode === "start") {
        last = { start: r3(clamp(s0 + dt, 0, (hasEnd ? e0! : D) - 0.1)), end: hasEnd ? e0 : null };
      } else {
        last = { start: s0, end: r3(clamp((e0 ?? s0) + dt, s0 + 0.1, D)) };
      }
      setDragNote({ key: n.key, ...last });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDragNote(null);
      if (last) {
        onNoteTime(n.key, last.start, last.end);
        onSeek(last.start);
      } else {
        onSeek(n.start);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const step = STEPS.find((s) => px(s) >= 70) ?? 600;
  const ticks: number[] = [];
  for (let t = 0; t <= D + 1e-6; t += step) ticks.push(t);

  const shown = notes.map((n) => (dragNote?.key === n.key ? { ...n, start: dragNote.start, end: n.kind === "audio" ? n.end : dragNote.end } : n));
  const lanes = lanesOf(shown, D);
  const laneCount = Math.max(1, ...[...lanes.values()].map((l) => l + 1));

  const peaks = waveform?.peaks ?? [];
  const peakMax = Math.max(0.01, ...peaks);

  const tracks: Array<{ key: string; label: string; height: number; node: React.ReactNode }> = [];
  if (storyboard) {
    const tileH = 44;
    const scale = tileH / storyboard.tileH;
    const cellW = storyboard.tileW * scale;
    const cells = Math.ceil(W / cellW);
    tracks.push({
      key: "frames",
      label: "Кадры",
      height: tileH,
      node: (
        <div className="absolute inset-0 overflow-hidden">
          {Array.from({ length: cells }, (_, i) => {
            const t = ((i * cellW + cellW / 2) / W) * D;
            const idx = Math.min(storyboard.count - 1, Math.floor(t / storyboard.intervalSec));
            return (
              <div
                key={i}
                className="absolute top-0 h-full border-r border-black/30"
                style={{
                  left: i * cellW,
                  width: cellW,
                  backgroundImage: `url(${storyboard.url})`,
                  backgroundSize: `${storyboard.cols * storyboard.tileW * scale}px ${storyboard.rows * storyboard.tileH * scale}px`,
                  backgroundPosition: `-${(idx % storyboard.cols) * storyboard.tileW * scale}px -${Math.floor(idx / storyboard.cols) * storyboard.tileH * scale}px`,
                }}
              />
            );
          })}
        </div>
      ),
    });
  }
  if (edit?.scenes.length) {
    tracks.push({
      key: "scenes",
      label: "Сцены",
      height: 24,
      node: edit.scenes.map((s, i) => (
        <button
          key={i}
          type="button"
          title={`${s.label} · ${formatTime(s.start)}–${formatTime(s.end)}${onSceneNote ? " · двойной клик — правка на сцену" : ""}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            onSeek(s.start);
            onSelection({ start: s.start, end: s.end });
          }}
          onDoubleClick={() => onSceneNote?.({ start: s.start, end: s.end }, s.label)}
          className={cn(
            "absolute top-0.5 h-5 truncate rounded border px-1 text-left text-[11px]",
            i % 2 ? "border-slate-400 bg-slate-200 dark:bg-slate-700" : "border-slate-500 bg-slate-300 dark:bg-slate-600",
          )}
          style={{ left: px(s.start), width: Math.max(4, px(s.end) - px(s.start) - 1) }}
        >
          {s.label}
        </button>
      )),
    });
  }
  if (edit?.subtitles.length) {
    tracks.push({
      key: "subs",
      label: "Субтитры",
      height: 22,
      node: edit.subtitles.map((s, i) => (
        <div
          key={i}
          title={`${formatTime(s.start)}–${formatTime(s.end)} · ${s.text}`}
          className="pointer-events-none absolute top-0.5 h-[18px] truncate rounded bg-amber-100 px-1 text-[10px] leading-[18px] text-amber-950 dark:bg-amber-900 dark:text-amber-100"
          style={{ left: px(s.start), width: Math.max(3, px(s.end) - px(s.start) - 1) }}
        >
          {s.text}
        </div>
      )),
    });
  }
  if (peaks.length) {
    tracks.push({
      key: "wave",
      label: "Звук",
      height: 36,
      node: (
        <svg className="pointer-events-none absolute inset-0 h-full w-full text-cyan-600 dark:text-cyan-400" viewBox={`0 0 ${peaks.length} 2`} preserveAspectRatio="none" aria-hidden>
          <path
            fill="currentColor"
            d={peaks.map((p, i) => {
              const h = Math.max(0.02, p / peakMax);
              return `M${i} ${1 - h}h0.85v${h * 2}h-0.85z`;
            }).join("")}
          />
        </svg>
      ),
    });
  }
  const laneH = 22;
  tracks.push({
    key: "notes",
    label: "Правки",
    height: laneCount * laneH + 6,
    node: shown.map((n) => {
      const Icon = KIND_ICONS[n.kind];
      const lane = lanes.get(n.key) ?? 0;
      const left = px(n.start);
      const width = n.end != null ? Math.max(14, px(n.end) - left) : 14;
      return (
        <div
          key={n.key}
          role="button"
          tabIndex={-1}
          title={`${n.label} · ${formatTime(n.start)}${n.end != null ? `–${formatTime(n.end)}` : ""}`}
          onPointerDown={(e) => onNoteDown(e, n, "move")}
          className={cn(
            "absolute flex items-center gap-0.5 overflow-hidden rounded border px-0.5 text-[10px] text-white",
            KIND_COLORS[n.kind],
            n.status === "done" && "border-emerald-300 opacity-70",
            n.status === "declined" && "border-dashed border-red-300 opacity-70",
            n.status === "draft" && "border-dashed border-white",
            n.ghost && "opacity-35",
            n.selected && "z-10 ring-2 ring-foreground",
            n.editable ? "cursor-grab" : "cursor-pointer",
          )}
          style={{ left, width, top: 3 + lane * laneH, height: laneH - 4 }}
        >
          <Icon className="h-3 w-3 shrink-0" aria-hidden />
          {n.status === "done" && <span aria-hidden>✓</span>}
          {n.status === "declined" && <span aria-hidden>✗</span>}
          <span className="truncate">{n.label}</span>
          {n.editable && n.end != null && n.kind !== "audio" && (
            <>
              <span aria-hidden onPointerDown={(e) => onNoteDown(e, n, "start")} className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" />
              <span aria-hidden onPointerDown={(e) => onNoteDown(e, n, "end")} className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" />
            </>
          )}
        </div>
      );
    }),
  });

  const hoverTile =
    hover != null && storyboard
      ? (() => {
          const idx = Math.min(storyboard.count - 1, Math.floor(hover / storyboard.intervalSec));
          const scale = 90 / storyboard.tileH;
          return {
            idx,
            style: {
              width: storyboard.tileW * scale,
              height: 90,
              backgroundImage: `url(${storyboard.url})`,
              backgroundSize: `${storyboard.cols * storyboard.tileW * scale}px ${storyboard.rows * storyboard.tileH * scale}px`,
              backgroundPosition: `-${(idx % storyboard.cols) * storyboard.tileW * scale}px -${Math.floor(idx / storyboard.cols) * storyboard.tileH * scale}px`,
            } as React.CSSProperties,
          };
        })()
      : null;

  const RULER_H = 22;
  const totalH = RULER_H + tracks.reduce((s, t) => s + t.height + 1, 0);

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-center gap-2 border-b px-2 py-1 text-xs text-muted-foreground">
        <span>Таймлайн</span>
        <span className="hidden sm:inline">· клик — перейти, протянуть — выделить отрезок, Ctrl+колесо — масштаб</span>
        {selection && (
          <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-900 dark:bg-sky-950 dark:text-sky-200">
            Отрезок {formatTime(selection.start)}–{formatTime(selection.end)}
          </span>
        )}
        {selection && selectionActions && <div className="flex flex-wrap items-center gap-1" data-testid="selection-actions">{selectionActions}</div>}
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => zoomTo(zoom / 1.5)} disabled={zoom <= 1} aria-label="Уменьшить масштаб">
            <Minus className="h-3.5 w-3.5" />
          </Button>
          <span className="w-10 text-center tabular-nums">{zoom.toFixed(zoom < 10 ? 1 : 0)}×</span>
          <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={() => zoomTo(zoom * 1.5)} disabled={zoom >= 40} aria-label="Увеличить масштаб">
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <div className="flex">
        {/* track names */}
        <div className="shrink-0 border-r text-[11px] text-muted-foreground" style={{ width: LABEL_W }}>
          <div style={{ height: RULER_H }} className="border-b" />
          {tracks.map((t) => (
            <div key={t.key} className="flex items-center border-b px-2" style={{ height: t.height + 1 }}>
              {t.label}
            </div>
          ))}
        </div>
        {/* scrollable area */}
        <div
          ref={scrollRef}
          className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden"
          onPointerMove={(e) => setHover(tAt(e.clientX))}
          onPointerLeave={() => setHover(null)}
        >
          <div className="relative" style={{ width: W, height: totalH }} onPointerDown={onTrackDown}>
            {/* ruler */}
            <div className="relative border-b bg-muted/40" style={{ height: RULER_H }}>
              {ticks.map((t) => (
                <div key={t} className="absolute top-0 h-full border-l border-border pl-0.5 text-[10px] tabular-nums text-muted-foreground" style={{ left: px(t) }}>
                  {formatTime(t, { tenths: step < 1 })}
                </div>
              ))}
            </div>
            {tracks.map((t) => (
              <div key={t.key} className="relative border-b" style={{ height: t.height + 1 }}>
                {t.node}
              </div>
            ))}
            {selection && (
              <div
                aria-hidden
                className="pointer-events-none absolute top-0 bg-sky-400/20 ring-1 ring-inset ring-sky-500"
                style={{ left: px(selection.start), width: Math.max(1, px(selection.end) - px(selection.start)), height: totalH }}
              />
            )}
            {hover != null && (
              <div aria-hidden className="pointer-events-none absolute top-0 w-px bg-foreground/30" style={{ left: px(hover), height: totalH }} />
            )}
            <div aria-hidden className="pointer-events-none absolute top-0 z-20 w-0.5 bg-red-500" style={{ left: px(time), height: totalH }}>
              <div className="absolute -left-[5px] -top-0.5 h-0 w-0 border-x-[6px] border-t-[8px] border-x-transparent border-t-red-500" />
            </div>
          </div>
          {hover != null && (
            <div
              className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded border bg-popover p-1 text-center text-[11px] shadow"
              style={hoverStyle(scrollRef.current, px(hover))}
            >
              {hoverTile && <div className="mb-0.5 rounded-sm" style={hoverTile.style} />}
              <span className="tabular-nums">{formatTime(hover)}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function hoverStyle(el: HTMLDivElement | null, x: number): React.CSSProperties {
  if (!el) return { display: "none" };
  const r = el.getBoundingClientRect();
  return { left: r.left + x - el.scrollLeft, top: r.top - 4 };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
