/*
 * Screen 8 «Редактор публикации» (UI-v2 §8): variant tabs, editor on the left, mandatory preview on
 * the right (with «Обсуждение» and «История» tabs), ApprovalBar for the active variant at the bottom.
 */
import { PrototypeNext } from "./PrototypeNext";
import { audienceGroups } from "@/v2/postTypes";
import { useLiveRefresh } from "@/lib/live";
import * as React from "react";
import { ArrowLeft, CalendarClock, Clapperboard, History as HistoryIcon, Loader2, MessageSquare, Plus, Eye, Image as ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ApprovalBar,
  FormatBadge,
  MediaPublicationContext,
  NetworkIcon,
  PostPreviewPanel,
  ShareButton,
  VariantStatusBadge,
  VideoEditsContext,
  type MediaViewerPublicationContext,
} from "@/components/v2";
import { navigate } from "@/lib/navigation";
import { formatAgo, formatLongDateTime, shortId } from "@/v2/format";
import { networkMeta, languageLabel } from "@/v2/networks";
import { routes } from "@/v2/routes";
import { setUrlModels, setUrlParams } from "@/v2/url";
import { publicationShareUrl } from "@/v2/share";
import { OutdatedLink } from "./OutdatedLink";
import { ACTOR_LABELS } from "@/v2/statuses";
import type { PreviewMode } from "@/v2/types";
import type { V2ServerProps } from "@/v2/V2Page";
import {
  CONFLICT_MESSAGE,
  errorCode,
  errorMessage,
  fetchProjectRefs,
  fetchPublication,
  fetchReviewQueue,
  fetchWorkers,
  fromLocalInput,
  mutations,
  idParam,
  toLocalInput,
  type GAccount,
  type GMedia,
  type GPublication,
  type GRevision,
  type GTopic,
  type GVariantFull,
  type GAdaptPlan,
} from "./api";
import { ContentEditor, type DraftContent } from "./ContentEditor";
import { G2Page, useReloadShell } from "./G2Page";
import { HistoryPanel } from "./HistoryPanel";
import { StatsPanel } from "./StatsPanel";
import { DiscussionPanel, PublishResult, ScheduledBanner, SchedulePassedNote } from "./Panels";
import { ErrorState, LoadingState, NativeSelect, Segmented, networkOf, previewAccount, previewMediaList } from "./ui";
import { hasVideo, VideoReview } from "./video/VideoReview";
import { VIDEO_FIRST } from "./video/platform";
import { FormatPicker, ReadinessPanel } from "./FormatPanel";
import { FORMAT_META, formatLabel, formatsOfNetwork, type VariantFormat } from "@/v2/formats";
import { AgentWorkBanner } from "@/v2/g3/TaskProgress";
import { hasImages, ImageReview } from "./video/ImageReview";
import { defaultBuildDraft, sameBuildDraft, VideoBuildPanel, type VideoBuildDraft } from "./VideoBuildPanel";
import { PostProgressPanel } from "./PostProgressPanel";

// ---- drafts ------------------------------------------------------------------------------

interface Draft {
  baseRevisionId: string | null;
  base: DraftContent;
  value: DraftContent;
  baseBuild: VideoBuildDraft;
  build: VideoBuildDraft;
}

const EDITABLE = new Set(["draft", "generating", "pending_review", "changes_requested", "approved"]);

function baseOf(v: GVariantFull): DraftContent {
  const r = v.currentRevision;
  return r ? { title: r.title ?? "", content: r.content, mediaIds: [...r.mediaIds] } : { title: "", content: v.content, mediaIds: [...v.mediaIds] };
}

function sameContent(a: DraftContent, b: DraftContent): boolean {
  return a.title === b.title && a.content === b.content && a.mediaIds.join(",") === b.mediaIds.join(",");
}

function isContentDirty(d: Draft | undefined): boolean {
  return !!d && !sameContent(d.base, d.value);
}

function isDirty(d: Draft | undefined): boolean {
  return !!d && (!sameContent(d.base, d.value) || !sameBuildDraft(d.baseBuild, d.build));
}

function freshDraft(v: GVariantFull): Draft {
  const base = baseOf(v);
  const baseBuild = defaultBuildDraft(v.format);
  return { baseRevisionId: v.currentRevisionId, base, value: base, baseBuild, build: baseBuild };
}

function syncDrafts(prev: Record<string, Draft>, pub: GPublication, force?: string): Record<string, Draft> {
  const next: Record<string, Draft> = {};
  for (const v of pub.variants) {
    const old = prev[v.id];
    if (!old || v.id === force || !isDirty(old)) next[v.id] = freshDraft(v);
    // Keep the human's unsaved edit; the base stays old so the «новая ревизия» warning can show.
    else next[v.id] = old;
  }
  return next;
}

function collectMedia(pub: GPublication): Record<string, GMedia> {
  const map: Record<string, GMedia> = {};
  for (const v of pub.variants) {
    for (const m of v.media) map[m.id] = m;
    for (const r of v.revisions) for (const m of r.media) map[m.id] = m;
    if (v.currentRevision) for (const m of v.currentRevision.media) map[m.id] = m;
  }
  return map;
}

/** `tab` is null while nobody picked one (the editor chooses by itself). */
function setUrlVariant(variantId: string, tab: RightTab | null) {
  const video = tab === "video";
  setUrlModels({ variant: variantId });
  setUrlParams({ video: video ? 1 : null, tab: video ? null : tab, ...(video ? {} : { t: null }) });
}

// ---- page --------------------------------------------------------------------------------

export function PublicationEditorPage({ server }: { server: V2ServerProps }) {
  const publicationId = idParam(server.params.publicationId);
  const projectId = server.projectId ?? "";
  return (
    <G2Page server={server} section="review" padded={false} title="Редактор публикации">
      {publicationId ? (
        <PublicationEditor server={server} projectId={projectId} publicationId={publicationId} />
      ) : (
        <ErrorState message="Публикация не найдена" />
      )}
    </G2Page>
  );
}

const RIGHT_TABS = ["preview", "discussion", "history", "video", "images"] as const;
type RightTab = (typeof RIGHT_TABS)[number];

