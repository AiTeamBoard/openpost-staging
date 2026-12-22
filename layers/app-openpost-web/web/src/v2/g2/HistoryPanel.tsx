import * as React from "react";
import { ExecBadge } from "@/v2/exec";
import { asId, setUrlModels, setUrlParams, urlId } from "@/v2/url";
import { Bot, Check, History as HistoryIcon, Loader2, RotateCcw, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PostPreview, ReviewTimeline, RevisionDiff, actorDisplayName, type RevisionLike } from "@/components/v2";
import { formatShortDateTime } from "@/v2/format";
import { toPreviewMedia, type PreviewMedia } from "@/v2/types";
import type { GAccount, GMedia, GRevision, GVariantFull } from "./api";
import { NativeSelect, previewAccount, previewMediaList } from "./ui";

export interface HistoryPanelProps {
  variant: GVariantFull;
  account: GAccount | null;
  mediaById: Record<string, GMedia>;
  userNames?: Record<string, string>;
  workerNames?: Record<string, string>;
  /** «Вернуть эту версию»: a new revision with this revision's content. Omit to hide the button. */
  onRestore?: (rev: GRevision) => Promise<void>;
  /** Wide layout (own route): list | diff+preview side by side. */
  wide?: boolean;
}

/** UI-v2 §9: revisions, a diff between any two of them, and the variant journal. */
/** « · Opus» after a revision number in the compare selects: which model wrote it. */
function revisionModel(r: { exec?: { modelTitle: string | null; model: string | null } | null }): string {
  const m = r.exec?.modelTitle ?? r.exec?.model;
  return m ? ` · ${m}` : "";
}

