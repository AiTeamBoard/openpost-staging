import * as React from "react";
import { AlertTriangle, CircleAlert, Download, ImageOff, Maximize2, PencilLine, Play } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PreviewMedia, PreviewMode } from "@/v2/types";
import { countChars, type LimitIssue } from "@/v2/networks";
import { colorFromString, initials } from "@/v2/format";
import {
  MediaGalleryContext,
  MediaPublicationContext,
  toViewerItem,
  useMediaViewer,
  type MediaViewerItem,
} from "../media/context";

// ---- frame -------------------------------------------------------------------------------

export interface PreviewFrameProps {
  mode: PreviewMode;
  /** Accessible name, e.g. «Предпросмотр: ВКонтакте». */
  label: string;
  className?: string;
  /** Background around the post (Telegram chat wallpaper, feed grey). */
  surfaceClassName?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

/** Fixed-width device-ish frame: 360px for mobile, up to 600px for desktop. */
export function PreviewFrame({ mode, label, className, surfaceClassName, children, footer }: PreviewFrameProps) {
  return (
    <figure
      aria-label={label}
      className={cn("mx-auto flex w-full flex-col gap-2", mode === "mobile" ? "max-w-[360px]" : "max-w-[600px]", className)}
    >
      <div
        className={cn(
          // Post mockups show the networks' light look in both themes.
          "theme-light overflow-hidden border shadow-sm",
          mode === "mobile" ? "rounded-[1.75rem] border-[6px] border-slate-800" : "rounded-xl",
          surfaceClassName ?? "bg-slate-100",
        )}
      >
        <div className={cn(mode === "mobile" ? "p-2" : "p-3")}>{children}</div>
      </div>
      {footer && <figcaption>{footer}</figcaption>}
    </figure>
  );
}

// ---- account header ----------------------------------------------------------------------

export function AccountAvatar({ name, avatarUrl, size = 36 }: { name: string; avatarUrl?: string | null; size?: number }) {
  if (avatarUrl) {
    return <img src={avatarUrl} alt="" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, backgroundColor: colorFromString(name), fontSize: size * 0.36 }}
    >
      {initials(name)}
    </span>
  );
}

// ---- text --------------------------------------------------------------------------------

export interface ExpandableTextProps {
  text: string;
  /** Fold point in characters; the rest hides behind «Показать полностью». */
  foldAt?: number;
  /** Hard limit; characters past it are highlighted as «не поместится». */
  limit?: number | null;
  moreLabel?: string;
  className?: string;
  linkClassName?: string;
}

/** Post text with the platform's fold and an over-limit highlight. Plain text only (no HTML). */
export function ExpandableText({
  text,
  foldAt,
  limit,
  moreLabel = "Показать полностью",
  className,
  linkClassName,
}: ExpandableTextProps) {
  const [expanded, setExpanded] = React.useState(false);
  const chars = React.useMemo(() => Array.from(text), [text]);
  const foldable = !!foldAt && chars.length > foldAt + 20;
  const folded = foldable && !expanded;

  let body: React.ReactNode;
  if (folded) {
    // Cut at a word boundary near foldAt.
    let cut = chars.slice(0, foldAt).join("");
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace > foldAt! * 0.7) cut = cut.slice(0, lastSpace);
    body = <>{cut.trimEnd()}… </>;
  } else if (limit && chars.length > limit) {
    body = (
      <>
        {chars.slice(0, limit).join("")}
        <mark
          className="rounded-sm bg-red-100 text-red-800 line-through decoration-red-400"
          title={`Не поместится: лимит ${limit} символов`}
        >
          {chars.slice(limit).join("")}
        </mark>
      </>
    );
  } else {
    body = text;
  }

  return (
    <div className={cn("whitespace-pre-wrap break-words", className)}>
      {body}
      {foldable && (
        <button
          type="button"
          className={cn("font-medium hover:underline focus-visible:underline focus-visible:outline-none", linkClassName ?? "text-sky-700")}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? " Свернуть" : moreLabel}
        </button>
      )}
    </div>
  );
}

// ---- media -------------------------------------------------------------------------------

/**
 * Where a preview lives next to the video review (editor, approval queue): every video gets a
 * «Правки» button that opens the review of that video.
 */
export const VideoEditsContext = React.createContext<{ onEdits: (mediaId: string | undefined) => void; openCount?: number } | null>(null);

