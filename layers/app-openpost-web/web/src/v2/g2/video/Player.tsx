import * as React from "react";
import { cn } from "@/lib/utils";
import type { VideoNoteKind, VideoNoteProps } from "../api";
import { fieldZones, hitsZone, type FieldBox, type SafeZone } from "./platform";
import { clamp } from "./time";

/** A text / image insert or a pinned comment drawn over the video at its time. */
export interface Overlay {
  /** Note id, or "draft". */
  key: string;
  kind: VideoNoteKind;
  text: string | null;
  imageUrl: string | null;
  props: VideoNoteProps;
  selected: boolean;
  /** Can be dragged / resized (open note or draft on the viewed revision). */
  editable: boolean;
  /** Faded: placed on another revision or already answered. */
  ghost: boolean;
}

export interface PlayerProps {
  src: string;
  poster?: string | null;
  /** Intrinsic size (for the overlay box); falls back to the element's own once loaded. */
  width: number | null;
  height: number | null;
  videoRef: React.RefObject<HTMLVideoElement>;
  overlays: Overlay[];
  zones: SafeZone[];
  showZones: boolean;
  /** What the platform's feed shows of the frame (Telegram: the centre square / a circle); null = it shows all. */
  field?: FieldBox | null;
  /** Dim what lies outside the field. */
  showField?: boolean;
  /** Show only the field, as the feed does (the rest is seen when the video is opened). */
  feed?: boolean;
  onSelect: (key: string) => void;
  /** While dragging (local preview). */
  onMove: (key: string, props: VideoNoteProps) => void;
  /** Drag finished. */
  onCommit: (key: string, props: VideoNoteProps) => void;
  /** Click on the empty picture (e.g. place a comment pin while drafting). */
  onPictureClick?: (x: number, y: number) => void;
  /** Draw an area for a comment on the frame. */
  onPictureArea?: (props: VideoNoteProps) => void;
  /** Share of the window height the picture may take. */
  maxHeightRatio?: number;
  /** Take the whole height of the parent instead (full screen). */
  fill?: boolean;
  className?: string;
  children?: React.ReactNode;
}

/**
 * The video with an overlay layer of exactly the picture's size, so insert positions (in % of the
 * frame) mean the same thing here, for the agent and in the final render.
 */