export function HistoryPanel({ variant, account, mediaById, userNames, workerNames, onRestore, wide }: HistoryPanelProps) {
  const revisions = React.useMemo(() => [...variant.revisions].sort((a, b) => a.number - b.number), [variant.revisions]);
  const currentId = variant.currentRevisionId ?? revisions[revisions.length - 1]?.id ?? null;
  const [afterId, setAfterId] = React.useState<string | null>(() => urlId("revision") ?? currentId);
  const [beforeId, setBeforeId] = React.useState<string | null>(() => asId(new URLSearchParams(window.location.search).get("base")));
  const [restoring, setRestoring] = React.useState(false);
  const [restoreError, setRestoreError] = React.useState<string | null>(null);

  // Follow the current revision when it changes (new revision from the agent / a save).
  const followed = React.useRef(`${variant.id}:${currentId}`);
  React.useEffect(() => {
    const key = `${variant.id}:${currentId}`;
    if (followed.current === key) return;
    followed.current = key;
    setAfterId(currentId);
    setBeforeId(null);
  }, [currentId, variant.id]);
  // The compared pair is part of the link.
  React.useEffect(() => {
    setUrlModels({ revision: afterId ?? currentId });
    setUrlParams({ base: beforeId });
  }, [afterId, beforeId, currentId]);

  const after = revisions.find((r) => r.id === afterId) ?? revisions[revisions.length - 1] ?? null;
  const afterIdx = after ? revisions.indexOf(after) : -1;
  const defaultBefore = afterIdx > 0 ? revisions[afterIdx - 1] : null;
  const before = beforeId !== null ? revisions.find((r) => r.id === beforeId) ?? null : defaultBefore;
  const approved = variant.approvedRevisionId !== null ? revisions.find((r) => r.id === variant.approvedRevisionId) ?? null : null;
  const current = revisions.find((r) => r.id === currentId) ?? null;
  const showApprovedDiff = !!approved && !!current && approved.id !== current.id;

  const allMedia = React.useMemo(() => {
    const map: Record<string, PreviewMedia> = {};
    for (const m of Object.values(mediaById)) map[m.id] = toPreviewMedia(m);
    for (const r of revisions) for (const m of r.media) map[m.id] = toPreviewMedia(m);
    return map;
  }, [mediaById, revisions]);

  const authorLabel = (rev: RevisionLike) => {
    const full = revisions.find((r) => r.id === rev.id);
    if (!full) return undefined;
    return actorDisplayName({ actorType: full.authorType, userId: full.authorUserId, workerId: full.authorWorkerId }, userNames, workerNames);
  };

  if (revisions.length === 0) {
    return <p className="text-sm text-muted-foreground">Ревизий пока нет: агент ещё готовит вариант.</p>;
  }

  const list = (
    <section aria-labelledby={`rev-list-${variant.id}`} className="space-y-2">
      <h3 id={`rev-list-${variant.id}`} className="flex items-center gap-1.5 text-sm font-semibold">
        <HistoryIcon className="h-4 w-4" aria-hidden />
        Ревизии
      </h3>
      <ol className="space-y-1">
        {[...revisions].reverse().map((r) => {
          const selected = r.id === after?.id;
          const AuthorIcon = r.authorType === "agent" ? Bot : User;
          return (
            <li key={r.id}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setAfterId(r.id);
                  setBeforeId(null);
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected && "border-primary bg-primary/5",
                )}
              >
                <span className="whitespace-nowrap font-medium">Ревизия {r.number}</span>
                <AuthorIcon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                <span className="truncate text-xs text-muted-foreground">{authorLabel(r)}</span>
                {r.authorType === "agent" && <ExecBadge exec={r.exec} runner={authorLabel(r)} missing className="min-w-0" />}
                <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  {r.id === variant.approvedRevisionId && (
                    <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-300" title="Утверждённая ревизия">
                      <Check className="h-3 w-3" aria-hidden />
                      утв.
                    </span>
                  )}
                  {r.id === currentId && <span className="rounded bg-muted px-1">текущая</span>}
                  {formatShortDateTime(r.createdAt)}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );

  const diff = after && (
    <section aria-label="Сравнение ревизий" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Сравнить</span>
        <NativeSelect
          aria-label="Ревизия «до»"
          value={before ? String(before.id) : ""}
          onChange={(e) => setBeforeId(e.target.value ? e.target.value : null)}
          className="h-8"
        >
          {defaultBefore === null && <option value="">— (первая ревизия)</option>}
          {revisions
            .filter((r) => r.id !== after.id)
            .map((r) => (
              <option key={r.id} value={r.id}>
                Ревизия {r.number}
                {revisionModel(r)}
              </option>
            ))}
        </NativeSelect>
        <span className="text-muted-foreground">→</span>
        <NativeSelect aria-label="Ревизия «после»" value={String(after.id)} onChange={(e) => setAfterId(e.target.value)} className="h-8">
          {revisions.map((r) => (
            <option key={r.id} value={r.id}>
              Ревизия {r.number}
              {revisionModel(r)}
            </option>
          ))}
        </NativeSelect>
        {onRestore && after.id !== currentId && (
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            disabled={restoring}
            onClick={async () => {
              setRestoring(true);
              setRestoreError(null);
              try {
                await onRestore(after);
              } catch (e) {
                setRestoreError(e instanceof Error ? e.message : "Не удалось вернуть версию");
              } finally {
                setRestoring(false);
              }
            }}
          >
            {restoring ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />}
            Вернуть эту версию
          </Button>
        )}
      </div>
      {restoreError && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {restoreError}
        </p>
      )}
      <RevisionDiff before={before} after={after} mediaById={allMedia} authorLabel={authorLabel} />
      {showApprovedDiff && !(before?.id === approved.id && after.id === current.id) && (
        <div className="space-y-1">
          <h4 className="text-xs font-semibold text-amber-800 dark:text-amber-200">После утверждения вариант менялся: утверждённая → текущая</h4>
          <RevisionDiff before={approved} after={current} mediaById={allMedia} authorLabel={authorLabel} />
        </div>
      )}
      <details className="rounded-lg border p-2">
        <summary className="cursor-pointer text-sm font-medium">Предпросмотр ревизии {after.number}</summary>
        <div className="pt-3">
          <PostPreview
            network={account?.socialNetwork ?? "other"}
            format={variant.format}
            content={after.content}
            title={after.title}
            media={previewMediaList(after.mediaIds, { ...mediaById, ...Object.fromEntries(after.media.map((m) => [m.id, m])) })}
            account={previewAccount(account, "Мой проект")}
            date={variant.effectiveScheduledAt}
          />
        </div>
      </details>
    </section>
  );

  const timeline = (
    <section aria-labelledby={`journal-${variant.id}`} className="space-y-2">
      <h3 id={`journal-${variant.id}`} className="text-sm font-semibold">
        Журнал
      </h3>
      <ReviewTimeline
        events={variant.events}
        revisions={revisions}
        userNames={userNames}
        workerNames={workerNames}
        selectedRevisionId={after?.id ?? null}
        onSelectRevision={(id) => {
          setAfterId(id);
          setBeforeId(null);
        }}
      />
    </section>
  );

  if (wide) {
    return (
      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)_320px]">
        <div>{list}</div>
        <div>{diff}</div>
        <div>{timeline}</div>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {list}
      {diff}
      {timeline}
    </div>
  );
}