/** Top-right of a video in a preview: «Скачать оригинал» and (next to the review) «Правки». */
function VideoActions({ media }: { media: PreviewMedia }) {
  const ctx = React.useContext(VideoEditsContext);
  if (media.kind !== "video") return null;
  return (
    <div className="absolute right-2 top-2 z-10 flex items-center gap-1">
      {media.downloadUrl && (
        <a
          href={media.downloadUrl}
          download={media.name}
          onClick={(e) => e.stopPropagation()}
          title={`Скачать оригинал${media.size ? ` (${formatMb(media.size)})` : ""}`}
          aria-label="Скачать оригинал"
          className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white shadow hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <Download className="h-3.5 w-3.5" aria-hidden />
        </a>
      )}
      {ctx && <EditsButton media={media} />}
    </div>
  );
}

export function formatMb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} МБ` : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function EditsButton({ media }: { media: PreviewMedia }) {
  const ctx = React.useContext(VideoEditsContext);
  if (!ctx || media.kind !== "video") return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        ctx.onEdits(media.id);
      }}
      className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-xs font-medium text-white shadow hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
    >
      <PencilLine className="h-3.5 w-3.5" aria-hidden />
      Правки
      {ctx.openCount ? <span className="rounded-full bg-amber-500 px-1.5 text-[10px]">{ctx.openCount}</span> : null}
    </button>
  );
}

export function MediaThumb({
  media,
  className,
  showPlay = true,
  index,
  playable = false,
  zoomable,
  cover = false,
}: {
  media: PreviewMedia;
  className?: string;
  showPlay?: boolean;
  index?: number;
  /** Video: ▶ starts it (or opens fullscreen viewer). Off for list thumbnails, where a click selects the row. */
  playable?: boolean;
  /** Clicking opens the fullscreen zoomable lightbox. Defaults to true inside post previews / galleries. */
  zoomable?: boolean;
  /** Fill the box (centre crop) instead of fitting the whole picture into it, also while playing. */
  cover?: boolean;
}) {
  const [playing, setPlaying] = React.useState(false);
  const viewer = useMediaViewer();
  const gallery = React.useContext(MediaGalleryContext);
  const publication = React.useContext(MediaPublicationContext);
  const src = media.kind === "video" ? media.previewUrl : media.previewUrl || media.url;
  const alt = media.name || (media.kind === "video" ? `Видео${index !== undefined ? ` ${index + 1}` : ""}` : `Фото${index !== undefined ? ` ${index + 1}` : ""}`);
  const canPlay = playable && media.kind === "video" && !!media.url;
  const viewerItem = toViewerItem(media);
  const canZoom = (zoomable ?? (playable || gallery !== null)) && !!viewer && !!viewerItem;

  const openLightbox = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!viewer || !viewerItem) return;
    const list = (gallery ?? [media]).map(toViewerItem).filter((x): x is MediaViewerItem => x !== null);
    const items = list.length > 0 ? list : [viewerItem];
    let idx = items.findIndex((x) => (media.id ? x.id === media.id : x.url === viewerItem.url));
    if (idx < 0 && index !== undefined && index >= 0 && index < items.length) idx = index;
    viewer.openMedia({
      items,
      index: Math.max(0, idx),
      publication,
    });
  };

  if (canPlay && playing) {
    return (
      <div className={cn("relative overflow-hidden bg-black", className)}>
        <video src={media.playUrl ?? media.url} controls autoPlay playsInline className={cn("h-full w-full", cover ? "object-cover" : "object-contain")} aria-label={alt} />
        <VideoActions media={media} />
      </div>
    );
  }

  return (
    <div className={cn("group/thumb relative overflow-hidden bg-slate-200", className)}>
      {src ? (
        <img src={src} alt={alt} loading="lazy" className="h-full w-full object-cover" />
      ) : canPlay || (canZoom && media.kind === "video" && !!media.url) ? (
        // No poster yet: the browser shows the first frame.
        <video src={`${media.playUrl ?? media.url}#t=0.1`} preload="metadata" muted playsInline className="h-full w-full object-cover" aria-label={alt} />
      ) : (
        <div role="img" aria-label={alt} className="flex h-full w-full items-center justify-center text-slate-500">
          {media.kind === "video" ? <Play className="h-6 w-6" aria-hidden /> : <ImageOff className="h-6 w-6" aria-hidden />}
        </div>
      )}
      {media.kind === "video" && (canZoom || canPlay) ? (
        <button
          type="button"
          aria-label={`Открыть и воспроизвести: ${alt}`}
          onClick={(e) => {
            e.stopPropagation();
            if (canZoom) openLightbox(e);
            else setPlaying(true);
          }}
          className="absolute inset-0 flex cursor-pointer items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white transition-transform group-hover/thumb:scale-110">
            <Play className="h-6 w-6 translate-x-px fill-current" />
          </span>
          {canZoom && (
            <span
              aria-hidden
              className="pointer-events-none absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white opacity-0 shadow transition-opacity group-hover/thumb:opacity-100"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </span>
          )}
        </button>
      ) : canZoom && media.kind === "image" ? (
        <button
          type="button"
          aria-label={`Открыть на весь экран: ${alt}`}
          onClick={openLightbox}
          className="absolute inset-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white opacity-0 shadow transition-opacity group-hover/thumb:opacity-100"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </span>
        </button>
      ) : (
        media.kind === "video" &&
        showPlay &&
        src && (
          <span aria-hidden className="absolute inset-0 flex items-center justify-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white">
              <Play className="h-5 w-5 translate-x-px fill-current" />
            </span>
          </span>
        )
      )}
      {playable && <VideoActions media={media} />}
    </div>
  );
}

