import * as React from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PreviewMedia, RevisionDTO } from "@/v2/types";
import { plainText } from "@/v2/networks";
import { diffStats, diffWords, type DiffPart } from "@/v2/diff";
import { ACTOR_LABELS } from "@/v2/statuses";
import { formatShortDateTime, shortId } from "@/v2/format";
import { MediaThumb } from "../preview/parts";
import { MediaGalleryContext } from "../media/context";

export type RevisionLike = Pick<RevisionDTO, "content"> &
  Partial<Pick<RevisionDTO, "id" | "number" | "title" | "mediaIds" | "authorType" | "createdAt" | "note">>;

export interface RevisionDiffProps {
  /** Previous revision; null for the first one (nothing to compare). */
  before: RevisionLike | null;
  after: RevisionLike;
  /** Resolves mediaIds to thumbnails; without it media changes are listed by id. */
  mediaById?: Record<string, PreviewMedia>;
  /** Author names for the header: «Ревизия 3 · агент-01». */
  authorLabel?: (rev: RevisionLike) => string | undefined;
  className?: string;
}

export function DiffText({ parts, className }: { parts: DiffPart[]; className?: string }) {
  return (
    <div className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed", className)}>
      {parts.map((p, i) =>
        p.op === "equal" ? (
          <span key={i}>{p.text}</span>
        ) : p.op === "insert" ? (
          <ins key={i} className="rounded-sm bg-emerald-100 dark:bg-emerald-900/50 text-emerald-900 dark:text-emerald-200 no-underline">
            <span className="sr-only">[добавлено: </span>
            {p.text}
            <span className="sr-only">]</span>
          </ins>
        ) : (
          <del key={i} className="rounded-sm bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-200 line-through decoration-red-400">
            <span className="sr-only">[удалено: </span>
            {p.text}
            <span className="sr-only">]</span>
          </del>
        ),
      )}
    </div>
  );
}

function revisionTitle(rev: RevisionLike, authorLabel?: (r: RevisionLike) => string | undefined): string {
  const parts = [rev.number ? `Ревизия ${rev.number}` : "Ревизия"];
  const author = authorLabel?.(rev) ?? (rev.authorType ? ACTOR_LABELS[rev.authorType] : undefined);
  if (author) parts.push(author);
  if (rev.createdAt) parts.push(formatShortDateTime(rev.createdAt));
  return parts.join(" · ");
}

function MediaChange({ ids, kind, mediaById }: { ids: string[]; kind: "added" | "removed"; mediaById?: Record<string, PreviewMedia> }) {
  if (ids.length === 0) return null;
  const resolved = ids.map((id) => mediaById?.[id]).filter((m): m is PreviewMedia => !!m);
  return (
    <MediaGalleryContext.Provider value={resolved}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn("text-xs font-medium", kind === "added" ? "text-emerald-800 dark:text-emerald-200" : "text-red-800 dark:text-red-200")}>
          {kind === "added" ? "Добавлено медиа:" : "Убрано медиа:"}
        </span>
        {ids.map((id) => {
          const m = mediaById?.[id];
          return m ? (
            <MediaThumb
              key={id}
              media={m}
              zoomable
              showPlay={false}
              className={cn("h-12 w-12 rounded-md ring-2", kind === "added" ? "ring-emerald-400" : "opacity-60 ring-red-300 dark:ring-red-800")}
            />
          ) : (
            <span key={id} className="rounded bg-muted px-1.5 py-0.5 text-xs">
              #{shortId(id)}
            </span>
          );
        })}
      </div>
    </MediaGalleryContext.Provider>
  );
}

/** Word-level diff of two revisions: title, text, media (UI-v2 §9). */
export function RevisionDiff({ before, after, mediaById, authorLabel, className }: RevisionDiffProps) {
  const afterText = plainText(after.content);
  const beforeText = before ? plainText(before.content) : "";
  const parts = React.useMemo(() => (before ? diffWords(beforeText, afterText) : []), [before, beforeText, afterText]);
  const stats = diffStats(parts);
  const titleChanged = !!before && (before.title ?? "") !== (after.title ?? "");
  const beforeMedia = before?.mediaIds ?? [];
  const afterMedia = after.mediaIds ?? [];
  const added = afterMedia.filter((id) => !beforeMedia.includes(id));
  const removed = beforeMedia.filter((id) => !afterMedia.includes(id));
  const reordered = !added.length && !removed.length && beforeMedia.join(",") !== afterMedia.join(",");
  const unchanged = !!before && stats.insertedWords + stats.deletedWords === 0 && parts.every((p) => p.op === "equal") && !titleChanged && !added.length && !removed.length && !reordered;

  return (
    <section aria-label="Разница между ревизиями" className={cn("space-y-3 rounded-lg border bg-card p-3", className)}>
      <header className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {before ? (
          <>
            <span>{revisionTitle(before, authorLabel)}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-label="сравнивается с" />
            <span className="font-medium text-foreground">{revisionTitle(after, authorLabel)}</span>
            {!unchanged && (
              <span className="ml-auto tabular-nums">
                <span className="text-emerald-700 dark:text-emerald-300">+{stats.insertedWords}</span>
                {" / "}
                <span className="text-red-700 dark:text-red-300">−{stats.deletedWords}</span> слов
              </span>
            )}
          </>
        ) : (
          <span className="font-medium text-foreground">{revisionTitle(after, authorLabel)} — первая, сравнивать не с чем</span>
        )}
      </header>

      {after.note && (
        <p className="rounded-md bg-muted/60 px-2 py-1.5 text-xs">
          <span className="font-medium">Заметка автора: </span>
          {after.note}
        </p>
      )}

      {unchanged && <p className="text-sm text-muted-foreground">Изменений нет.</p>}

      {titleChanged && (
        <div className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">Заголовок</div>
          <DiffText parts={diffWords(before?.title ?? "", after.title ?? "")} className="font-semibold" />
        </div>
      )}

      {before ? (
        !unchanged && (
          <div className="space-y-1">
            {titleChanged && <div className="text-xs font-medium text-muted-foreground">Текст</div>}
            <DiffText parts={parts} />
          </div>
        )
      ) : (
        <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{afterText}</div>
      )}

      {before && (added.length > 0 || removed.length > 0 || reordered) && (
        <div className="space-y-2 border-t pt-2">
          <MediaChange ids={added} kind="added" mediaById={mediaById} />
          <MediaChange ids={removed} kind="removed" mediaById={mediaById} />
          {reordered && <p className="text-xs text-muted-foreground">Изменён порядок медиа.</p>}
        </div>
      )}
    </section>
  );
}
