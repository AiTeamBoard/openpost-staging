/*
 * Content plan form (UI-v2 §13): a form, never a node canvas. Frequency + time + weekday ticks turn
 * into a cron on the server (PlanScheduleInput); «Свой cron» sends the cron itself.
 */
import { setUrlParams } from "@/v2/url";
import * as React from "react";
import { ChunkPicker } from "@/v2/chunks";
import { ArrowLeft, CalendarClock, ExternalLink, Loader2, Play, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/sonner";
import { ShareButton, TaskStatusBadge, TaskTypeBadge } from "@/components/v2";
import { cn } from "@/lib/utils";
import { routes } from "@/v2/routes";
import { formatShortDateTime, shortId } from "@/v2/format";
import type { TaskStatus, TaskType } from "@/v2/types";
import {
  gql,
  PLAN_FIELDS,
  readError,
  TASK_FIELDS,
  useGql,
  type AccountGroupRow,
  type PlanRow,
  type PlanSchedule,
  type TaskRow,
  type TopicRow,
} from "./api";
import { formatLabel } from "@/v2/formats";
import { ChannelFormats, channelFormats, type FormatPicks } from "@/v2/channelFormats";
import { PlatformChooser, PrototypeSelect, prototypeInput, defaultPostType, typeAccountIds, usePlatformChoices, type ChoiceAccount, type PostTypeRow } from "@/v2/postTypes";
import { AccountMultiSelect, ConfirmDialog, EmptyState, ErrorState, Field, FormatPicker, FormError, LoadingState } from "./ui";
import {
  DEFAULT_IDEAS,
  DEFAULT_PICKS,
  execDraft,
  ExecPicker,
  execInput,
  IdeaNumbers,
  ideaNumbersError,
  isIdeasMode,
  SkillsPicker,
  useRunOptions,
  type ExecDraft,
} from "./ideas";
import { describeSchedule, formatRun, WEEKDAYS } from "./schedule";

type Mode = "daily" | "weekly" | "monthly" | "custom";

interface PlanDraft {
  name: string;
  isActive: boolean;
  mode: Mode;
  time: string;
  weekdays: number[];
  monthDay: number;
  cron: string;
  brief: string;
  topicId: string | null;
  postTypeId: string | null;
  /** Selected platforms (with a post type: its platforms minus the skipped ones). */
  accountIds: string[];
  prototypeAccountId: string | null;
  chunkIds: string[];
  formats: string[];
  formatPicks: FormatPicks;
  /** «Сначала предлагать идеи»; null = untouched: on for a new plan with a Telegram platform. */
  ideasMode: boolean | null;
  ideas: number;
  picks: number;
  askIdeas: boolean;
  skills: string[];
  exec: ExecDraft;
}

function draftFrom(plan: PlanRow | null): PlanDraft {
  const s = plan?.schedule ?? null;
  const offers = plan ? isIdeasMode(plan.ideas, plan.picks) : null;
  return {
    ideasMode: offers,
    ideas: offers ? plan!.ideas : DEFAULT_IDEAS,
    picks: offers ? plan!.picks : DEFAULT_PICKS,
    askIdeas: plan?.askIdeas ?? true,
    skills: plan?.skills ?? [],
    exec: execDraft(plan?.exec),
    name: plan?.name ?? "",
    isActive: plan?.isActive ?? true,
    mode: plan ? (s ? s.frequency : "custom") : "weekly",
    time: s?.time ?? "10:00",
    weekdays: s?.weekdays?.length ? s.weekdays : [1],
    monthDay: s?.monthDay ?? 1,
    cron: plan?.cron ?? "0 10 * * 1",
    brief: plan?.brief ?? "",
    topicId: plan?.topicId ?? null,
    postTypeId: plan?.postTypeId ?? null,
    accountIds: plan ? (plan.postTypeId != null ? plan.accounts.map((a) => a.id) : plan.accountIds) : [],
    prototypeAccountId: plan?.prototypeAccountId ?? null,
    chunkIds: plan?.chunkIds ?? [],
    // A new plan has no topic yet: nothing is marked until one is chosen.
    formats: plan?.formats ?? [],
    // A saved plan keeps exactly what was marked.
    formatPicks: plan ? {
      ...Object.fromEntries(plan.postTypeId == null ? plan.accounts.map((a) => [a.id, null]) : []),
      ...plan.variantFormats as FormatPicks,
    } : {},
  };
}

/** Bound to a post type → the skipped platforms; else the explicit list. */
function platformInput(d: PlanDraft, postTypes: PostTypeRow[], accounts: ChoiceAccount[]) {
  const type = d.postTypeId != null ? postTypes.find((t) => t.id === d.postTypeId) : null;
  if (!type) return { postTypeId: null, excludedAccountIds: [], accountIds: d.accountIds };
  const typeIds = typeAccountIds(type, accounts);
  return { postTypeId: type.id, excludedAccountIds: typeIds.filter((id) => !d.accountIds.includes(id)), accountIds: d.accountIds };
}

function scheduleInput(d: PlanDraft): { frequency: string; time: string; weekdays?: number[]; monthDay?: number } | null {
  if (d.mode === "custom") return null;
  if (d.mode === "weekly") return { frequency: "weekly", time: d.time, weekdays: [...d.weekdays].sort((a, b) => a - b) };
  if (d.mode === "monthly") return { frequency: "monthly", time: d.time, monthDay: d.monthDay };
  return { frequency: "daily", time: d.time };
}

interface Preview {
  cron: string;
  schedule: PlanSchedule | null;
  nextRuns: string[];
}

/** Live «Ближайшие запуски» through previewCron (debounced). */
function useCronPreview(projectId: string, draft: PlanDraft) {
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [loading, setLoading] = React.useState(false);
  const schedule = scheduleInput(draft);
  const key = JSON.stringify(schedule ?? { cron: draft.cron.trim() });
  React.useEffect(() => {
    const vars = schedule ? { projectId, schedule } : { projectId, cron: draft.cron.trim() };
    if (!schedule && !draft.cron.trim()) {
      setPreview(null);
      setError(null);
      return;
    }
    if (schedule && draft.mode === "weekly" && draft.weekdays.length === 0) {
      setPreview(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      gql<{ previewCron: Preview }>(
        `query G1PreviewCron($projectId: ID!, $cron: String, $schedule: PlanScheduleInput) {
          previewCron(projectId: $projectId, cron: $cron, schedule: $schedule, count: 3) { cron schedule { frequency time weekdays monthDay } nextRuns }
        }`,
        vars,
      )
        .then((r) => {
          if (cancelled) return;
          setPreview(r.previewCron);
          setError(null);
        })
        .catch((e) => {
          if (cancelled) return;
          setPreview(null);
          setError(e);
        })
        .finally(() => !cancelled && setLoading(false));
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // `key` covers schedule/cron changes.
  }, [projectId, key]);
  return { preview, error, loading };
}

// ---- run history -------------------------------------------------------------------------

function RunHistory({ projectId, planId, reloadKey, timezone }: { projectId: string; planId: string; reloadKey: number; timezone: string }) {
  const { data, error, loading, reload } = useGql<{ contentPlan: { runs: Array<TaskRow & { madePublications: Array<{ id: string; name: string }> }> } | null }>(
    `query G1PlanRuns($id: ID!) { contentPlan(id: $id) { runs(limit: 50) { ${TASK_FIELDS} madePublications { id name } } } }`,
    { id: planId },
    [planId, reloadKey],
  );
  if (loading && !data) return <LoadingState label="Загружаем историю…" />;
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  const runs = data?.contentPlan?.runs ?? [];
  if (runs.length === 0) {
    return <EmptyState icon={CalendarClock} title="Запусков ещё не было" description="Каждый запуск плана создаёт задание агенту. Они появятся здесь." />;
  }
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Запуск</th>
            <th scope="col" className="px-3 py-2 font-medium">Задание</th>
            <th scope="col" className="px-3 py-2 font-medium">Статус</th>
            <th scope="col" className="px-3 py-2 font-medium">Агент</th>
            <th scope="col" className="px-3 py-2 font-medium">Итог</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {runs.map((t) => (
            <tr key={t.id} className="align-top">
              <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatRun(t.createdAt, timezone)}</td>
              <td className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <TaskTypeBadge type={t.type as TaskType} size="sm" iconOnly />
                  <a href={routes.task(projectId, t.id)} className="font-medium text-sky-700 dark:text-sky-300 hover:underline">
                    #{shortId(t.id)} {t.title}
                  </a>
                </div>
              </td>
              <td className="px-3 py-2">
                <TaskStatusBadge status={t.status as TaskStatus} size="sm" />
              </td>
              <td className="px-3 py-2 text-muted-foreground">{t.workerName ?? "—"}</td>
              <td className="px-3 py-2">
                {t.lastError ? (
                  <span className="text-red-700 dark:text-red-300">{t.lastError}</span>
                ) : t.madePublications.length ? (
                  <ul className="space-y-0.5">
                    {t.madePublications.map((p) => (
                      <li key={p.id}>
                        <a href={routes.publication(projectId, p.id)} className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline">
                          {p.name} <ExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : t.publicationId ? (
                  <a href={routes.publication(projectId, t.publicationId)} className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline">
                    Публикация #{shortId(t.publicationId)} <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                ) : t.finishedAt ? (
                  <span className="text-muted-foreground">завершено {formatShortDateTime(t.finishedAt)}</span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- editor ------------------------------------------------------------------------------

export interface PlanEditorProps {
  projectId: string;
  timezone: string;
  /** null = new plan. */
  plan: PlanRow | null;
  groups: AccountGroupRow[];
  topics: TopicRow[];
  initialTab?: "form" | "runs";
  onBack: () => void;
  onSaved: (plan: PlanRow, created: boolean) => void;
  onDeleted: () => void;
  /** «Сгенерировать сейчас»: the page opens the run dialog. */
  onRun: () => void;
  /** Grows with every run started from here: show the history. */
  started: number;
}

export function PlanEditor({ projectId, timezone, plan, groups, topics, initialTab = "form", onBack, onSaved, onDeleted, onRun, started }: PlanEditorProps) {
  const [draft, setDraft] = React.useState<PlanDraft>(() => draftFrom(plan));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [tab, setTab] = React.useState<string>(plan ? initialTab : "form");
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const { preview, error: previewError, loading: previewLoading } = useCronPreview(projectId, draft);
  const choices = usePlatformChoices(projectId);
  const runOptions = useRunOptions(projectId);

  const seen = React.useRef(started);
  React.useEffect(() => {
    if (seen.current === started) return;
    seen.current = started;
    setTab("runs");
  }, [started]);

  // A new plan starts with the project's default post type.
  const typesApplied = React.useRef(!!plan);
  React.useEffect(() => {
    if (typesApplied.current || choices.loading) return;
    typesApplied.current = true;
    const def = defaultPostType(choices.postTypes);
    if (def) setDraft((d) => (d.accountIds.length ? d : { ...d, postTypeId: def.id, accountIds: typeAccountIds(def, choices.accounts) }));
  }, [choices.loading, choices.postTypes, choices.accounts]);

  // A live refetch hands in a new `plan` object: take the server values only when this is another
  // plan or the form has no unsaved edits.
  const lastPlan = React.useRef(plan);
  React.useEffect(() => {
    const prev = lastPlan.current;
    lastPlan.current = plan;
    if (prev === plan) return;
    setDraft((d) => (prev?.id !== plan?.id || JSON.stringify(d) === JSON.stringify(draftFrom(prev)) ? draftFrom(plan) : d));
  }, [plan]);

  const set = <K extends keyof PlanDraft>(k: K, v: PlanDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const badField = error ? readError(error).field : null;

  const setMode = (mode: Mode) =>
    setDraft((d) => {
      if (mode === "custom") return { ...d, mode, cron: preview?.cron ?? d.cron };
      if (d.mode === "custom" && preview?.schedule) {
        const s = preview.schedule;
        return { ...d, mode, time: s.time, weekdays: s.weekdays?.length ? s.weekdays : d.weekdays, monthDay: s.monthDay ?? d.monthDay };
      }
      return { ...d, mode };
    });

  const setTopic = (value: string) => {
    const topicId = value === "none" ? null : value;
    const topic = topics.find((t) => t.id === topicId);
    // A new topic brings its formats; no topic, nothing marked.
    setDraft((d) => ({ ...d, topicId, formats: topic?.formats ?? [], formatPicks: {} }));
  };

  const toggleDay = (day: number, on: boolean) =>
    setDraft((d) => ({ ...d, weekdays: on ? [...d.weekdays.filter((x) => x !== day), day] : d.weekdays.filter((x) => x !== day) }));

  // Text is written for Telegram first: the plan needs such a platform the agent may write for.
  const hasTelegram = choices.accounts.some(
    (a) => draft.accountIds.includes(a.id) && a.socialNetwork === "telegram" && a.isActive !== false && a.publishMode !== "human",
  );
  const offersIdeas = draft.ideasMode ?? (!plan && hasTelegram);
  const ideasError = offersIdeas
    ? !choices.loading && !hasTelegram
      ? "Добавьте Telegram в площадки: сначала пишется текст для него, остальные делаются из одобренного."
      : ideaNumbersError(draft.ideas, draft.picks)
    : null;

  const postType = choices.postTypes.find((type) => type.id === draft.postTypeId);
  const requirePostType = !plan || plan.postTypeId != null;
  const valid =
    !ideasError &&
    (!requirePostType || !!postType) &&
    draft.name.trim() &&
    draft.brief.trim() &&
    (draft.mode === "custom" ? draft.cron.trim() : /^\d{1,2}:\d{2}$/.test(draft.time)) &&
    (draft.mode !== "weekly" || draft.weekdays.length > 0);

  const topicFormats = topics.find((t) => t.id === draft.topicId)?.formats ?? [];
  const typeFormats = postType?.variantFormats ?? {};
  const firstFormats = channelFormats(choices.accounts, draft.accountIds, topicFormats, draft.formatPicks, typeFormats);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    const schedule = scheduleInput(draft);
    const input = {
      name: draft.name.trim(),
      isActive: draft.isActive,
      brief: draft.brief.trim(),
      ideas: offersIdeas ? draft.ideas : 1,
      picks: offersIdeas ? draft.picks : 1,
      askIdeas: draft.askIdeas,
      skills: draft.skills,
      exec: execInput(draft.exec),
      topicId: draft.topicId,
      ...platformInput(draft, choices.postTypes, choices.accounts),
      prototypeAccountId: prototypeInput(draft.prototypeAccountId, draft.accountIds, choices.accounts),
      chunkIds: draft.chunkIds,
      formats: draft.formats,
      variantFormats: Object.fromEntries(Object.entries(firstFormats).filter(([id]) =>
        draft.formatPicks[id] != null || !typeFormats[id]?.length,
      )),
      ...(schedule ? { schedule } : { cron: draft.cron.trim() }),
    };
    try {
      if (plan) {
        const r = await gql<{ updateContentPlan: PlanRow }>(
          `mutation G1UpdatePlan($id: ID!, $input: ContentPlanInput!) { updateContentPlan(id: $id, input: $input) { ${PLAN_FIELDS} } }`,
          { id: plan.id, input },
        );
        toast.success("План сохранён");
        onSaved(r.updateContentPlan, false);
      } else {
        const r = await gql<{ createContentPlan: PlanRow }>(
          `mutation G1CreatePlan($projectId: ID!, $input: ContentPlanInput!) { createContentPlan(projectId: $projectId, input: $input) { ${PLAN_FIELDS} } }`,
          { projectId, input },
        );
        toast.success("План создан");
        onSaved(r.createContentPlan, true);
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const nextRuns = preview?.nextRuns ?? [];

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden /> Все планы
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{plan ? plan.name : "Новый контент-план"}</h2>
        {plan && (
          <>
            <ShareButton
              title={plan.name}
              url={() => new URL(`${routes.plans(projectId)}/content-plan/${plan.id}`, window.location.origin).toString()}
            />
            <Button size="sm" onClick={onRun}>
              <Play className="mr-1.5 h-4 w-4" aria-hidden /> Сгенерировать сейчас
            </Button>
            <Button variant="ghost" size="sm" className="text-red-700 dark:text-red-300 hover:text-red-700 dark:hover:text-red-300" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Удалить
            </Button>
          </>
        )}
      </div>

      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v);
          if (plan) setUrlParams({ tab: v === "runs" ? "runs" : null });
        }}
      >
        <TabsList>
          <TabsTrigger value="form">Настройки</TabsTrigger>
          <TabsTrigger value="runs" disabled={!plan}>
            История запусков
          </TabsTrigger>
        </TabsList>

        <TabsContent value="form">
          <form onSubmit={save} className="space-y-6 rounded-xl border bg-card p-4 md:p-6">
            <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
              <Field label="Название" htmlFor="plan-name">
                <Input id="plan-name" value={draft.name} onChange={(e) => set("name", e.target.value)} required placeholder="Блог: экспертная статья" aria-invalid={badField === "name" || undefined} />
              </Field>
              <div className="flex h-10 items-center gap-2">
                <Switch id="plan-active" checked={draft.isActive} onCheckedChange={(v) => set("isActive", v)} />
                <Label htmlFor="plan-active">Активен</Label>
              </div>
            </div>

            <fieldset className="space-y-4">
              <legend className="mb-2 text-sm font-semibold">Расписание</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Частота" htmlFor="plan-frequency">
                  <Select value={draft.mode} onValueChange={(v) => setMode(v as Mode)}>
                    <SelectTrigger id="plan-frequency">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">Каждый день</SelectItem>
                      <SelectItem value="weekly">Каждую неделю</SelectItem>
                      <SelectItem value="monthly">Каждый месяц</SelectItem>
                      <SelectItem value="custom">Свой cron (для опытных)</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                {draft.mode !== "custom" ? (
                  <Field label="Время" htmlFor="plan-time" hint={`Таймзона проекта: ${timezone}`}>
                    <Input id="plan-time" type="time" value={draft.time} onChange={(e) => set("time", e.target.value)} required aria-invalid={badField === "time" || undefined} />
                  </Field>
                ) : (
                  <Field
                    label="Cron"
                    htmlFor="plan-cron"
                    hint={
                      <>
                        5 полей: минута, час, день месяца, месяц, день недели (0 = вс). Пример: <code>0 10 * * 1,4</code>. Таймзона: {timezone}.
                      </>
                    }
                  >
                    <Input id="plan-cron" value={draft.cron} onChange={(e) => set("cron", e.target.value)} className="font-mono" required aria-invalid={badField === "cron" || !!previewError || undefined} />
                  </Field>
                )}
              </div>

              {draft.mode === "weekly" && (
                <div className="space-y-1.5">
                  <span className="text-sm font-medium" id="plan-days-label">
                    Дни
                  </span>
                  <div role="group" aria-labelledby="plan-days-label" className="flex flex-wrap gap-x-4 gap-y-2">
                    {WEEKDAYS.map((d) => (
                      <label key={d.value} htmlFor={`plan-day-${d.value}`} className="flex cursor-pointer items-center gap-1.5 text-sm">
                        <Checkbox id={`plan-day-${d.value}`} checked={draft.weekdays.includes(d.value)} onCheckedChange={(c) => toggleDay(d.value, c === true)} />
                        {d.short}
                      </label>
                    ))}
                  </div>
                  {draft.weekdays.length === 0 && <p className="text-xs text-red-700 dark:text-red-300">Отметьте хотя бы один день</p>}
                </div>
              )}

              {draft.mode === "monthly" && (
                <Field label="Число месяца" htmlFor="plan-monthday" hint="Если в месяце нет такого числа (31-е), запуск пропускается." className="max-w-[12rem]">
                  <Input
                    id="plan-monthday"
                    type="number"
                    min={1}
                    max={31}
                    value={draft.monthDay}
                    onChange={(e) => set("monthDay", Math.min(31, Math.max(1, Number(e.target.value) || 1)))}
                  />
                </Field>
              )}

              <div className="rounded-lg bg-muted/50 px-3 py-2 text-sm" aria-live="polite">
                <span className="font-medium">Ближайшие запуски: </span>
                {previewLoading && !preview ? (
                  <span className="text-muted-foreground">считаем…</span>
                ) : previewError ? (
                  <span className="text-red-700 dark:text-red-300">{readError(previewError).message}</span>
                ) : nextRuns.length ? (
                  <span className="tabular-nums">{nextRuns.map((r) => formatRun(r, timezone)).join(" · ")}</span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
                {preview && (
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {describeSchedule(preview.schedule, preview.cron)}
                    {draft.mode !== "custom" && <> · cron: <code>{preview.cron}</code></>}
                  </span>
                )}
              </div>
            </fieldset>

            <fieldset className="space-y-4">
              <legend className="mb-2 text-sm font-semibold">Что делать агенту</legend>
              <Field label="Тема" htmlFor="plan-topic" hint={topics.length === 0 ? "В проекте нет тем: их можно завести в разделе «Темы»." : undefined}>
                <Select value={draft.topicId === null ? "none" : String(draft.topicId)} onValueChange={setTopic}>
                  <SelectTrigger id="plan-topic" className="sm:max-w-sm" aria-invalid={badField === "topicId" || undefined}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Без темы</SelectItem>
                    {topics.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        <span className="flex items-center gap-2">
                          <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: t.color ?? "#94A3B8" }} />
                          {t.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Задание агенту" htmlFor="plan-brief" hint="Это текст задания, которое план будет создавать при каждом запуске.">
                <Textarea
                  id="plan-brief"
                  rows={5}
                  value={draft.brief}
                  onChange={(e) => set("brief", e.target.value)}
                  required
                  placeholder="Напиши статью 5–8 тыс. знаков на тему недели, 2 фото…"
                  aria-invalid={badField === "brief" || undefined}
                />
              </Field>
              <Field label="Тип поста и площадки">
                <div className={cn(badField === "accountIds" && "rounded-md ring-1 ring-red-500")}>
                  {choices.loading ? (
                    requirePostType
                      ? <p className="text-sm text-muted-foreground">Загружаем типы постов…</p>
                      : <AccountMultiSelect groups={groups} value={draft.accountIds} onChange={(v) => set("accountIds", v)} />
                  ) : (
                    <PlatformChooser
                      projectId={projectId}
                      postTypes={choices.postTypes}
                      accounts={choices.accounts}
                      postTypeId={draft.postTypeId}
                      value={draft.accountIds}
                      onChange={(next) => setDraft((d) => ({ ...d, postTypeId: next.postTypeId, accountIds: next.accountIds }))}
                      typeOnly
                      requirePostType={requirePostType}
                      includeInactive
                    />
                  )}
                  {draft.postTypeId != null && (
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      Площадки, добавленные в тип позже, будут доступны при следующих запусках плана.
                    </p>
                  )}
                  <div className="mt-2">
                    <PrototypeSelect
                      accounts={choices.accounts}
                      selected={draft.accountIds}
                      value={draft.prototypeAccountId}
                      onChange={(v) => set("prototypeAccountId", v)}
                    />
                  </div>
                </div>
              </Field>
              <Field label={postType ? "Первый формат по площадкам" : "Формат по каналам"}>
                <ChannelFormats
                  accounts={choices.accounts}
                  selected={draft.accountIds}
                  value={firstFormats}
                  hint={postType ? "Остальные форматы можно заполнить в публикации после согласования." : undefined}
                  onPick={(id, format) => setDraft((d) => ({ ...d, formatPicks: { ...d.formatPicks, [id]: format } }))}
                />
                {choices.accounts.filter((account) => draft.accountIds.includes(account.id)).map((account) => {
                  const additional = (typeFormats[account.id] ?? []).filter((format) => format !== firstFormats[account.id]);
                  if (!additional.length) return null;
                  return <p key={account.id} className="text-xs text-muted-foreground">
                    {account.name} · ещё {additional.map((format) => formatLabel(account.socialNetwork, format)).join(", ")}
                  </p>;
                })}
              </Field>
              <Field label="Чанки" hint="Заготовки проекта для каждого запуска: логотипы, ссылки, шаблоны, промпты. Чанки с привязками подключаются сами.">
                <ChunkPicker
                  projectId={projectId}
                  value={draft.chunkIds}
                  onChange={(v) => set("chunkIds", v)}
                  target={{
                    accountIds: draft.accountIds.length ? [(draft.prototypeAccountId != null && draft.accountIds.includes(draft.prototypeAccountId) ? draft.prototypeAccountId : draft.accountIds[0])] : [],
                    topicId: draft.topicId,
                    postTypeId: draft.postTypeId,
                  }}
                  accountNames={Object.fromEntries(choices.accounts.map((a) => [a.id, a.name]))}
                  note={draft.accountIds.length > 1 ? "Для прототипа; следующие площадки получат и свои чанки." : undefined}
                />
              </Field>
              <Field label="Состав">
                <FormatPicker idPrefix="plan-format" value={draft.formats} onChange={(v) => set("formats", v)} />
              </Field>
            </fieldset>

            <fieldset className="space-y-4">
              <legend className="mb-2 text-sm font-semibold">Идеи и выбор</legend>
              <div className="flex items-start gap-2">
                <Switch id="plan-ideas-mode" checked={offersIdeas} onCheckedChange={(v) => set("ideasMode", v)} />
                <Label htmlFor="plan-ideas-mode" className="leading-snug">
                  Сначала предлагать идеи
                  <span className="block text-xs font-normal text-muted-foreground">
                    Агент приносит несколько идей, по выбранным пишет тексты для Telegram. Другие площадки — потом, из одобренного текста.
                  </span>
                </Label>
              </div>
              {offersIdeas && (
                <IdeaNumbers
                  idPrefix="plan"
                  ideas={draft.ideas}
                  picks={draft.picks}
                  askIdeas={draft.askIdeas}
                  onChange={(next) => setDraft((d) => ({ ...d, ...next }))}
                />
              )}
              {offersIdeas && !choices.loading && !hasTelegram && <p className="text-xs text-red-700 dark:text-red-300">{ideasError}</p>}
              <Field label="Скилы агента" htmlFor="plan-skills" hint="Агент запускает их перед тем, как писать: например, сборщик фидов.">
                <SkillsPicker value={draft.skills} onChange={(v) => set("skills", v)} available={runOptions.skills} />
              </Field>
              <ExecPicker idPrefix="plan" value={draft.exec} onChange={(v) => set("exec", v)} options={runOptions} />
            </fieldset>

            <FormError error={error} />

            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
              {!plan && <span className="mr-auto text-xs text-muted-foreground">«Сгенерировать сейчас» станет доступно после сохранения.</span>}
              <Button type="button" variant="outline" onClick={onBack} disabled={busy}>
                Отмена
              </Button>
              <Button type="submit" disabled={busy || !valid}>
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
                Сохранить
              </Button>
            </div>
          </form>
        </TabsContent>

        <TabsContent value="runs">{plan && <RunHistory projectId={projectId} planId={plan.id} reloadKey={started} timezone={timezone} />}</TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Удалить план «${plan?.name ?? ""}»?`}
        description={<p>План перестанет создавать задания. Уже созданные задания останутся.</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!plan) return;
          await gql(`mutation G1DeletePlan($id: ID!) { deleteContentPlan(id: $id) }`, { id: plan.id });
          toast.success("План удалён");
          onDeleted();
        }}
      />
    </div>
  );
}
