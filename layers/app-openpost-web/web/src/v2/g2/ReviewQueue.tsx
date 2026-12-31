/*
 * Screen 7 «Согласование» (UI-v2 §7): variants in pending_review grouped by publication, longest
 * waiting first. Select a row → quick preview + ApprovalBar (A / R hotkeys, → next). No bulk approve:
 * every decision is about the one selected variant.
 */
import { useLiveRefresh } from "@/lib/live";
import * as React from "react";
import { Bot, ExternalLink, PencilLine, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { ApprovalBar, FormatBadge, MediaPublicationContext, MediaThumb, NetworkIcon, PostPreviewPanel, ShareButton, VideoEditsContext } from "@/components/v2";
import { publicationShareUrl } from "@/v2/share";
import { formatAgo, formatLongDateTime, shortId } from "@/v2/format";
import { checkLimits, networkMeta, plainText } from "@/v2/networks";
import { routes } from "@/v2/routes";
import { setUrlModels, setUrlParams, urlId } from "@/v2/url";
import { ProjectQuestions } from "@/v2/g3/Questions";
import { toPreviewMedia, type PreviewMode } from "@/v2/types";
import type { V2ServerProps } from "@/v2/V2Page";
import {
  CONFLICT_MESSAGE,
  errorCode,
  errorMessage,
  fetchProjectRefs,
  fetchReviewQueue,
  fetchVariantFull,
  fetchWorkers,
  mutations,
  idParam,
  type GAccount,
  type GQueueGroup,
  type GTopic,
  type GVariant,
  type GVariantFull, fetchPublication } from "./api";
import { G2Page, useReloadShell } from "./G2Page";
import { OutdatedLink } from "./OutdatedLink";
import { EmptyState, ErrorState, LoadingState, NativeSelect, networkOf, previewAccount, previewMediaList } from "./ui";

/** Does the current revision have a video? */
function hasVideoNow(v: GVariant): boolean {
  return (v.currentRevision?.media ?? v.media).some((m) => m.kind === "video");
}

/** Does the current revision have any image or video? */
function hasMediaNow(v: GVariant): boolean {
  return (v.currentRevision?.media ?? v.media).some((m) => m.kind === "video" || m.kind === "image");
}

interface Row {
  variant: GVariant;
  group: GQueueGroup;
}

export function ReviewQueuePage({ server }: { server: V2ServerProps }) {
  return (
    <G2Page server={server} section="review" title="Согласование">
      {server.projectId ? <ReviewQueue server={server} projectId={server.projectId} /> : <ErrorState message="Проект не найден" />}
    </G2Page>
  );
}

function ReviewQueue({ server, projectId }: { server: V2ServerProps; projectId: string }) {
  const reloadShell = useReloadShell();
  const [accountId, setAccountId] = React.useState<string | null>(idParam(server.query.account));
  const [topicId, setTopicId] = React.useState<string | null>(idParam(server.query.topic));
  const [mediaFilter, setMediaFilter] = React.useState<"" | "text" | "image" | "video">(() => {
    const m = server.query.media;
    return m === "text" || m === "image" || m === "video" ? m : "";
  });
  const [langFilter, setLangFilter] = React.useState<string>(() => (typeof server.query.lang === "string" ? server.query.lang : ""));
  const [overdueOnly, setOverdueOnly] = React.useState<boolean>(() => server.query.overdue === "1");
  const [groups, setGroups] = React.useState<GQueueGroup[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [accounts, setAccounts] = React.useState<GAccount[]>([]);
  const [topics, setTopics] = React.useState<GTopic[]>([]);
  const [workerNames, setWorkerNames] = React.useState<Record<string, string>>({});
  const userNames = React.useMemo<Record<string, string>>(() => {
    const id = Number(server.user.id);
    return Number.isFinite(id) ? { [id]: server.user.name || server.user.email || "Вы" } : {};
  }, [server.user]);
  const [selectedId, setSelectedId] = React.useState<string | null>(idParam(server.query.variant));
  /** `?variant=` of the link, until the first load has looked for it. */
  const linkedId = React.useRef(idParam(server.query.variant));
  /** The version the link names: kept in the address and pointed out when it is no longer the current one. */
  const [linked] = React.useState(() => ({ variant: idParam(server.query.variant), revision: idParam(server.query.revision) }));
  const [mode, setMode] = React.useState<PreviewMode>("mobile");
  const listRef = React.useRef<HTMLOListElement>(null);

  const allRows: Row[] = React.useMemo(() => (groups ?? []).flatMap((group) => group.variants.map((variant) => ({ variant, group }))), [groups]);
  const languages = React.useMemo(
    () => [...new Set(accounts.map((a) => a.language).filter((l): l is string => !!l))].sort(),
    [accounts],
  );
  const rows: Row[] = React.useMemo(() => {
    const nowMs = Date.parse(server.now) || Date.now();
    return allRows.filter(({ variant }) => {
      if (langFilter && variant.account?.language !== langFilter) return false;
      if (mediaFilter) {
        const media = variant.currentRevision?.media ?? variant.media;
        const hasV = media.some((m) => m.kind === "video");
        const hasI = media.some((m) => m.kind === "image");
        if (mediaFilter === "video" && !hasV) return false;
        if (mediaFilter === "image" && (!hasI || hasV)) return false;
        if (mediaFilter === "text" && (hasV || hasI)) return false;
      }
      if (overdueOnly) {
        const at = variant.effectiveScheduledAt ? Date.parse(variant.effectiveScheduledAt) : NaN;
        if (!Number.isFinite(at) || at >= nowMs) return false;
      }
      return true;
    });
  }, [allRows, langFilter, mediaFilter, overdueOnly, server.now]);
  const visibleGroups: GQueueGroup[] = React.useMemo(() => {
    if (!groups) return [];
    const ids = new Set(rows.map((r) => r.variant.id));
    return groups.map((g) => ({ ...g, variants: g.variants.filter((v) => ids.has(v.id)) })).filter((g) => g.variants.length > 0);
  }, [groups, rows]);
  const queueStats = React.useMemo(() => {
    const nowMs = Date.parse(server.now) || Date.now();
    let overdue = 0;
    let blocked = 0;
    for (const { variant } of rows) {
      const at = variant.effectiveScheduledAt ? Date.parse(variant.effectiveScheduledAt) : NaN;
      if (Number.isFinite(at) && at < nowMs) overdue++;
      const rev = variant.currentRevision;
      const issues = checkLimits(networkOf(variant), { content: plainText(rev?.content ?? variant.content), title: rev?.title, media: (rev?.media ?? variant.media).map(toPreviewMedia) }, variant.format);
      if (issues.some((i) => i.level === "error") || variant.needsHuman) blocked++;
    }
    return { posts: visibleGroups.length, variants: rows.length, overdue, blocked };
  }, [rows, visibleGroups.length, server.now]);

  const load = React.useCallback(
    async (keepIndex?: number) => {
      try {
        const q = await fetchReviewQueue(projectId, { accountId, topicId });
        setGroups(q.groups);
        setTotal(q.total);
        setError(null);
        const flat = q.groups.flatMap((g) => g.variants);
        const wanted = linkedId.current;
        linkedId.current = null;
        if (wanted !== null && !flat.some((v) => v.id === wanted)) {
          // The link is about a variant that is no longer waiting (decided, or filtered out): show it itself.
          const found = await fetchVariantFull(wanted).catch(() => null);
          if (found) {
            const revision = urlId("revision");
            window.location.replace(`${routes.publication(projectId, found.publicationId, wanted)}${revision ? `/revision/${revision}` : ""}?from=review`);
            return;
          }
        }
        setSelectedId((cur) => {
          if (keepIndex !== undefined) return flat[Math.min(keepIndex, flat.length - 1)]?.id ?? null;
          return flat.some((v) => v.id === cur) ? cur : flat[0]?.id ?? null;
        });
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [projectId, accountId, topicId],
  );

  React.useEffect(() => {
    void load();
  }, [load]);

  // Edit, revision and picture ids belong to one variant.
  const paramsOf = React.useRef(selectedId);
  React.useEffect(() => {
    if (paramsOf.current !== null && paramsOf.current !== selectedId) {
      setUrlModels({ note: null });
      setUrlParams({ base: null, image: null });
    }
    paramsOf.current = selectedId;
  }, [selectedId]);

  // The address always names what is on screen, so it can be sent to someone.
  const shown = (groups ?? []).flatMap((g) => g.variants).find((v) => v.id === selectedId);
  const outdated = shown && shown.id === linked.variant && linked.revision !== null && linked.revision !== shown.currentRevisionId ? linked.revision : null;
  React.useEffect(() => {
    if (!groups) return;
    setUrlParams({
      account: accountId,
      topic: topicId,
      media: mediaFilter || null,
      lang: langFilter || null,
      overdue: overdueOnly ? "1" : null,
      panel: null,
    });
    setUrlModels({
      publication: shown?.publicationId,
      account: shown?.accountId,
      variant: shown?.id,
      revision: outdated ?? shown?.currentRevisionId,
    });
  }, [groups, accountId, topicId, mediaFilter, langFilter, overdueOnly, shown?.id, shown?.currentRevisionId, outdated]);

  // New submissions / decisions from elsewhere: refresh the queue (selection is kept if it's still there).
  useLiveRefresh(() => void load());

  React.useEffect(() => {
    fetchProjectRefs(projectId)
      .then((r) => {
        setAccounts(r.accounts);
        setTopics(r.topics);
      })
      .catch(() => undefined);
    fetchWorkers()
      .then((ws) => setWorkerNames(Object.fromEntries(ws.map((w) => [w.id, w.name]))))
      .catch(() => undefined);
  }, [projectId]);

  const scrolled = React.useRef(false);
  React.useEffect(() => {
    if (scrolled.current || !rows.length) return;
    scrolled.current = true;
    listRef.current?.querySelector<HTMLElement>(`[data-variant="${selectedId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [rows, selectedId]);

  const index = rows.findIndex((r) => r.variant.id === selectedId);
  const selected = index >= 0 ? rows[index] : null;

  const select = React.useCallback(
    (i: number) => {
      const r = rows[i];
      if (!r) return;
      setSelectedId(r.variant.id);
      listRef.current?.querySelector<HTMLElement>(`[data-variant="${r.variant.id}"]`)?.scrollIntoView({ block: "nearest" });
    },
    [rows],
  );

  // → / ↓ / J next, ← / ↑ / K previous, Enter opens the editor. A / R come from ApprovalBar.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector("[role=dialog]")) return;
      // Enter and the arrows on an agent's question belong to the question, not to the queue.
      if (t?.closest("[data-questions]")) return;
      const key = e.key.toLowerCase();
      const next = key === "arrowright" || key === "arrowdown" || key === "j" || key === "о";
      const prev = key === "arrowleft" || key === "arrowup" || key === "k" || key === "л";
      if (next) {
        e.preventDefault();
        select(Math.min(index + 1, rows.length - 1));
      } else if (prev) {
        e.preventDefault();
        select(Math.max(index - 1, 0));
      } else if (key === "enter" && selected) {
        e.preventDefault();
        window.location.assign(editorHref(projectId, selected.variant));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, rows.length, select, selected, projectId]);

  /** Decision → reload queue, keep the cursor position (= next variant), refresh shell counters. */
  const decide = async (fn: () => Promise<unknown>, success: string) => {
    const at = index;
    try {
      await fn();
    } catch (e) {
      if (errorCode(e) === "CONFLICT") {
        toast.error(CONFLICT_MESSAGE);
        await load();
        reloadShell();
        throw new Error(CONFLICT_MESSAGE);
      }
      // The variant may have been decided elsewhere: refresh so the queue is honest.
      void load();
      throw new Error(errorMessage(e));
    }
    toast.success(success);
    await load(at);
    reloadShell();
  };

  const filters = (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect aria-label="Площадка" value={accountId ?? ""} onChange={(e) => setAccountId(e.target.value ? e.target.value : null)}>
        <option value="">Все площадки</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} · {networkMeta(a.socialNetwork).label}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label="Тема" value={topicId ?? ""} onChange={(e) => setTopicId(e.target.value ? e.target.value : null)}>
        <option value="">Все темы</option>
        {topics.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </NativeSelect>
      {languages.length > 0 && (
        <NativeSelect aria-label="Язык" value={langFilter} onChange={(e) => setLangFilter(e.target.value)}>
          <option value="">Все языки</option>
          {languages.map((l) => (
            <option key={l} value={l}>{l}</option>
          ))}
        </NativeSelect>
      )}
      <NativeSelect aria-label="Медиа" value={mediaFilter} onChange={(e) => setMediaFilter(e.target.value as "" | "text" | "image" | "video")}>
        <option value="">Любой формат</option>
        <option value="text">Только текст</option>
        <option value="image">С картинками</option>
        <option value="video">С видео</option>
      </NativeSelect>
      <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs">
        <input type="checkbox" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} />
        Просроченные
      </label>
      <span className="text-sm text-muted-foreground">
        {groups
          ? `Постов: ${queueStats.posts} · Вариантов: ${queueStats.variants} из ${total}` +
            (queueStats.overdue ? ` · Просрочено: ${queueStats.overdue}` : "") +
            (queueStats.blocked ? ` · Заблокировано: ${queueStats.blocked}` : "")
          : ""}
      </span>
      <span className="ml-auto hidden text-xs text-muted-foreground md:inline">
        <kbd className="rounded border px-1">A</kbd> утвердить · <kbd className="rounded border px-1">R</kbd> на доработку ·{" "}
        <kbd className="rounded border px-1">→</kbd> следующий · <kbd className="rounded border px-1">Enter</kbd> открыть
      </span>
    </div>
  );

  if (error && !groups) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!groups) return <LoadingState label="Загружаем очередь…" />;

  return (
    <div className="space-y-4">
      <ProjectQuestions projectId={projectId} />
      {filters}
      {rows.length === 0 ? (
        <EmptyState title={accountId || topicId || mediaFilter || langFilter || overdueOnly ? "По этим фильтрам ничего не ждёт решения" : "Всё согласовано"}>
          {accountId || topicId || mediaFilter || langFilter || overdueOnly ? "Сбросьте фильтры, чтобы увидеть всю очередь." : "Новые варианты появятся здесь, когда агент отправит их на согласование."}
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <ol ref={listRef} aria-label="Ждут согласования" className="space-y-4">
            {visibleGroups.map((g) => (
              <li key={g.publication.id} className="overflow-hidden rounded-xl border bg-card">
                <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2">
                  <a href={g.variants[0] ? editorHref(projectId, g.variants[0]) : routes.publication(projectId, g.publication.id)} className="font-medium hover:underline">
                    {g.publication.name}
                  </a>
                  {g.publication.topic && (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: g.publication.topic.color ?? "#94a3b8" }} />
                      {g.publication.topic.name}
                    </span>
                  )}
                  <span className="ml-auto text-xs text-muted-foreground">#{shortId(g.publication.id)}</span>
                </div>
                <ul>
                  {g.variants.map((v) => (
                    <QueueRow
                      key={v.id}
                      variant={v}
                      topic={g.publication.topic}
                      selected={v.id === selectedId}
                      now={server.now}
                      workerNames={workerNames}
                      onSelect={() => setSelectedId(v.id)}
                      onEdits={() => window.location.assign(`${editorHref(projectId, v)}&video=1`)}
                      href={editorHref(projectId, v)}
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          {selected && (
            <div className="lg:sticky lg:top-0 lg:self-start">
              <QuickReview
                key={selected.variant.id}
                outdated={outdated !== null}
                row={selected}
                projectId={projectId}
                mode={mode}
                setMode={setMode}
                position={`${index + 1} из ${rows.length}`}
                decide={decide}
                userNames={userNames}
                workerNames={workerNames}
                onReloadQueue={load}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function editorHref(projectId: string, v: GVariant): string {
  return `${routes.publication(projectId, v.publicationId, v.id)}?from=review`;
}

function QueueRow({
  variant,
  topic,
  selected,
  now,
  workerNames,
  onSelect,
  onEdits,
  href,
}: {
  variant: GVariant;
  topic: GTopic | null;
  selected: boolean;
  now: string;
  workerNames: Record<string, string>;
  onSelect: () => void;
  /** Video variants: open the video review with its edits. */
  onEdits: () => void;
  href: string;
}) {
  const network = networkOf(variant);
  const rev = variant.currentRevision;
  const media = rev?.media ?? variant.media;
  const text = plainText(rev?.content ?? variant.content);
  const issues = checkLimits(network, { content: text, title: rev?.title, media: media.map(toPreviewMedia) }, variant.format);
  const errors = issues.filter((i) => i.level === "error").length;
  const author =
    rev?.authorType === "agent"
      ? (rev.authorWorkerId !== null && workerNames[rev.authorWorkerId]) || "агент"
      : rev?.authorType === "user"
        ? "человек"
        : "система";
  const AuthorIcon = rev?.authorType === "agent" ? Bot : User;

  return (
    <li data-variant={variant.id} className="border-b last:border-b-0">
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        className={cn(
          "flex cursor-pointer items-center gap-3 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selected ? "bg-primary/5 ring-1 ring-inset ring-primary" : "hover:bg-accent/50",
        )}
      >
        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-md border bg-muted">
          {media[0] ? (
            <MediaThumb media={toPreviewMedia(media[0])} showPlay={false} zoomable={false} className="h-full w-full" />
          ) : (
            <p className="line-clamp-4 p-1 text-[8px] leading-tight text-muted-foreground">{text}</p>
          )}
          <NetworkIcon network={network} url={variant.account?.url} size="xs" className="absolute bottom-0.5 right-0.5 rounded-full ring-1 ring-white" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="font-medium">{variant.account?.name ?? networkMeta(network).label}</span>
            <FormatBadge network={network} format={variant.format} size="xs" />
            {topic && <span className="text-xs text-muted-foreground">{topic.name}</span>}
            {errors > 0 && (
              <span className="rounded bg-red-50 dark:bg-red-950/40 px-1 text-[11px] text-red-700 dark:text-red-300" title={issues.map((i) => i.message).join("\n")}>
                ⚠ лимиты
              </span>
            )}
          </div>
          <p className="truncate text-xs text-muted-foreground">{rev?.title || text.slice(0, 140) || "Без текста"}</p>
          <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
            <span>ревизия {variant.currentRevisionNumber ?? "—"}</span>
            <span className="inline-flex items-center gap-0.5">
              <AuthorIcon className="h-3 w-3" aria-hidden />
              {author}
            </span>
            <span title={formatLongDateTime(variant.waitingSince)}>ждёт {formatAgo(variant.waitingSince, now).replace(" назад", "")}</span>
          </div>
        </div>
        {hasVideoNow(variant) && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEdits();
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs hover:bg-accent"
            title="Проверить видео и добавить правки"
          >
            <PencilLine className="h-3.5 w-3.5" aria-hidden />
            Правки
          </button>
        )}
        <a
          href={href}
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          title="Открыть в редакторе"
          aria-label="Открыть в редакторе"
        >
          <ExternalLink className="h-4 w-4" />
        </a>
      </div>
    </li>
  );
}

function QuickReview({
  outdated,
  row,
  projectId,
  mode,
  setMode,
  position,
  decide,
  userNames,
  workerNames,
  onReloadQueue,
}: {
  /** The link names an older version than the one shown. */
  outdated: boolean;
  row: Row;
  projectId: string;
  mode: PreviewMode;
  setMode: (m: PreviewMode) => void;
  position: string;
  decide: (fn: () => Promise<unknown>, success: string) => Promise<void>;
  userNames: Record<string, string>;
  workerNames: Record<string, string>;
  onReloadQueue: () => Promise<void>;
}) {
  const reloadShell = useReloadShell();
  const v = row.variant;
  const network = networkOf(v);
  const name = v.account?.name ?? networkMeta(network).label;
  const rev = v.currentRevision;
  const mediaById = Object.fromEntries([...(rev?.media ?? []), ...v.media].map((m) => [m.id, m]));
  const mediaIds = rev?.mediaIds ?? v.mediaIds;
  const withMedia = hasMediaNow(v);

  // Load notes for the preview and approval bar, and keep them current.
  const [full, setFull] = React.useState<GVariantFull | null>(null);
  const loadFull = React.useCallback(async () => {
    try {
      setFull(await fetchVariantFull(v.id));
    } catch {
      setFull(null);
    }
  }, [v.id]);
  React.useEffect(() => {
    if (withMedia) void loadFull();
  }, [withMedia, loadFull, v.currentRevisionId]);
  useLiveRefresh(() => void loadFull(), withMedia);
  const openNotes = (full?.videoNotes ?? []).filter((n) => n.status === "open").length;
  const publicationViewerCtx = React.useMemo(
    () => ({
      projectId,
      publicationId: v.publicationId,
      variantId: v.id,
      status: full?.status ?? v.status,
      editorHref: editorHref(projectId, v),
      editorLabel: "Перейти в редактор",
      onMutated: async () => {
        await loadFull();
        await onReloadQueue();
        reloadShell();
      },
      userNames,
      workerNames,
    }),
    [projectId, v, full?.status, loadFull, onReloadQueue, reloadShell, userNames, workerNames],
  );

  return (
    <section aria-label={`Предпросмотр: ${name}`} className="overflow-clip rounded-xl border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
        <NetworkIcon network={network} url={v.account?.url} size="sm" decorative />
        <span className="font-medium">{name}</span>
        <FormatBadge network={network} format={v.format} />
        <span className="truncate text-muted-foreground">· {row.group.publication.name}</span>
        <span className="ml-auto text-xs text-muted-foreground">{position}</span>
        <ShareButton
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          iconOnly
          url={() => publicationShareUrl(window.location.origin, projectId, v.publicationId, v.id)}
          title={row.group.publication.name}
        />
        <a href={editorHref(projectId, v)} className="inline-flex h-7 items-center gap-1 rounded-md border bg-card px-2 text-xs font-medium hover:bg-accent">
          Редактировать <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </div>
      {outdated && <OutdatedLink href={routes.history(projectId, v.publicationId, v.id)} number={v.currentRevisionNumber} />}
      <div className="max-h-[calc(100vh-260px)] overflow-auto bg-muted/30 p-3">
        <MediaPublicationContext.Provider value={publicationViewerCtx}>
          <VideoEditsContext.Provider
            value={{
              onEdits: (mediaId) => window.location.assign(`${editorHref(projectId, v)}&video=1${mediaId ? `&media=${encodeURIComponent(mediaId)}` : ""}`),
              openCount: openNotes,
            }}
          >
            <PostPreviewPanel
              network={network}
              format={v.format}
              content={rev?.content ?? v.content}
              title={rev?.title}
              media={previewMediaList(mediaIds, mediaById)}
              account={previewAccount(v.account, name)}
              date={v.effectiveScheduledAt}
              mode={mode}
              onModeChange={setMode}
            />
          </VideoEditsContext.Provider>
        </MediaPublicationContext.Provider>
      </div>
      <ApprovalBar
        key={`${v.id}-${v.currentRevisionId}`}
        variant={{
          id: v.id,
          status: v.status,
          currentRevisionId: v.currentRevisionId,
          currentRevisionNumber: v.currentRevisionNumber,
          scheduledAt: v.effectiveScheduledAt,
          publishMode: v.publishMode,
        }}
        networkLabel={name}
        hotkeys
        openNotes={openNotes}
        peerPlatforms={new Set([...(full?.videoPeers ?? []), ...(full?.imagePeers ?? [])].map((p) => p.variantId)).size}
        onApprove={async ({ variantId, expectedRevisionId }) => {
          await decide(() => mutations.approve(variantId, expectedRevisionId), `${name}: утверждено`);
          const publication = await fetchPublication(v.publicationId).catch(() => null);
          const prototype = publication?.prototype;
          const formats = publication?.formatPlan;
          if ((formats?.canFill && formats.missing.length) || (prototype?.approved && prototype.waitingAccountIds.length)) {
            window.location.assign(editorHref(projectId, v));
          }
        }}
        projectId={projectId}
        onRequestChanges={({ variantId, comment, chunks, allPlatforms }) => decide(() => mutations.requestChanges(variantId, comment, chunks, allPlatforms), `${name}: отправлено на доработку`)}
        onReject={({ variantId, comment, redo }) =>
          decide(() => mutations.reject(variantId, comment, redo), redo ? `${name}: отклонено, агент сделает заново` : `${name}: отклонено`)
        }
      />
    </section>
  );
}