export function Player({
  src,
  poster,
  width,
  height,
  videoRef,
  overlays,
  zones,
  showZones,
  field = null,
  showField = false,
  feed = false,
  onSelect,
  onMove,
  onCommit,
  onPictureClick,
  onPictureArea,
  maxHeightRatio = 0.6,
  fill = false,
  className,
  children,
}: PlayerProps) {
  const outerRef = React.useRef<HTMLDivElement>(null);
  const [outerW, setOuterW] = React.useState(0);
  const [natural, setNatural] = React.useState<{ w: number; h: number } | null>(null);
  const [maxH, setMaxH] = React.useState(600);
  const [drawing, setDrawing] = React.useState<{ start: { x: number; y: number }; end: { x: number; y: number } } | null>(null);
  const drawingRef = React.useRef<typeof drawing>(null);
  const point = (e: React.PointerEvent<HTMLVideoElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width * 100, 0, 100), y: clamp((e.clientY - r.top) / r.height * 100, 0, 100) };
  };

  React.useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const measure = () => {
      setOuterW(el.clientWidth);
      setMaxH(Math.max(200, fill ? el.clientHeight : window.innerHeight * maxHeightRatio));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [maxHeightRatio, fill]);

  const w0 = width ?? natural?.w ?? 1080;
  const h0 = height ?? natural?.h ?? 1920;
  // Feed view: the window is the field only, the whole frame (the «stage») sits behind it, shifted.
  const feedOn = feed && !!field;
  const seenW = feedOn ? (field.w / 100) * w0 : w0;
  const seenH = feedOn ? (field.h / 100) * h0 : h0;
  const seenAspect = seenW / seenH;
  const winH = Math.max(120, Math.min(maxH, outerW ? outerW / seenAspect : maxH));
  const winW = winH * seenAspect;
  const scale = winW / seenW;
  const boxW = w0 * scale;
  const boxH = h0 * scale;
  const offX = feedOn ? (field.x / 100) * boxW : 0;
  const offY = feedOn ? (field.y / 100) * boxH : 0;
  // An insert outside a square field is not seen in the feed: flag it like a platform zone.
  const hitZones = [...(showZones ? zones : []), ...(showField && field && !feedOn ? fieldZones(field) : [])];

  return (
    <div ref={outerRef} className={cn("flex w-full justify-center", fill && "min-h-0 flex-1 items-center overflow-hidden", className)}>
      <div
        className={cn("relative overflow-hidden bg-black", feedOn && field.shape === "circle" ? "rounded-full" : "rounded-lg")}
        style={{ width: winW, height: winH }}
      >
        <div className="absolute" style={{ width: boxW, height: boxH, left: -offX, top: -offY }}>
          <video
            ref={videoRef}
            src={src}
            poster={poster ?? undefined}
            preload="auto"
            playsInline
            className="absolute inset-0 h-full w-full object-contain"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth && v.videoHeight) setNatural({ w: v.videoWidth, h: v.videoHeight });
            }}
            style={onPictureArea ? { cursor: "crosshair", touchAction: "none" } : undefined}
            onPointerDown={(e) => {
              if (!onPictureArea || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              const p = point(e);
              drawingRef.current = { start: p, end: p };
              setDrawing(drawingRef.current);
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current) return;
              drawingRef.current = { ...drawingRef.current, end: point(e) };
              setDrawing(drawingRef.current);
            }}
            onPointerUp={(e) => {
              const d = drawingRef.current;
              if (!d || !onPictureArea) return;
              const end = point(e);
              drawingRef.current = null;
              setDrawing(null);
              const w = Math.abs(end.x - d.start.x), h = Math.abs(end.y - d.start.y);
              onPictureArea(w > 2 && h > 2
                ? { x: round((d.start.x + end.x) / 2), y: round((d.start.y + end.y) / 2), w: round(w), h: round(h) }
                : { x: round(end.x), y: round(end.y), w: undefined, h: undefined });
            }}
            onPointerCancel={() => { drawingRef.current = null; setDrawing(null); }}
            onClick={(e) => {
              if (onPictureArea || !onPictureClick) return;
              const r = e.currentTarget.getBoundingClientRect();
              onPictureClick(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
            }}
          />
          {showZones &&
            zones.map((z, i) => (
              <div
                key={i}
                aria-hidden
                className="pointer-events-none absolute border border-dashed border-amber-300/80 bg-amber-300/15"
                style={{ left: `${z.x}%`, top: `${z.y}%`, width: `${z.w}%`, height: `${z.h}%` }}
              >
                <span className="absolute left-1 top-0.5 text-[10px] font-medium text-amber-100 drop-shadow">{z.label}</span>
              </div>
            ))}
          {field && showField && !feedOn && (
            <>
              {/* The shadow of this box dims everything around it (the stage clips it). */}
              <div
                aria-hidden
                data-testid="safe-field"
                className={cn("pointer-events-none absolute border-2 border-dashed border-sky-300/90", field.shape === "circle" && "rounded-full")}
                style={{ left: `${field.x}%`, top: `${field.y}%`, width: `${field.w}%`, height: `${field.h}%`, boxShadow: "0 0 0 9999px rgba(0,0,0,.55)" }}
              >
                <span className="absolute left-1.5 top-1 rounded bg-sky-500/90 px-1 text-[10px] font-medium text-white">в ленте</span>
              </div>
              {field.shape === "square" && field.y > 8 && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 -translate-y-1/2 text-center text-[10px] font-medium text-white/80"
                  style={{ top: `${field.y / 2}%` }}
                >
                  вне ленты · видно на весь экран
                </span>
              )}
            </>
          )}
          {drawing && <div aria-hidden className="pointer-events-none absolute border-2 border-dashed border-violet-300 bg-violet-400/20" style={{ left: `${Math.min(drawing.start.x, drawing.end.x)}%`, top: `${Math.min(drawing.start.y, drawing.end.y)}%`, width: `${Math.abs(drawing.end.x - drawing.start.x)}%`, height: `${Math.abs(drawing.end.y - drawing.start.y)}%` }} />}
          {overlays.map((o) => (
            <OverlayBox
              key={o.key}
              overlay={o}
              boxW={boxW}
              boxH={boxH}
              zones={hitZones}
              onSelect={onSelect}
              onMove={onMove}
              onCommit={onCommit}
            />
          ))}
          {children}
        </div>
      </div>
    </div>
  );
}