/**
 * Photo grid like feeds do it: 1 = full width, 2 = halves, 3 = big + 2, 4+ = 2×2 with «+N».
 * `max` caps how many tiles are drawn (the rest go into «+N»).
 */
export function MediaGrid({
  media,
  max = 4,
  className,
  rounded = "rounded-lg",
  feedCrop = false,
}: {
  media: PreviewMedia[];
  max?: number;
  className?: string;
  rounded?: string;
  /** A single tall video is shown as its centre square — how Telegram's channel feed shows it (safe field, services/formats.ts). */
  feedCrop?: boolean;
}) {
  if (media.length === 0) return null;
  const shown = media.slice(0, Math.min(max, 4));
  const rest = media.length - shown.length;

  if (shown.length === 1) {
    const only = shown[0];
    const tall = only.kind === "video" && (only.height ?? 0) > (only.width ?? Infinity);
    const square = feedCrop && tall;
    return (
      <div className={cn("overflow-hidden", rounded, className)}>
        <MediaThumb
          media={only}
          index={0}
          playable
          cover={square}
          className={square ? "aspect-square w-full" : only.kind === "video" ? "aspect-[9/16] max-h-[420px] w-full" : "aspect-[4/3] w-full"}
        />
      </div>
    );
  }
  if (shown.length === 3) {
    return (
      <div className={cn("grid grid-cols-2 grid-rows-2 gap-0.5 overflow-hidden", rounded, className)}>
        <MediaThumb media={shown[0]} index={0} playable className="row-span-2 aspect-[3/4] h-full" />
        <MediaThumb media={shown[1]} index={1} playable className="aspect-[3/2]" />
        <MediaThumb media={shown[2]} index={2} playable className="aspect-[3/2]" />
      </div>
    );
  }
  return (
    <div className={cn("grid grid-cols-2 gap-0.5 overflow-hidden", rounded, className)}>
      {shown.map((m, i) => (
        <div key={m.id ?? i} className="relative">
          <MediaThumb
            media={m}
            index={i}
            playable={!(rest > 0 && i === shown.length - 1)}
            zoomable
            className={cn(shown.length === 2 ? "aspect-[3/4]" : "aspect-square", "w-full")}
          />
          {rest > 0 && i === shown.length - 1 && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 text-lg font-semibold text-white">
              +{rest}
              <span className="sr-only"> ещё</span>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

// ---- counter & warnings ------------------------------------------------------------------

export interface CharCounterProps {
  text: string;
  limit: number | null;
  label?: string;
  className?: string;
}

/** «312 / 16384», red when over. */
export function CharCounter({ text, limit, label = "Символов", className }: CharCounterProps) {
  const count = countChars(text);
  const over = limit !== null && count > limit;
  const near = limit !== null && !over && count > limit * 0.9;
  return (
    <span
      className={cn(
        "tabular-nums text-xs",
        over ? "font-semibold text-red-700 dark:text-red-300" : near ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground",
        className,
      )}
      aria-label={`${label}: ${count}${limit !== null ? ` из ${limit}` : ""}${over ? ", превышен лимит" : ""}`}
    >
      {count}
      {limit !== null && <> / {limit}</>}
    </span>
  );
}

export function LimitWarnings({ issues, className }: { issues: LimitIssue[]; className?: string }) {
  if (issues.length === 0) return null;
  return (
    <ul className={cn("space-y-1", className)} aria-live="polite">
      {issues.map((issue) => (
        <li
          key={issue.code}
          className={cn(
            "flex items-start gap-1.5 rounded-md px-2 py-1 text-xs",
            issue.level === "error" ? "bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200" : "bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200",
          )}
        >
          {issue.level === "error" ? (
            <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          ) : (
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          )}
          <span>
            <span className="sr-only">{issue.level === "error" ? "Ошибка: " : "Предупреждение: "}</span>
            {issue.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