function PublicationEditor({ server, projectId, publicationId }: { server: V2ServerProps; projectId: string; publicationId: string }) {
  const reloadShell = useReloadShell();
  const fromReview = server.query.from === "review";
  const [pub, setPub] = React.useState<GPublication | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloading, setReloading] = React.useState(false);
  const [accounts, setAccounts] = React.useState<GAccount[]>([]);
  const [topics, setTopics] = React.useState<GTopic[]>([]);
  const [workerNames, setWorkerNames] = React.useState<Record<string, string>>({});
  const [activeId, setActiveId] = React.useState<string | null>(idParam(server.query.variant));
  const [drafts, setDrafts] = React.useState<Record<string, Draft>>({});
  const [knownMedia, setKnownMedia] = React.useState<Record<string, GMedia>>({});
  const [rightTab, setRightTabState] = React.useState<RightTab>(
    server.query.video === "1" ? "video" : (RIGHT_TABS.find((t) => t === server.query.tab) ?? "preview"),
  );
  /** The human picked a tab (or the link did): don't switch to «Видео» on their behalf. */
  const tabChosen = React.useRef(server.query.video != null || server.query.tab != null);
  const setRightTab = React.useCallback((t: RightTab) => {
    tabChosen.current = true;
    setRightTabState(t);
  }, []);
  const initialTime = React.useMemo(() => {
    const t = Number(Array.isArray(server.query.t) ? server.query.t[0] : server.query.t);
    return Number.isFinite(t) && t >= 0 ? t : null;
  }, [server.query.t]);
  const [mode, setMode] = React.useState<PreviewMode>("mobile");
  const [addOpen, setAddOpen] = React.useState(false);

  const userNames = React.useMemo<Record<string, string>>(() => {
    const id = Number(server.user.id);
    return Number.isFinite(id) ? { [id]: server.user.name || server.user.email || "Вы" } : {};
  }, [server.user]);

  const load = React.useCallback(
    async (opts?: { forceVariant?: string; select?: string; silent?: boolean }) => {
      if (!opts?.silent) setReloading(true);
      try {
        const p = await fetchPublication(publicationId);
        setPub(p);
        setLoadError(null);
        setDrafts((prev) => syncDrafts(prev, p, opts?.forceVariant));
        setKnownMedia((prev) => ({ ...prev, ...collectMedia(p) }));
        setActiveId((cur) => {
          const want = opts?.select ?? cur;
          const found = p.variants.find((v) => v.id === want) ?? p.variants[0];
          return found ? found.id : null;
        });
      } catch (e) {
        if (!opts?.silent) setLoadError(errorMessage(e));
      } finally {
        if (!opts?.silent) setReloading(false);
      }
    },
    [publicationId],
  );

  // Agent revisions, publish results, other reviewers: pull them in. Unsaved edits survive
  // (syncDrafts keeps dirty drafts and shows the «новая ревизия» warning).
  useLiveRefresh(() => void load({ silent: true }));

  React.useEffect(() => {
    void load();
    fetchProjectRefs(projectId)
      .then((r) => {
        setAccounts(r.accounts);
        setTopics(r.topics);
      })
      .catch(() => undefined);
    fetchWorkers()
      .then((ws) => setWorkerNames(Object.fromEntries(ws.map((w) => [w.id, w.name]))))
      .catch(() => undefined);
  }, [load, projectId]);

  // Edit, revision and picture ids belong to one variant.
  const paramsOf = React.useRef(activeId);
  React.useEffect(() => {
    if (paramsOf.current !== null && paramsOf.current !== activeId) {
      setUrlModels({ note: null });
      setUrlParams({ base: null, image: null });
    }
    paramsOf.current = activeId;
  }, [activeId]);

  React.useEffect(() => {
    if (activeId !== null) setUrlVariant(activeId, tabChosen.current ? rightTab : null);
  }, [activeId, rightTab]);

  // The address names the platform and the version too. «Видео» and «История» put the version they show there themselves.
  const [linked] = React.useState(() => ({ variant: idParam(server.query.variant), revision: idParam(server.query.revision) }));
  const shown = pub?.variants.find((v) => v.id === activeId);
  const outdated = shown && shown.id === linked.variant && linked.revision !== null && linked.revision !== shown.currentRevisionId ? linked.revision : null;
  React.useEffect(() => {
    if (!shown) return;
    setUrlModels({ publication: publicationId, account: shown.accountId, variant: shown.id });
  }, [publicationId, shown?.id]);
  React.useEffect(() => {
    // A variant without a video shows the preview even while «Видео» stays selected.
    const ownsRevision = rightTab === "history" || (rightTab === "video" && !!shown && hasVideo(shown));
    if (shown && !ownsRevision) setUrlModels({ revision: outdated ?? shown.currentRevisionId });
  }, [shown?.id, shown?.currentRevisionId, outdated, rightTab]);

  // Warn before leaving with unsaved edits.
  const anyDirty = Object.values(drafts).some(isDirty);
  React.useEffect(() => {
    if (!anyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [anyDirty]);

  if (loadError && !pub) return <ErrorState message={loadError} onRetry={() => void load()} />;
  if (!pub) return <LoadingState label="Загружаем публикацию…" />;

  const variant = pub.variants.find((v) => v.id === activeId) ?? pub.variants[0] ?? null;
  const availableFormats = Object.fromEntries(accounts.map((account) => [
    account.id,
    formatsOfNetwork(account.socialNetwork, account.formats).filter((format) =>
      !pub.variants.some((v) => v.accountId === account.id && v.format === format && v.status !== "cancelled"),
    ),
  ]));
  const freeAccounts = accounts.filter((account) => availableFormats[account.id].length > 0);
  const formatPlan = pub.formatPlan;

  /** After a decision from the queue, open the next waiting variant (UI-v2 §7). */
  const goNextInQueue = async (decidedId: string) => {
    try {
      const q = await fetchReviewQueue(projectId, {});
      const next = q.groups.flatMap((g) => g.variants).find((v) => v.id !== decidedId);
      if (!next) {
        toast.success("Очередь согласования пуста");
        return;
      }
      if (next.publicationId === publicationId) {
        setActiveId(next.id);
        setRightTab("preview");
      } else if (!anyDirtyExcept(decidedId)) {
        navigate(`${routes.publication(projectId, next.publicationId, next.id)}?from=review`);
      }
    } catch {
      // the queue is a convenience; the decision itself succeeded
    }
  };
  const anyDirtyExcept = (id: string) => Object.entries(drafts).some(([k, d]) => k !== id && isDirty(d));

  /** Run a mutation, then refetch the publication and the shell counters. */
  const act = async (fn: () => Promise<unknown>, opts?: { forceVariant?: string; select?: string; success?: string; decided?: string }) => {
    try {
      await fn();
    } catch (e) {
      if (errorCode(e) === "CONFLICT") {
        toast.error(CONFLICT_MESSAGE);
        await load();
        reloadShell();
        throw new Error(CONFLICT_MESSAGE);
      }
      throw new Error(errorMessage(e));
    }
    await load({ forceVariant: opts?.forceVariant, select: opts?.select });
    reloadShell();
    if (opts?.success) toast.success(opts.success);
    if (fromReview && opts?.decided) {
      const updated = await fetchPublication(publicationId);
      if (updated.formatPlan?.canFill && updated.formatPlan.missing.length) return;
      const prototype = updated.prototype;
      if (!prototype?.approved || !prototype.waitingAccountIds.length) await goNextInQueue(opts.decided);
    }
  };

  const label = (v: GVariantFull) => v.account?.name ?? networkMeta(networkOf(v)).label;
  const mediaById = knownMedia;

  return (
    <div className="flex min-h-full flex-col">
      {/* header */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-card px-4 py-2">
        <a
          href={fromReview ? routes.review(projectId) : routes.content(projectId)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          {fromReview ? "Очередь согласования" : "Контент"}
        </a>
        <h1 className="text-base font-semibold">
          Публикация #{shortId(pub.id)} · {pub.name}
        </h1>
        {variant && variant.format !== "post" && (
          // What the open variant is: «это шортс, а не пост».
          <FormatBadge network={networkOf(variant)} format={variant.format} className="text-sm" />
        )}
        {topics.length > 0 ? (
          <label className="inline-flex items-center gap-1.5 rounded-full border bg-background px-2 py-0.5 text-xs">
            <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: pub.topic?.color ?? "#94a3b8" }} />
            <span className="sr-only">Тема (рубрика)</span>
            <select
              aria-label="Тема (рубрика)"
              value={pub.topicId ?? ""}
              onChange={(e) => {
                const next = e.target.value || null;
                void act(() => mutations.updatePublicationTopic(pub.id, next), { success: "Тема обновлена" });
              }}
              className="bg-transparent text-xs focus:outline-none"
            >
              <option value="">Без темы</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        ) : pub.topic ? (
          <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
            <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: pub.topic.color ?? "#94a3b8" }} />
            {pub.topic.name}
          </span>
        ) : null}
        {reloading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Обновляем" />}
        <div className="ml-auto flex items-center gap-2">
          <ShareButton
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground hover:text-foreground"
            url={() => publicationShareUrl(window.location.origin, projectId, pub.id, variant?.id ?? null)}
            title={pub.name}
          />
          {variant && (
            <a
              href={routes.history(projectId, pub.id, variant.id)}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <HistoryIcon className="h-3.5 w-3.5" aria-hidden />
              История на весь экран
            </a>
          )}
        </div>
      </div>

      {variant && outdated !== null && <OutdatedLink href={routes.history(projectId, pub.id, variant.id)} number={variant.currentRevisionNumber} />}

      {/* variant tabs */}
      <div role="tablist" aria-label="Площадки" className="flex flex-wrap items-center gap-1.5 border-b bg-card px-4 py-2">
        {pub.variants.map((v) => {
          const active = v.id === variant?.id;
          return (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveId(v.id)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
              )}
            >
              <NetworkIcon network={networkOf(v)} url={v.account?.url} size="xs" decorative className="rounded-full" />
              <span className="max-w-[160px] truncate">{label(v)}</span>
              <FormatBadge network={networkOf(v)} format={v.format} size="xs" />
              <VariantStatusBadge status={v.status} publishMode={v.publishMode} size="sm" iconOnly />
              {isDirty(drafts[v.id]) && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="Есть несохранённая правка" />}
            </button>
          );
        })}
        <Button variant="ghost" size="sm" className="h-8 rounded-full" onClick={() => setAddOpen(true)} disabled={freeAccounts.length === 0} title={freeAccounts.length === 0 ? "Все доступные форматы площадок уже добавлены" : undefined}>
          <Plus aria-hidden />
          Площадка
        </Button>
      </div>

      <PrototypeNext publication={pub} accounts={accounts} onStart={(run) => act(run, { success: "Задание создано" })} />

      {!variant ? (
        <div className="p-6 text-sm text-muted-foreground">В публикации нет вариантов. Добавьте площадку.</div>
      ) : (
        <VariantWorkspace
          key={variant.id}
          pub={pub}
          variant={variant}
          projectId={projectId}
          draft={drafts[variant.id]}
          setDraft={(value) => setDrafts((d) => ({ ...d, [variant.id]: { ...(d[variant.id] ?? freshDraft(variant)), value } }))}
          setBuildDraft={(build) => setDrafts((d) => ({ ...d, [variant.id]: { ...(d[variant.id] ?? freshDraft(variant)), build } }))}
          restoreBuildDraft={(value, build) => setDrafts((d) => ({ ...d, [variant.id]: { ...(d[variant.id] ?? freshDraft(variant)), value, build } }))}
          onOpenVariant={setActiveId}
          discardDraft={() => setDrafts((d) => ({ ...d, [variant.id]: freshDraft(variant) }))}
          otherVariants={pub.variants.filter((v) => v.id !== variant.id)}
          drafts={drafts}
          labelOf={label}
          mediaById={mediaById}
          onKnownMedia={(list) => setKnownMedia((m) => ({ ...m, ...Object.fromEntries(list.map((x) => [x.id, x])) }))}
          rightTab={rightTab}
          setRightTab={setRightTab}
          initialTime={initialTime}
          reload={() => load({ silent: true })}
          // Shorts / TikTok / Reels: the post is the video — open its review first (unless a tab was picked).
          autoVideo={() => {
            if (!tabChosen.current) setRightTabState("video");
          }}
          mode={mode}
          setMode={setMode}
          userNames={userNames}
          workerNames={workerNames}
          fromReview={fromReview}
          act={act}
        />
      )}

      {formatPlan && formatPlan.missing.length > 0 && (
        <FillFormats
          plan={formatPlan}
          accounts={accounts}
          onFill={async () => {
            let count = 0;
            await act(async () => { count = await mutations.fillFormats(pub.id); });
            toast.success(`Добавлено вариантов: ${count}`);
          }}
        />
      )}

      <PostProgressPanel pub={pub} accounts={accounts} onSelectVariant={setActiveId} />

      {addOpen && <AddVariantDialog
        open
        onOpenChange={setAddOpen}
        accounts={freeAccounts}
        availableFormats={availableFormats}
        targets={formatPlan?.targets ?? []}
        sourceVariantId={variant && !["cancelled", "rejected"].includes(variant.status) ? variant.id : undefined}
        hasAliveVariant={pub.variants.some((v) => !["cancelled", "rejected"].includes(v.status) && !!v.currentRevisionId)}
        sourceRevisionId={variant?.currentRevisionId}
        sourceDirty={!!variant && isDirty(drafts[variant.id])}
        initial={variant ? drafts[variant.id]?.value ?? baseOf(variant) : { title: "", content: "", mediaIds: [] }}
        initialFormat={variant?.format ?? "post"}
        sourceLanguage={variant?.account?.language ?? null}
        publicationId={pub.id}
        mediaById={mediaById}
        onAdapt={async (input) => {
          let newId = "";
          await act(
            async () => {
              const r = await mutations.adaptVariant({ publicationId: pub.id, ...input });
              newId = r.variant.id;
            },
            { success: "Площадка добавлена, адаптация отправлена агенту" },
          );
          if (newId) setActiveId(newId);
        }}
        onAdd={async (input) => {
          let newId = "";
          await act(
            async () => {
              const r = await mutations.addVariant({ publicationId: pub.id, ...input });
              newId = r.id;
            },
            { success: "Площадка добавлена" },
          );
          if (newId) setActiveId(newId);
        }}
      />}
    </div>
  );
}