function OverlayBox({
  overlay: o,
  boxW,
  boxH,
  zones,
  onSelect,
  onMove,
  onCommit,
}: {
  overlay: Overlay;
  boxW: number;
  boxH: number;
  zones: SafeZone[];
  onSelect: (key: string) => void;
  onMove: (key: string, props: VideoNoteProps) => void;
  onCommit: (key: string, props: VideoNoteProps) => void;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [height, setHeight] = React.useState(0);
  const p = o.props;
  const x = p.x ?? 50;
  const y = p.y ?? 50;

  React.useLayoutEffect(() => {
    if (ref.current) setHeight(ref.current.offsetHeight);
  });

  /** Drag the box (mode move) or its right edge (mode resize, changes w). */
  const startDrag = (e: React.PointerEvent, mode: "move" | "resize") => {
    onSelect(o.key);
    if (!o.editable) return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const start = { ...p };
    let last = start;
    const move = (ev: PointerEvent) => {
      const dx = ((ev.clientX - sx) / boxW) * 100;
      const dy = ((ev.clientY - sy) / boxH) * 100;
      last =
        mode === "move"
          ? { ...start, x: round(clamp((start.x ?? 50) + dx, 0, 100)), y: round(clamp((start.y ?? 50) + dy, 0, 100)) }
          : { ...start, w: round(clamp((start.w ?? 30) + dx * 2, 5, 100)) };
      onMove(o.key, last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (last !== start) onCommit(o.key, last);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const nudge = (e: React.KeyboardEvent) => {
    if (!o.editable) return;
    const step = e.shiftKey ? 5 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const next = { ...p, x: clamp(x + d[0], 0, 100), y: clamp(y + d[1], 0, 100) };
    onMove(o.key, next);
    onCommit(o.key, next);
  };

  if (o.kind === "comment" || o.kind === "chunk") {
    // A pin at the spot the comment (or the chunk) is about.
    if (p.x == null || p.y == null) return null;
    if (o.kind === "comment" && p.w != null && p.h != null) {
      return <div role="button" tabIndex={0} aria-label="Область замечания" onPointerDown={(e) => startDrag(e, "move")} onKeyDown={nudge} className={cn("absolute border-2 border-violet-300 bg-violet-400/20", o.selected && "ring-2 ring-violet-300", o.ghost && "opacity-40", o.editable && "cursor-move")} style={{ left: `${x - p.w / 2}%`, top: `${y - p.h / 2}%`, width: `${p.w}%`, height: `${p.h}%` }} />;
    }
    return (
      <div
        role="button"
        tabIndex={0}
        aria-label={o.kind === "chunk" ? "Место чанка" : "Место замечания"}
        onPointerDown={(e) => startDrag(e, "move")}
        onKeyDown={nudge}
        className={cn(
          "absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow",
          o.kind === "chunk" ? "bg-pink-600" : "bg-violet-600",
          o.selected && "ring-2 ring-violet-300",
          o.ghost && "opacity-40",
          o.editable && "cursor-move",
        )}
        style={{ left: `${x}%`, top: `${y}%` }}
      >
        {o.kind === "chunk" ? "Ч" : "!"}
      </div>
    );
  }

  const full = o.kind === "image" && p.fullFrame;
  const wPct = full ? 100 : (p.w ?? (o.kind === "text" ? 80 : 30));
  const hPct = full ? 100 : (height / boxH) * 100;
  const zone = !full && height ? hitsZone({ x: x - wPct / 2, y: y - hPct / 2, w: wPct, h: hPct }, zones) : null;
  const style: React.CSSProperties = full
    ? { left: 0, top: 0, width: "100%", height: "100%" }
    : { left: `${x}%`, top: `${y}%`, width: `${wPct}%`, transform: "translate(-50%, -50%)" };

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={o.kind === "text" ? `Текст: ${o.text ?? ""}` : "Фото-вставка"}
      title={zone ? `Залезает в зону «${zone.label}» площадки` : undefined}
      onPointerDown={(e) => startDrag(e, "move")}
      onKeyDown={nudge}
      className={cn(
        "absolute select-none outline-none",
        o.editable && !full && "cursor-move",
        o.selected ? "ring-2 ring-sky-400" : "hover:ring-1 hover:ring-white/60",
        zone && "ring-2 ring-amber-400",
        o.ghost && "opacity-40",
      )}
      style={style}
    >
      {o.kind === "text" ? (
        <div
          className="whitespace-pre-wrap break-words px-[0.3em] py-[0.1em] text-center leading-tight"
          style={{
            fontSize: Math.max(8, ((p.fontSize ?? 5) / 100) * boxH),
            color: p.color ?? "#ffffff",
            background: p.background ?? "transparent",
            fontWeight: p.bold === false ? 400 : 700,
            textShadow: p.background ? undefined : "0 1px 3px rgba(0,0,0,.8)",
            borderRadius: "0.15em",
          }}
        >
          {o.text || "Текст"}
        </div>
      ) : o.imageUrl ? (
        <img src={o.imageUrl} alt="" draggable={false} className={cn("block w-full", full ? "h-full object-cover" : "h-auto")} />
      ) : (
        <div className="flex aspect-square w-full items-center justify-center border border-dashed border-white/70 bg-white/10 text-xs text-white">
          фото
        </div>
      )}
      {o.selected && o.editable && !full && (
        <span
          aria-hidden
          onPointerDown={(e) => startDrag(e, "resize")}
          className="absolute -right-1.5 top-1/2 h-4 w-3 -translate-y-1/2 cursor-ew-resize rounded-sm border border-white bg-sky-500"
        />
      )}
    </div>
  );
}

const round = (n: number) => Math.round(n * 10) / 10;