function FillFormats({ plan, accounts, onFill }: {
  plan: NonNullable<GPublication["formatPlan"]>;
  accounts: GAccount[];
  onFill: () => Promise<void>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const byAccount = new Map(accounts.map((account) => [account.id, account]));
  return (
    <section className="mt-auto space-y-2 border-t bg-card px-4 py-3" aria-label="Форматы темы">
      <p className="text-sm font-medium">Тема «{plan.name}»</p>
      <ul className="flex flex-wrap gap-1.5">
        {plan.missing.map(({ accountId, format }) => {
          const account = byAccount.get(accountId);
          if (!account) return null;
          return (
            <li key={`${accountId}:${format}`} className="rounded-full border px-2 py-0.5 text-xs">
              {account.name} · {formatLabel(account.socialNetwork, format)}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy || !plan.canFill} onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await onFill();
          } catch (e) {
            setError(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          Заполнить все форматы ({plan.missing.length})
        </Button>
        {!plan.canFill && <p className="text-xs text-muted-foreground">Сначала согласуйте один вариант.</p>}
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </section>
  );
}

// ---- active variant ----------------------------------------------------------------------

interface WorkspaceProps {
  pub: GPublication;
  variant: GVariantFull;
  projectId: string;
  draft: Draft | undefined;
  setDraft: (value: DraftContent) => void;
  setBuildDraft: (build: VideoBuildDraft) => void;
  restoreBuildDraft: (value: DraftContent, build: VideoBuildDraft) => void;
  onOpenVariant: (variantId: string) => void;
  discardDraft: () => void;
  otherVariants: GVariantFull[];
  drafts: Record<string, Draft>;
  labelOf: (v: GVariantFull) => string;
  mediaById: Record<string, GMedia>;
  onKnownMedia: (m: GMedia[]) => void;
  rightTab: RightTab;
  setRightTab: (t: RightTab) => void;
  initialTime: number | null;
  reload: () => Promise<void>;
  autoVideo: () => void;
  mode: PreviewMode;
  setMode: (m: PreviewMode) => void;
  userNames: Record<string, string>;
  workerNames: Record<string, string>;
  fromReview: boolean;
  act: (fn: () => Promise<unknown>, opts?: { forceVariant?: string; select?: string; success?: string; decided?: string }) => Promise<void>;
}

function VariantWorkspace({
  pub,
  variant,
  projectId,
  draft,
  setDraft,
  setBuildDraft,
  restoreBuildDraft,
  onOpenVariant,
  discardDraft,
  otherVariants,
  drafts,
  labelOf,
  mediaById,
  onKnownMedia,
  rightTab,
  setRightTab,
  initialTime,
  reload,
  autoVideo,
  mode,
  setMode,
  userNames,
  workerNames,
  fromReview,
  act,
}: WorkspaceProps) {
  const reloadShell = useReloadShell();
  const withVideo = hasVideo(variant);
  const [focusMediaId, setFocusMediaId] = React.useState<string | null>(() => typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("media"));
  const [focusImageId, setFocusImageId] = React.useState<string | null>(null);
  const withImages = hasImages(variant);
  const openNotes = (variant.videoNotes ?? []).filter((n) => n.status === "open").length;
  const openVideoNotes = (variant.videoNotes ?? []).filter((n) => n.status === "open" && n.mediaKind !== "image").length;
  const openImageNotes = openNotes - openVideoNotes;
  React.useEffect(() => {
    if (withVideo && (FORMAT_META[variant.format]?.videoFirst || (variant.format === "post" && VIDEO_FIRST.has(networkOf(variant))))) autoVideo();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per variant (the workspace is keyed by it)
  }, [withVideo]);
  const value = draft?.value ?? baseOf(variant);
  const buildDraft = draft?.build ?? defaultBuildDraft(variant.format);
  const dirty = isContentDirty(draft);
  const anyDraftDirty = isDirty(draft);
  const stale = dirty && draft!.baseRevisionId !== variant.currentRevisionId;
  const editable = EDITABLE.has(variant.status);
  const network = networkOf(variant);
  const name = labelOf(variant);
  const now = new Date();
  const rev = variant.currentRevision;
  const revAuthor = rev
    ? rev.authorType === "agent"
      ? (rev.authorWorkerId !== null && workerNames[rev.authorWorkerId]) || "агент"
      : rev.authorType === "user"
        ? (rev.authorUserId !== null && userNames[rev.authorUserId]) || "человек"
        : ACTOR_LABELS[rev.authorType]
    : null;
  const lastFeedback = [...variant.events].reverse().find((e) => e.action === "changes_requested" && e.comment);

  const save = (approve: boolean, expectedTargetVersion?: string) =>
    act(
      () =>
        mutations.saveRevision({
          variantId: variant.id,
          expectedRevisionId: draft?.baseRevisionId ?? variant.currentRevisionId,
          expectedTargetVersion,
          content: value.content,
          title: value.title.trim() ? value.title : null,
          mediaIds: value.mediaIds,
          approve,
        }),
      { forceVariant: variant.id, success: approve ? "Новая версия сохранена и утверждена" : "Новая версия сохранена", decided: approve ? variant.id : undefined },
    );

  const restore = (r: GRevision) =>
    act(
      () =>
        mutations.saveRevision({
          variantId: variant.id,
          expectedRevisionId: variant.currentRevisionId,
          content: r.content,
          title: r.title,
          mediaIds: r.mediaIds,
          note: `Возврат к ревизии ${r.number}`,
          approve: false,
        }),
      { forceVariant: variant.id, success: `Ревизия ${r.number} возвращена как новая` },
    );

  const tabs = (
    <Segmented<RightTab>
      label="Правая панель"
      value={(rightTab === "video" && !withVideo) || (rightTab === "images" && !withImages) ? "preview" : rightTab}
      onChange={setRightTab}
      items={[
        { value: "preview", label: <><Eye className="h-3.5 w-3.5" aria-hidden />Предпросмотр</> },
        ...(withVideo
          ? [{
              value: "video" as RightTab,
              label: (
                <>
                  <Clapperboard className="h-3.5 w-3.5" aria-hidden />
                  Видео
                  {openVideoNotes > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] text-white">{openVideoNotes}</span>}
                </>
              ),
            }]
          : []),
        ...(withImages
          ? [{
              value: "images" as RightTab,
              label: (
                <>
                  <ImageIcon className="h-3.5 w-3.5" aria-hidden />
                  Картинки
                  {openImageNotes > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] text-white">{openImageNotes}</span>}
                </>
              ),
            }]
          : []),
        {
          value: "discussion",
          label: <><MessageSquare className="h-3.5 w-3.5" aria-hidden />Обсуждение</>,
        },
        { value: "history", label: <><HistoryIcon className="h-3.5 w-3.5" aria-hidden />История</> },
      ]}
    />
  );

  const publicationViewerCtx = React.useMemo<MediaViewerPublicationContext>(
    () => ({
      projectId,
      publicationId: pub.id,
      variantId: variant.id,
      status: variant.status,
      editorLabel: "К редактору поста",
      onOpenEditor: () => {
        if (rightTab !== "preview") setRightTab("preview");
        requestAnimationFrame(() => {
          document.getElementById(`v${variant.id}-content`)?.focus();
        });
      },
      onOpenMediaTab:
        rightTab === "preview" && (withVideo || withImages)
          ? (it) => {
              if (it.kind === "video" && withVideo) {
                setFocusMediaId(it.id ?? null);
                setRightTab("video");
              } else if (it.kind === "image" && withImages) {
                setFocusImageId(it.id ?? null);
                setRightTab("images");
              }
            }
          : undefined,
      onMutated: async () => {
        await reload();
        reloadShell();
      },
      userNames,
      workerNames,
    }),
    [projectId, pub.id, variant.id, variant.status, rightTab, setRightTab, withVideo, withImages, reload, reloadShell, userNames, workerNames],
  );

  return (
    <MediaPublicationContext.Provider value={publicationViewerCtx}>
      {rightTab === "images" && withImages ? (
        <ImageReview
          variant={variant}
          projectId={projectId}
          userNames={userNames}
          workerNames={workerNames}
          reload={reload}
          focusMediaId={focusImageId}
          header={
            <>
              {tabs}
              {variant.openTaskId != null && <AgentWorkBanner key={variant.openTaskId} taskId={variant.openTaskId} projectId={projectId} compact />}
            </>
          }
          onSendEdits={(comment, allPlatforms) =>
            act(() => mutations.requestChanges(variant.id, comment, undefined, allPlatforms), { success: `${name}: правки отправлены агенту`, decided: variant.id })
          }
          sendDisabledReason={variant.status === "pending_review" ? null : "Отправить правки можно, когда вариант на согласовании."}
        />
      ) : rightTab === "video" && withVideo ? (
        <VideoReview
          variant={variant}
          projectId={projectId}
          network={network}
          userNames={userNames}
          workerNames={workerNames}
          initialTime={initialTime}
          reload={reload}
          onOpenEditor={() => setRightTab("preview")}
          header={
            <>
              {tabs}
              {variant.openTaskId != null && <AgentWorkBanner key={variant.openTaskId} taskId={variant.openTaskId} projectId={projectId} compact />}
            </>
          }
          focusMediaId={focusMediaId}
          onSendEdits={(comment, allPlatforms) =>
            act(() => mutations.requestChanges(variant.id, comment, undefined, allPlatforms), { success: `${name}: правки отправлены агенту`, decided: variant.id })
          }
          sendDisabledReason={variant.status === "pending_review" ? null : "Отправить правки можно, когда вариант на согласовании."}
        />
      ) : (
      <div className="grid flex-1 gap-0 lg:grid-cols-2">
        {/* left: editor */}
        <div className="space-y-4 border-b p-4 lg:border-b-0 lg:border-r">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <VariantStatusBadge status={variant.status} publishMode={variant.publishMode} showHint />
            {rev ? (
              <span className="text-muted-foreground">
                Ревизия {rev.number} · {revAuthor} · {formatAgo(rev.createdAt, now)}
              </span>
            ) : (
              <span className="text-muted-foreground">Ревизий пока нет</span>
            )}
            {variant.status === "pending_review" && variant.waitingSince && (
              <span className="text-xs text-muted-foreground">ждёт решения {formatAgo(variant.waitingSince, now).replace(" назад", "")}</span>
            )}
          </div>

          <FormatPicker
            dirty={dirty}
            variant={variant}
            occupiedFormats={otherVariants.filter((v) => v.accountId === variant.accountId && v.status !== "cancelled").map((v) => v.format)}
            act={act}
          />
          {!["published", "publishing", "cancelled"].includes(variant.status) && (
            <CancelPlatform
              name={name}
              onCancel={() => act(() => mutations.cancel(variant.id), { success: `${name}: площадка отменена, её можно добавить заново («Добавить площадку»)` })}
            />
          )}
          <ReadinessPanel
            variant={variant}
            projectId={projectId}
            dirty={dirty}
            onReviewTarget={editable && !stale ? version => save(false, version) : undefined}
          />

          {variant.openTaskId != null && <AgentWorkBanner key={variant.openTaskId} taskId={variant.openTaskId} projectId={projectId} />}
          <PublishResult variant={variant} projectId={projectId} />
          <StatsPanel
            variant={variant}
            projectId={projectId}
            onCollect={() => void act(() => mutations.collectStats(variant.id), { success: `${name}: агент соберёт статистику` })}
          />
          <ScheduledBanner
            variant={variant}
            onCancel={(comment) =>
              act(() => mutations.cancel(variant.id, comment), {
                success: variant.publishMode === "openpost" ? `${name}: убрано из очереди` : `${name}: отменено, агент снимет пост с площадки`,
              })
            }
          />

          {lastFeedback && (variant.status === "changes_requested" || variant.status === "generating" || variant.status === "pending_review") && (
            <div className="rounded-md border-l-2 border-violet-400 bg-violet-50 dark:bg-violet-950/40 px-3 py-2 text-sm">
              <div className="text-xs font-medium text-violet-900 dark:text-violet-200">Комментарий доработки · {formatLongDateTime(lastFeedback.createdAt)}</div>
              <p className="whitespace-pre-wrap">{lastFeedback.comment}</p>
            </div>
          )}

          {stale && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
              Пока вы правили, появилась ревизия {variant.currentRevisionNumber}. Ваша правка основана на старой версии.
              <Button size="sm" variant="outline" onClick={discardDraft}>
                Отбросить мою правку
              </Button>
            </div>
          )}
          {dirty && !stale && variant.status === "approved" && (
            <p className="rounded-md bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
              Вариант уже утверждён. Сохранение правки сбросит утверждение — понадобится утвердить снова.
            </p>
          )}
          {!editable && (
            <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              Вариант в статусе «
              {variant.status === "failed"
                ? "ошибка публикации"
                : variant.status === "publishing"
                  ? "публикуется"
                  : variant.status === "scheduled"
                    ? "запланировано"
                    : "закрыт"}
              », правка недоступна.
            </p>
          )}

          <ContentEditor
            idPrefix={`v${variant.id}`}
            projectId={projectId}
            network={network}
            format={variant.format}
            value={value}
            onChange={(patch) => setDraft({ ...value, ...patch })}
            mediaById={mediaById}
            onKnownMedia={onKnownMedia}
            readOnly={!editable}
            textTools={
              editable && otherVariants.length > 0 ? (
                <CopyFrom
                  others={otherVariants}
                  labelOf={labelOf}
                  onPick={(v) => {
                    const src = drafts[v.id]?.value ?? baseOf(v);
                    setDraft({ ...value, content: src.content, title: src.title || value.title });
                  }}
                />
              ) : null
            }
          />
          {anyDraftDirty && (
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={discardDraft}>
                Отменить правку
              </Button>
            </div>
          )}

          <VideoBuildPanel
            pub={pub}
            variant={variant}
            content={value}
            build={buildDraft}
            onBuildChange={setBuildDraft}
            onRestoreDraft={restoreBuildDraft}
            onOpenVariant={onOpenVariant}
            mediaById={mediaById}
            disabled={stale}
            reload={reload}
          />

          <ScheduleControl variant={variant} pub={pub} now={now} act={act} />
        </div>

        {/* right: preview / discussion / history */}
        <div className="space-y-4 bg-muted/30 p-4">
          <div className="flex justify-center">{tabs}</div>
          {(rightTab === "preview" || (rightTab === "video" && !withVideo) || (rightTab === "images" && !withImages)) && (
            <VideoEditsContext.Provider
              value={{
                onEdits: (mediaId) => {
                  setFocusMediaId(mediaId ?? null);
                  setRightTab("video");
                },
                openCount: openVideoNotes,
              }}
            >
            <PostPreviewPanel
              network={network}
              format={variant.format}
              content={value.content}
              title={value.title}
              media={previewMediaList(value.mediaIds, mediaById)}
              account={previewAccount(variant.account, name)}
              date={variant.publishedAt ?? variant.platformScheduledAt ?? variant.effectiveScheduledAt}
              mode={mode}
              onModeChange={setMode}
            />
            </VideoEditsContext.Provider>
          )}
          {rightTab === "discussion" && (
            <DiscussionPanel
              variant={variant}
              userNames={userNames}
              workerNames={workerNames}
              onComment={(text) => act(() => mutations.comment(variant.id, text))}
            />
          )}
          {rightTab === "history" && (
            <HistoryPanel
              variant={variant}
              account={variant.account}
              mediaById={mediaById}
              userNames={userNames}
              workerNames={workerNames}
              onRestore={editable ? restore : undefined}
            />
          )}
        </div>
      </div>
      )}

      <ApprovalBar
        // Remount on a new revision: a stale confirm dialog must not approve what the human has not seen.
        key={`${variant.id}-${variant.currentRevisionId}`}
        className="sticky bottom-0 z-10 shadow-[0_-4px_12px_-8px_rgba(0,0,0,0.25)]"
        variant={{
          id: variant.id,
          status: variant.status,
          currentRevisionId: variant.currentRevisionId,
          currentRevisionNumber: variant.currentRevisionNumber,
          scheduledAt: variant.effectiveScheduledAt,
          publishMode: variant.publishMode,
        }}
        networkLabel={name}
        dirty={dirty && editable}
        disabled={stale}
        hotkeys={fromReview}
        openNotes={openNotes}
        peerPlatforms={new Set([...(variant.videoPeers ?? []), ...(variant.imagePeers ?? [])].map((p) => p.variantId)).size}
        onApprove={({ variantId, expectedRevisionId }) =>
          act(() => mutations.approve(variantId, expectedRevisionId), { success: `${name}: утверждено`, decided: variantId })
        }
        projectId={projectId}
        onRequestChanges={({ variantId, comment, chunks, allPlatforms }) =>
          act(() => mutations.requestChanges(variantId, comment, chunks, allPlatforms), { success: `${name}: отправлено на доработку`, decided: variantId })
        }
        onReject={({ variantId, comment, redo }) =>
          act(() => mutations.reject(variantId, comment, redo), {
            success: redo ? `${name}: отклонено, агент сделает заново` : `${name}: отклонено`,
            decided: variantId,
          })
        }
        onRevokeApproval={({ variantId, comment }) => act(() => mutations.revoke(variantId, comment), { success: `${name}: утверждение отозвано` })}
        onSave={() => save(false)}
        onSaveAndApprove={() => save(true)}
        onSubmitForReview={({ variantId }) => act(() => mutations.submit(variantId), { success: `${name}: отправлено на согласование` })}
      />
    </MediaPublicationContext.Provider>
  );
}

function CopyFrom({ others, labelOf, onPick }: { others: GVariantFull[]; labelOf: (v: GVariantFull) => string; onPick: (v: GVariantFull) => void }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <label htmlFor="copy-from" className="text-muted-foreground">
        Взять текст из другой площадки:
      </label>
      <NativeSelect
        id="copy-from"
        className="h-7 text-xs"
        value=""
        onChange={(e) => {
          const v = others.find((o) => o.id === e.target.value);
          if (v) onPick(v);
        }}
      >
        <option value="">— выберите —</option>
        {others.map((o) => (
          <option key={o.id} value={o.id}>
            {labelOf(o)} · {formatLabel(networkOf(o), o.format)}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

function ScheduleControl({
  variant,
  pub,
  now,
  act,
}: {
  variant: GVariantFull;
  pub: GPublication;
  now: Date;
  act: WorkspaceProps["act"];
}) {
  const [value, setValue] = React.useState(toLocalInput(variant.scheduledAt));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => setValue(toLocalInput(variant.scheduledAt)), [variant.scheduledAt]);
  const locked = ["publishing", "scheduled", "published", "rejected", "cancelled"].includes(variant.status);
  const changed = value !== toLocalInput(variant.scheduledAt);

  const run = async (scheduledAt: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await act(() => mutations.schedule(variant.id, scheduledAt), { success: "Время публикации сохранено" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить время");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Label htmlFor={`schedule-${variant.id}`} className="flex items-center gap-1.5">
        <CalendarClock className="h-4 w-4" aria-hidden />
        Время публикации
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={`schedule-${variant.id}`}
          type="datetime-local"
          value={value}
          disabled={locked || busy}
          onChange={(e) => setValue(e.target.value)}
          className="w-auto"
        />
        <Button size="sm" variant="outline" disabled={locked || busy || !changed} onClick={() => void run(fromLocalInput(value))}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          Сохранить время
        </Button>
        {variant.scheduledAt && !locked && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(null)}>
            Как у публикации
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {variant.effectiveScheduledAt
          ? `Опубликуем ${formatLongDateTime(variant.effectiveScheduledAt)}${variant.scheduledAt ? "" : " (время публикации в целом)"}, но не раньше утверждения.`
          : "Время не задано: опубликуем сразу после утверждения."}
        {pub.scheduledAt && variant.scheduledAt ? ` Общее время публикации: ${formatLongDateTime(pub.scheduledAt)}.` : ""}
      </p>
      <SchedulePassedNote variant={variant} now={now} />
      {error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

// ---- add variant -------------------------------------------------------------------------

/** Frame the agent can remake the copied media into. */
const REFRAMES: Record<string, string> = {
  "9:16": "Вертикальный 9:16",
  "16:9": "Горизонтальный 16:9",
  "1:1": "Квадрат 1:1",
  "4:5": "Вертикальный 4:5",
};

/** The one frame a format actually needs, when it needs a specific one (post/story take several). */
const FORMAT_ASPECT: Partial<Record<VariantFormat, keyof typeof REFRAMES>> = {
  short: "9:16",
  video: "16:9",
  video_note: "1:1",
};

/** Change the media kind (server: services/adapt.ts CONVERSIONS). */
const CONVERSIONS: Record<string, string> = {
  video: "Видео из фото и картинок",
  photo: "Картинки из видео",
};

function AddVariantDialog({
  open,
  onOpenChange,
  accounts,
  availableFormats,
  targets,
  sourceVariantId,
  hasAliveVariant,
  initial,
  initialFormat,
  sourceRevisionId,
  sourceDirty,
  sourceLanguage,
  publicationId,
  mediaById,
  onAdapt,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  accounts: GAccount[];
  availableFormats: Record<string, VariantFormat[]>;
  targets: NonNullable<GPublication["formatPlan"]>["targets"];
  sourceVariantId?: string;
  /** True when the publication has another active variant even if the open tab is cancelled/rejected. */
  hasAliveVariant: boolean;
  initial: DraftContent;
  /** The open tab's format: kept when the new platform has it. */
  initialFormat: VariantFormat;
  /** The open tab: what an adaptation starts from. */
  sourceRevisionId?: string | null;
  sourceDirty: boolean;
  sourceLanguage: string | null;
  publicationId: string;
  /** To tell pictures from videos in the open tab. */
  mediaById: Record<string, GMedia>;
  /** Confirm the exact preview together with any changes to the selected edits and chunks. */
  onAdapt: (input: { variantId: string; expectedPlanVersion: string; accountId: string; format: VariantFormat; translate: boolean | null; frame: string | null; convert: string | null; note: string | null; include: string[]; exclude: string[] }) => Promise<void>;
  onAdd: (input: { accountId: string; content: string; title: string | null; mediaIds: string[]; submit: boolean; format: VariantFormat }) => Promise<void>;
}) {
  const groups = audienceGroups(accounts);
  const [selectedId, setSelectedId] = React.useState(() => (groups?.[0].accounts[0] ?? accounts[0])?.id);
  const account = accounts.find((a) => a.id === selectedId) ?? accounts[0] ?? null;
  const accountId = account?.id ?? null;
  const formats = accountId ? availableFormats[accountId] : [];
  const [formatPick, setFormatPick] = React.useState<VariantFormat | null>(null);
  const recommended = targets.find((target) => target.accountId === accountId && formats.includes(target.format));
  const format = formatPick && formats.includes(formatPick)
    ? formatPick
    : recommended?.format ?? (formats.includes(initialFormat) ? initialFormat : formats[0]);
  const [copy, setCopy] = React.useState(true);
  const [submit, setSubmit] = React.useState(false);
  const [adapt, setAdapt] = React.useState(false);
  const language = account?.language ?? null;
  const [frame, setFrame] = React.useState("");
  const [note, setNote] = React.useState("");
  const [convert, setConvert] = React.useState("");
  const hasMedia = initial.mediaIds.length > 0;
  const kinds = initial.mediaIds.map((id) => mediaById[id]?.kind);
  const hasVideo = kinds.includes("video");
  const hasImage = kinds.includes("image");
  // A video format (Shorts, Клип, Reels, «кружок») from pictures only: suggest making a video and its frame.
  const videoFirst = format != null && FORMAT_META[format].videoFirst;
  React.useEffect(() => {
    if (!open) return;
    const toVideo = !!format && videoFirst && hasImage && !hasVideo;
    setConvert(toVideo ? "video" : "");
    setFrame(toVideo ? FORMAT_ASPECT[format] ?? "" : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-suggest when the platform / format changes
  }, [open, accountId, format]);
  const hasTask = adapt || (hasMedia && (!!frame || !!convert)) || !!note.trim();
  // On by default when the platform speaks another language than the open tab.
  React.useEffect(() => {
    setAdapt(open && !!language && language !== sourceLanguage);
  }, [open, accountId, language, sourceLanguage]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // What the new platform would carry over from the publication's other platforms; every item can be switched.
  const [preview, setPlan] = React.useState<GAdaptPlan | null>(null);
  const [reload, setReload] = React.useState(0);
  const manual = account?.publishMode === "human";
  const canAdapt = !manual && (!!sourceVariantId || hasAliveVariant);
  const plan = preview && preview.accountId === accountId && preview.format === format
    && (!sourceVariantId || preview.source?.variantId === sourceVariantId)
    ? preview : null;
  const [planError, setPlanError] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => {
    setError(null);
    setPlanError(null);
    if (!open || !canAdapt || !accountId || !format) {
      setPlan(null);
      return;
    }
    let live = true;
    setPlan(null);
    mutations
      .adaptPlan(publicationId, accountId, format, sourceVariantId)
      .then((p) => {
        if (!live) return;
        const sourceInvalid = sourceVariantId
          ? !p.source || p.source.variantId !== sourceVariantId || p.source.revisionId !== sourceRevisionId
          : !p.source;
        if (p.manual || sourceInvalid || p.accountId !== accountId || p.format !== format || p.language !== language) {
          setPlanError("Основа или площадка изменилась. Обновите карточку и проверьте материал.");
          return;
        }
        setPlan(p);
        setPicked(Object.fromEntries(p.items.map((i) => [i.key, i.include])));
      })
      .catch((e) => live && setPlanError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [open, accountId, format, publicationId, sourceVariantId, sourceRevisionId, canAdapt, language, reload]);
  const planItems = plan?.items ?? [];
  const onItems = planItems.filter((i) => picked[i.key]);
  const sourceIsActiveTab = !!sourceVariantId && plan?.source?.variantId === sourceVariantId;
  const useAdaptFlow = canAdapt && (hasTask || onItems.length > 0);
  const blocked = busy || !account?.isActive || !format || (canAdapt && !plan)
    || (useAdaptFlow && sourceIsActiveTab && sourceDirty) || (!useAdaptFlow && submit && (!copy || (!initial.content.trim() && !hasMedia)));

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      {/* minmax(0,1fr): long ids and select options must wrap / truncate, not widen the dialog past the screen. */}
      <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto overflow-x-hidden sm:max-w-xl">
        <form
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (blocked || !accountId || !format) return;
            setBusy(true);
            setError(null);
            try {
              if (useAdaptFlow) {
                if (!plan?.source) return;
                await onAdapt({
                  variantId: plan.source.variantId,
                  expectedPlanVersion: plan.version,
                  accountId,
                  format,
                  translate: adapt,
                  frame: hasMedia && frame ? frame : null,
                  convert: hasMedia && convert ? convert : null,
                  note: note.trim() || null,
                  include: planItems.filter((i) => !i.include && picked[i.key]).map((i) => i.key),
                  exclude: planItems.filter((i) => i.include && !picked[i.key]).map((i) => i.key),
                });
                onOpenChange(false);
                return;
              }
              await onAdd({
                accountId,
                content: copy ? initial.content : "",
                title: copy && initial.title.trim() ? initial.title : null,
                mediaIds: copy ? initial.mediaIds : [],
                submit,
                format,
              });
              onOpenChange(false);
            } catch (err) {
              setError(err instanceof Error ? err.message : "Не удалось добавить площадку");
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Добавить площадку</DialogTitle>
            <DialogDescription>Выберите площадку и формат нового варианта. Его согласуют отдельно.</DialogDescription>
          </DialogHeader>
          {accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">Все доступные форматы площадок уже добавлены.</p>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="add-variant-account">Площадка</Label>
              <NativeSelect id="add-variant-account" className="w-full truncate" value={accountId ?? ""} onChange={(e) => { setSelectedId(e.target.value); setFormatPick(null); }}>
                {(groups ?? [{ key: "all", label: "", accounts }]).map((g) => {
                  const options = (g.accounts as GAccount[]).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {networkMeta(a.socialNetwork).label}
                      {a.isActive ? "" : " (неактивна)"}
                    </option>
                  ));
                  return g.label ? (
                    <optgroup key={g.key} label={g.label}>
                      {options}
                    </optgroup>
                  ) : (
                    options
                  );
                })}
              </NativeSelect>
            </div>
          )}
          {account && (
            <div className="grid gap-1.5">
              <Label htmlFor="add-variant-format">Формат</Label>
              <NativeSelect id="add-variant-format" className="w-full truncate" value={format} onChange={(e) => setFormatPick(e.target.value as VariantFormat)}>
                {formats.map((f) => (
                  <option key={f} value={f}>
                    {formatLabel(account.socialNetwork, f)}{targets.some((target) => target.accountId === accountId && target.format === f) ? " · по типу поста" : ""}
                  </option>
                ))}
              </NativeSelect>
              {format && <p className="text-xs text-muted-foreground">{FORMAT_META[format].hint}</p>}
            </div>
          )}
          <div className="grid gap-3 rounded-md border p-3">
            <div className="flex items-start gap-2">
              <Checkbox id="add-variant-copy" className="mt-0.5" checked={copy || useAdaptFlow} disabled={useAdaptFlow} onCheckedChange={(v) => setCopy(v === true)} />
              <Label htmlFor="add-variant-copy" className="font-normal leading-snug">
                Скопировать текст и медиа из текущей вкладки
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="add-variant-submit" className="mt-0.5" checked={submit && !useAdaptFlow} disabled={useAdaptFlow} onCheckedChange={(v) => setSubmit(v === true)} />
              <Label htmlFor="add-variant-submit" className="font-normal leading-snug">
                Сразу отправить на согласование
              </Label>
            </div>
            {manual && <p className="text-xs text-muted-foreground">Площадку ведёт человек. Задание агенту не создаётся.</p>}
            {canAdapt && (
              <div className="flex items-start gap-2">
                <Checkbox id="add-variant-adapt" className="mt-0.5" checked={adapt} disabled={!language} onCheckedChange={(v) => setAdapt(v === true)} />
                <Label htmlFor="add-variant-adapt" className="grid gap-0.5 font-normal leading-snug">
                  <span>Адаптировать на язык площадки{language ? ` (${languageLabel(language)})` : ""}</span>
                  <span className="text-xs text-muted-foreground">
                    {language
                      ? "Агент переделает копию из текущей вкладки и вернёт её на согласование."
                      : "У площадки не указан язык — задайте его на странице «Площадки»."}
                  </span>
                </Label>
              </div>
            )}
          </div>
          {canAdapt && account && hasMedia && (
            <div className="grid gap-2">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="add-variant-convert">Переделать медиа</Label>
                  <NativeSelect id="add-variant-convert" className="w-full truncate" value={convert} onChange={(e) => setConvert(e.target.value)}>
                    <option value="">Оставить как есть</option>
                    <option value="video" disabled={!hasImage}>
                      {CONVERSIONS.video}
                    </option>
                    <option value="photo" disabled={!hasVideo}>
                      {CONVERSIONS.photo}
                    </option>
                  </NativeSelect>
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="add-variant-frame">Кадр</Label>
                  <NativeSelect id="add-variant-frame" className="w-full truncate" value={frame} onChange={(e) => setFrame(e.target.value)}>
                    <option value="">Оставить как есть</option>
                    {Object.entries(REFRAMES).map(([value, text]) => (
                      <option key={value} value={value}>
                        {text}
                        {FORMAT_ASPECT[format] && value !== FORMAT_ASPECT[format] ? " — не для этого формата" : ""}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              </div>
              {videoFirst && !hasVideo && convert !== "video" && (
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  «{formatLabel(account.socialNetwork, format)}» — это видео, а в текущей вкладке только картинки: выберите «{CONVERSIONS.video}».
                </p>
              )}
              {FORMAT_ASPECT[format] && (
                <p className={`text-xs ${frame && frame !== FORMAT_ASPECT[format] ? "text-amber-800 dark:text-amber-200" : "text-muted-foreground"}`}>
                  Для формата «{formatLabel(account.socialNetwork, format)}» нужен кадр {REFRAMES[FORMAT_ASPECT[format]!].toLowerCase()}.
                </p>
              )}
              {(frame || convert) && <p className="text-xs text-muted-foreground">Агент получит задание переделать медиа и вернёт вариант на согласование.</p>}
            </div>
          )}
          {canAdapt && (
            <div className="grid gap-2" data-testid="add-variant-plan">
              <Label>Что попадёт в задание агенту</Label>
              {planError && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{planError}</p>}
              {(planError || error) && (
                <Button type="button" variant="outline" disabled={busy} onClick={() => setReload(n => n + 1)}>
                  Обновить предпросмотр
                </Button>
              )}
              {useAdaptFlow && sourceIsActiveTab && sourceDirty && (
                <p role="alert" className="text-xs text-amber-800 dark:text-amber-200">
                  Сначала сохраните правки на текущей вкладке. Агент получит сохранённую версию.
                </p>
              )}
              {!plan && !planError && <p className="text-xs text-muted-foreground">Смотрю остальные площадки публикации…</p>}
              {plan?.source && (
                <p className="text-xs text-muted-foreground" data-testid="add-variant-source">
                  Основа — «{plan.source.name}»{plan.source.approved ? ", утверждённая версия" : ", версия ещё не утверждена"}
                </p>
              )}
              {plan && planItems.length === 0 && <p className="text-xs text-muted-foreground">Правок и чанков на других площадках нет.</p>}
              {planItems.length > 0 && (
                <div className="grid divide-y rounded-md border">
                  {planItems.map((i) => {
                    const on = !!picked[i.key];
                    return (
                      <div
                        key={i.key}
                        className={`flex min-w-0 items-start gap-2 p-3 ${i.include || on ? "" : "text-muted-foreground"}`}
                        data-testid={`add-variant-item:${i.key}`}
                      >
                        <Checkbox id={`add-item-${i.key}`} className="mt-0.5" checked={on} onCheckedChange={(v) => setPicked((p) => ({ ...p, [i.key]: v === true }))} />
                        <Label htmlFor={`add-item-${i.key}`} className="grid min-w-0 gap-1 font-normal leading-snug [overflow-wrap:anywhere]">
                          <span>
                            <span className="font-medium">{i.kind === "chunk" ? "Чанк" : "Правка"} «{i.title}»</span>
                            {i.translate && on ? " · перевести" : ""}
                          </span>
                          {i.detail && <span className="line-clamp-3 text-xs text-muted-foreground" title={i.detail}>{i.detail}</span>}
                          {(i.from.length > 0 || i.reason) && (
                            <span className="text-xs text-muted-foreground">
                              {i.from.length ? `Для: ${i.from.join(", ")}` : ""}
                              {i.reason ? `${i.from.length ? " · " : ""}${i.include ? "" : "не включено: "}${i.reason}` : ""}
                            </span>
                          )}
                        </Label>
                      </div>
                    );
                  })}
                </div>
              )}
              {useAdaptFlow && <p className="text-xs text-muted-foreground">Агент получит задание и вернёт вариант на согласование.</p>}
            </div>
          )}
          {canAdapt && (
            <div className="grid gap-1.5">
              <Label htmlFor="add-variant-note">Комментарий агенту (необязательно)</Label>
              <Textarea
                id="add-variant-note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Например: используй региональные нюансы, перегенерируй фото"
              />
              {note.trim() && <p className="text-xs text-muted-foreground">Агент получит задание с этим комментарием и вернёт вариант на согласование.</p>}
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={blocked}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              {useAdaptFlow ? "Добавить и отправить на адаптацию" : "Добавить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Отменить площадку»: the variant is taken off; the platform can be added again with «Добавить площадку». */
function CancelPlatform({ name, onCancel }: { name: string; onCancel: () => Promise<unknown> | unknown }) {
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  return (
    <>
      <div>
        <Button type="button" variant="ghost" size="sm" className="text-red-700 dark:text-red-300" onClick={() => setOpen(true)} data-testid="cancel-platform">
          Отменить площадку
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Отменить площадку: {name}?</DialogTitle>
            <DialogDescription>
              Вариант не выйдет, задания агента по нему остановятся, а если он стоял в расписании, его снимут. История версий останется, площадку можно добавить заново.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              Не отменять
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onCancel();
                  setOpen(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Отменить площадку
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
