/* 6. Карточка задания (UI-v2 §6). Route /p/:projectId/tasks/:taskId */
import { asId } from "@/v2/url";
import { ExecBadge } from "@/v2/exec";
import { formatLabel, normalizeFormat } from "@/v2/formats";
import * as React from "react";
import { AlertTriangle, Ban, CheckCheck, ChevronDown, ExternalLink, Link2, RotateCcw, Shuffle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NetworkBadge, ReviewTimeline, ShareButton, TaskStatusBadge, TaskTypeBadge, VariantStatusBadge, useMediaViewer } from "@/components/v2";
import { navigate } from "@/lib/navigation";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { formatAgo, formatLongDateTime, formatShortDateTime, shortId } from "@/v2/format";
import type { VariantStatus } from "@/v2/types";
import {
  errorText,
  EVENT_FIELDS,
  gql,
  TASK_FIELDS,
  toEventDTO,
  useGql,
  workerNameMap,
  WORKER_FIELDS,
  type GAccount,
  type GReviewEvent,
  type GTask,
  type GWorker,
} from "@/v2/g3/api";
import {
  TaskCloseDialog,
  COMPLETE_TASK,
  HUMAN_TASK_TYPES,
  isLeaseStale,
  REASSIGN_TASK,
  retryTask,
  canRetryTask,
  WORKFLOW_TASK_TEXT,
  SourceBadge,
} from "@/v2/g3/tasks";
import { FeedbackReportView } from "@/v2/g3/FeedbackReport";
import { TASK_CHUNK_FIELDS, TaskChunkList, type TaskChunkRow } from "@/v2/chunks";
import { QUESTION_FIELDS, QuestionCard, type GTaskQuestion } from "@/v2/g3/Questions";
import { TASK_LOG_FIELDS, TaskAlertBadge, TaskLog, TaskProgressPanel, taskAlert, useNow, type GTaskLogEntry } from "@/v2/g3/TaskProgress";
import { CONNECTION_LABELS, ConfirmDialog, EmptyBlock, ErrorBlock, FORMAT_LABELS, LoadingBlock, Section, Spinner } from "@/v2/g3/ui";

const QUERY = `query G3Task($id: ID!) {
  task(id: $id) {
    task { ${TASK_FIELDS} madePublications { id name variants { id status account { id name socialNetwork } } } }
    project { id name agentPrompt }
    topic { id name prompt expectedOutput formats }
    accounts { id name socialNetwork category }
    variant { id status publicationId platformScheduledAt publishMode externalUrl errorReason account { id name socialNetwork } }
    currentRevision { id number content createdAt authorType }
    lastFeedback
    publication { id name rollup scheduledAt variants { id status account { id name socialNetwork } currentRevisionNumber errorReason externalUrl } }
    events { ${EVENT_FIELDS} }
    log { ${TASK_LOG_FIELDS} }
    questions { ${QUESTION_FIELDS} }
    chunks { ${TASK_CHUNK_FIELDS} }
  }
  workers { ${WORKER_FIELDS} }
}`;

interface Ctx {
  /** `madePublications`: an ideas run writes several posts. */
  task: GTask & {
    madePublications: Array<{ id: string; name: string; variants: Array<{ id: string; status: VariantStatus; account: { id: string; name: string; socialNetwork: string } | null }> }>;
  };
  project: { id: string; name: string; agentPrompt: string | null };
  topic: { id: string; name: string; prompt: string | null; expectedOutput: string | null; formats: string[] } | null;
  accounts: GAccount[];
  variant: {
    id: string;
    status: VariantStatus;
    publicationId: string;
    platformScheduledAt: string | null;
    publishMode: string;
    externalUrl: string | null;
    errorReason: string | null;
    account: GAccount | null;
  } | null;
  currentRevision: { id: string; number: number; content: string; createdAt: string; authorType: string } | null;
  lastFeedback: string | null;
  publication: {
    id: string;
    name: string;
    rollup: string;
    scheduledAt: string | null;
    variants: Array<{ id: string; status: VariantStatus; account: GAccount | null; currentRevisionNumber: number | null; errorReason: string | null; externalUrl: string | null }>;
  } | null;
  events: GReviewEvent[];
  log: GTaskLogEntry[];
  questions: GTaskQuestion[];
  chunks: TaskChunkRow[];
}

export default function TaskPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const taskId = asId(props.params.taskId);
  const state = useGql<{ task: Ctx; workers: GWorker[] }>(QUERY, taskId ? { id: taskId } : null);
  const ctx = state.data?.task;
  const title = ctx ? ctx.task.title : "Задание";

  return (
    <V2Page
      server={props}
      section="tasks"
      title={title}
      headerActions={taskId ? <ShareButton title={title} url={() => new URL(routes.task(projectId, taskId), window.location.origin).toString()} /> : undefined}
    >
      <a href={routes.tasks(projectId)} className="mb-3 inline-block text-sm text-muted-foreground hover:underline">
        ← Задания
      </a>
      {!taskId ? (
        <EmptyBlock title="Неверный номер задания" />
      ) : state.error && !state.data ? (
        <ErrorBlock message={state.error} onRetry={state.reload} />
      ) : !ctx ? (
        <LoadingBlock rows={8} />
      ) : (
        <TaskCard ctx={ctx} workers={state.data?.workers ?? []} now={props.now} onReload={state.reload} />
      )}
    </V2Page>
  );
}

function TaskCard({ ctx, workers, now, onReload }: { ctx: Ctx; workers: GWorker[]; now: string; onReload: () => void }) {
  const viewer = useMediaViewer();
  const { task } = ctx;
  const payload = (task.payload ?? {}) as Record<string, unknown>;
  const references = Array.isArray(payload.references) ? (payload.references as string[]) : [];
  const refMedia = Array.isArray(payload.referenceMediaIds) ? (payload.referenceMediaIds as string[]) : [];
  const formats = Array.isArray(payload.formats) ? (payload.formats as string[]) : [];
  const publishAt = typeof payload.publishAt === "string" ? payload.publishAt : null;
  const waiting = (payload.prototype as { restAccountIds?: string[] } | undefined)?.restAccountIds?.length ?? 0;
  const selection = payload.selection as { ideas: number; picks: number; ask: boolean } | undefined;
  const skills = Array.isArray(payload.skills) ? (payload.skills as string[]) : [];
  const stale = isLeaseStale(task, now);
  const workerNames = workerNameMap(workers);
  const currentWorker = workers.find((w) => w.id === (task.workerId ?? task.assignedWorkerId));
  const liveNow = useNow();
  const alert = taskAlert(task, liveNow);
  const stageTitles = Object.fromEntries((task.progress?.stages ?? []).map((s) => [s.key, s.title]));
  // Stage titles of earlier attempts (their plans are in the log).
  for (const e of ctx.log) {
    const stages = e.kind === "plan" && Array.isArray(e.data?.stages) ? (e.data!.stages as Array<{ key: string; title: string }>) : [];
    for (const s of stages) stageTitles[s.key] ??= s.title;
  }

  return (
    <div className="space-y-4">
      {/* header */}
      <section className="rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <TaskTypeBadge type={task.type} />
          <h1 className="min-w-0 text-lg font-semibold">{task.title}</h1>
          <span className="text-sm text-muted-foreground">#{shortId(task.id)}</span>
          <SourceBadge source={task.source} />
          {task.planId != null && (
            <a href={routes.plans(task.projectId)} className="text-xs text-sky-700 dark:text-sky-300 hover:underline">
              план #{shortId(task.planId)}
            </a>
          )}
          <div className="ml-auto">
            <TaskActionsBar task={task} workers={workers} onChanged={onReload} />
          </div>
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <Item label="Статус">
            <div className="flex flex-wrap items-center gap-2">
              <TaskStatusBadge status={task.status} />
              {stale && (
                <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> аренда истекла
                </span>
              )}
              {!stale && <TaskAlertBadge alert={alert} />}
            </div>
          </Item>
          <Item label="Агент">
            {task.workerName ?? (task.assignedWorkerId != null ? `#${shortId(task.assignedWorkerId)}` : "любой")}
            {task.status === "pending" && task.assignedWorkerId != null && <span className="text-muted-foreground"> (назначен)</span>}
            {currentWorker && <span className="text-muted-foreground"> · {CONNECTION_LABELS[currentWorker.connection] ?? currentWorker.connection}</span>}
            {currentWorker?.runner?.name && currentWorker.runner.name !== task.workerName && (
              <span className="block text-xs text-muted-foreground">раннер: {currentWorker.runner.name}</span>
            )}
          </Item>
          <Item label="Модель">
            {task.exec ? (
              <ExecBadge exec={task.exec} runner={task.workerName} />
            ) : task.workerId != null && task.attempt > 0 ? (
              <ExecBadge exec={null} missing />
            ) : task.requestedExec ? null : (
              "—"
            )}
            {task.requestedExec && task.requestedExec.label !== task.exec?.label && (
              <span className="block text-xs text-muted-foreground">просили: {task.requestedExec.label}</span>
            )}
          </Item>
          <Item label="Взял">
            {task.claimedAt ? `${formatShortDateTime(task.claimedAt)} (${formatAgo(task.claimedAt, now)})` : "—"}
          </Item>
          <Item label="Аренда до">
            {task.lockedUntil ? (
              <span className={stale ? "text-amber-700 dark:text-amber-300" : undefined}>
                {formatShortDateTime(task.lockedUntil)} ({formatAgo(task.lockedUntil, now)})
              </span>
            ) : (
              "—"
            )}
            {currentWorker?.lastSeenAt && (
              <span className="block text-xs text-muted-foreground">пульс агента: {formatAgo(currentWorker.lastSeenAt, liveNow)}</span>
            )}
            {task.status === "claimed" && task.lastActivityAt && (
              <span className="block text-xs text-muted-foreground">по заданию: {formatAgo(task.lastActivityAt, liveNow)}</span>
            )}
          </Item>
          <Item label="Попытка">
            {task.attempt} из {task.maxAttempts}
          </Item>
          <Item label="Запуск не раньше">{formatShortDateTime(task.runAt)}</Item>
          <Item label="Создано">{formatShortDateTime(task.createdAt)}</Item>
          <Item label="Завершено">{task.finishedAt ? formatShortDateTime(task.finishedAt) : "—"}</Item>
        </dl>
        {task.lastError && (
          <div role="alert" className="mt-3 flex gap-2 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-800 dark:text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 whitespace-pre-wrap break-words">
              <span className="font-medium">Ошибка: </span>
              {task.lastError}
            </span>
          </div>
        )}
        {/* The post's own error, when this run did not record it (OpenPost's sender, a later failure). */}
        {ctx.variant?.errorReason && ctx.variant.errorReason !== task.lastError && (
          <div role="alert" className="mt-3 flex gap-2 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-800 dark:text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 whitespace-pre-wrap break-words">
              <span className="font-medium">Ошибка публикации: </span>
              {ctx.variant.errorReason}
            </span>
          </div>
        )}
      </section>

      {ctx.questions.length > 0 && (
        <Section title="Вопросы агента" count={ctx.questions.length}>
          <div className="space-y-2">
            {[...ctx.questions].sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || b.id.localeCompare(a.id)).map((q) => (
              <QuestionCard key={q.id} q={q} onAnswered={onReload} />
            ))}
          </div>
        </Section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Ход работы">
          <TaskProgressPanel task={task} now={liveNow} />
        </Section>
        <Section title="Лог работы" count={ctx.log.length}>
          <div className="max-h-96 overflow-y-auto pr-1">
            <TaskLog entries={ctx.log} workerNames={workerNames} stageTitles={stageTitles} />
          </div>
        </Section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* brief */}
        <Section title="Задание">
          <div className="space-y-3 text-sm">
            {WORKFLOW_TASK_TEXT[task.type] && (
              <div className="rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-blue-950 dark:text-blue-100">
                <p>{WORKFLOW_TASK_TEXT[task.type]}</p>
                {ctx.variant?.platformScheduledAt && (
                  <p className="mt-1 text-xs">
                    Пост был запланирован на {formatLongDateTime(ctx.variant.platformScheduledAt)}
                    {ctx.variant.externalUrl && (
                      <>
                        {" · "}
                        <a href={ctx.variant.externalUrl} target="_blank" rel="noopener noreferrer" className="text-sky-700 dark:text-sky-300 hover:underline">
                          ссылка на площадке
                        </a>
                      </>
                    )}
                  </p>
                )}
              </div>
            )}
            {task.instructions ? (
              <p className="whitespace-pre-wrap">{task.instructions}</p>
            ) : WORKFLOW_TASK_TEXT[task.type] ? null : (
              <p className="text-muted-foreground">Без описания</p>
            )}
            {ctx.lastFeedback && (
              <div className="rounded-md border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/40 px-3 py-2">
                <span className="font-medium">Комментарий доработки: </span>
                {ctx.lastFeedback}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">Площадки:</span>
              {ctx.accounts.length ? ctx.accounts.map((a) => {
                const format = (payload.variantFormats as Record<string, string> | undefined)?.[a.id];
                return <NetworkBadge key={a.id} network={a.socialNetwork} label={format ? `${a.name} · ${formatLabel(a.socialNetwork, normalizeFormat(format))}` : a.name} size="sm" />;
              }) : <span>все</span>}
            </div>
            {waiting > 0 && (
              <p className="text-muted-foreground">
                {selection
                  ? `Сначала тексты для Telegram. Ещё площадок: ${waiting}. Одобрите текст и на странице этой публикации выберите, что делать дальше.`
                  : `Это прототип. Ещё площадок: ${waiting}. Когда вы его утвердите, на странице публикации выберете, что делать следующим.`}
              </p>
            )}
            {selection && (
              <p>
                <span className="text-muted-foreground">Идеи:</span> предложить {selection.ideas}, написать {selection.picks}
                {selection.ask ? " — по вашему выбору" : " — на выбор агента"}
              </p>
            )}
            {skills.length > 0 && (
              <p>
                <span className="text-muted-foreground">Скилы:</span> {skills.join(", ")}
              </p>
            )}
            {typeof payload.runNote === "string" && (
              <p className="whitespace-pre-wrap">
                <span className="text-muted-foreground">Пожелание к запуску:</span> {payload.runNote}
              </p>
            )}
            {ctx.topic && (
              <p>
                <span className="text-muted-foreground">Тема:</span> {ctx.topic.name}
              </p>
            )}
            {formats.length > 0 && (
              <p>
                <span className="text-muted-foreground">Форматы:</span>{" "}
                {formats.map((f) => FORMAT_LABELS[f as keyof typeof FORMAT_LABELS] ?? f).join(", ")}
              </p>
            )}
            {!WORKFLOW_TASK_TEXT[task.type] && (
              <p>
                <span className="text-muted-foreground">Опубликовать:</span> {publishAt ? formatLongDateTime(publishAt) : "как можно скорее"}
              </p>
            )}
            {(references.length > 0 || refMedia.length > 0) && (
              <div>
                <span className="text-muted-foreground">Референсы:</span>
                <ul className="mt-1 space-y-1">
                  {references.map((r) => (
                    <li key={r} className="flex items-center gap-1.5">
                      <Link2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <a href={r} target="_blank" rel="noopener noreferrer" className="truncate text-sky-700 dark:text-sky-300 hover:underline">
                        {r}
                      </a>
                    </li>
                  ))}
                </ul>
                {refMedia.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {refMedia.map((id, idx) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          if (viewer) {
                            viewer.openMedia({
                              items: refMedia.map((mid) => ({
                                id: mid,
                                url: `/media/${mid}`,
                                downloadUrl: `/media/${mid}?download=1`,
                                kind: "image",
                                name: `Референс #${shortId(mid)}`,
                              })),
                              index: idx,
                            });
                          } else {
                            window.open(`/media/${id}`, "_blank", "noopener,noreferrer");
                          }
                        }}
                        aria-label={`Открыть референс #${shortId(id)} на весь экран`}
                        className="block h-16 w-16 cursor-zoom-in overflow-hidden rounded border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <img src={`/media/${id}`} alt={`Референс #${shortId(id)}`} className="h-full w-full object-cover" loading="lazy" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <Collapsible>
              <CollapsibleTrigger className="group flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" aria-hidden />
                Снимок контекста агента (промпты проекта и темы, payload)
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 space-y-2 text-xs">
                <Snapshot label={`Промпт проекта «${ctx.project.name}»`} text={ctx.project.agentPrompt} />
                {ctx.topic && <Snapshot label={`Промпт темы «${ctx.topic.name}»`} text={ctx.topic.prompt} />}
                {ctx.topic?.expectedOutput && <Snapshot label="Ожидаемый результат" text={ctx.topic.expectedOutput} />}
                <div>
                  <div className="mb-1 font-medium">payload</div>
                  <pre className="max-h-64 overflow-auto rounded bg-muted p-2">{JSON.stringify(task.payload ?? {}, null, 2)}</pre>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </Section>

        {ctx.chunks.length > 0 && (
          <Section title="Чанки" count={ctx.chunks.length}>
            <TaskChunkList projectId={task.projectId} chunks={ctx.chunks} accounts={ctx.accounts} />
          </Section>
        )}

        {/* result */}
        <Section title="Результат">
          <ResultBlock ctx={ctx} />
        </Section>
      </div>

      <Section title="Журнал согласования" count={ctx.events.length}>
        {ctx.events.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {task.status === "pending" ? "Задание ждёт агента, записей пока нет." : "Записей нет."}
          </p>
        ) : (
          <ReviewTimeline events={ctx.events.map(toEventDTO)} workerNames={workerNames} newestFirst />
        )}
      </Section>
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function Snapshot({ label, text }: { label: string; text: string | null }) {
  return (
    <div>
      <div className="mb-1 font-medium">{label}</div>
      <p className="whitespace-pre-wrap rounded bg-muted p-2">{text?.trim() || "— не задан —"}</p>
    </div>
  );
}

function ResultBlock({ ctx }: { ctx: Ctx }) {
  const { task, publication } = ctx;
  const result = task.result && Object.keys(task.result).length ? task.result : null;
  const made = task.madePublications;
  if (!publication && !ctx.variant && !result && !made.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {task.status === "pending" || task.status === "claimed" ? "Агент ещё не прислал результат." : "Результата нет."}
      </p>
    );
  }
  return (
    <div className="space-y-3 text-sm">
      {made.length > 0 && (
        <ul className="divide-y rounded-md border">
          {made.map((p) => (
            <li key={p.id}>
              <a href={routes.publication(task.projectId, p.id)} className="flex flex-wrap items-center gap-2 px-3 py-2 hover:bg-muted/50">
                <span className="min-w-0 flex-1 font-medium text-sky-700 dark:text-sky-300">{p.name}</span>
                {p.variants.map((v) => (
                  <span key={v.id} className="flex items-center gap-1.5">
                    {v.account && <NetworkBadge network={v.account.socialNetwork} label={v.account.name} size="sm" />}
                    <VariantStatusBadge status={v.status} size="sm" />
                  </span>
                ))}
              </a>
            </li>
          ))}
        </ul>
      )}
      {publication && (
        <div>
          <a href={routes.publication(task.projectId, publication.id)} className="inline-flex items-center gap-1 font-medium text-sky-700 dark:text-sky-300 hover:underline">
            Публикация #{shortId(publication.id)} · {publication.name} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
          {publication.scheduledAt && <p className="text-xs text-muted-foreground">на {formatShortDateTime(publication.scheduledAt)}</p>}
          <ul className="mt-2 divide-y rounded-md border">
            {publication.variants.map((v) => (
              <li key={v.id} className={v.id === ctx.variant?.id ? "bg-sky-50/60 dark:bg-sky-950/40" : undefined}>
                <a href={routes.publication(task.projectId, publication.id, v.id)} className="flex flex-wrap items-center gap-2 px-3 py-2 hover:bg-muted/50">
                  {v.account ? <NetworkBadge network={v.account.socialNetwork} label={v.account.name} size="sm" /> : <span>Без площадки</span>}
                  {v.currentRevisionNumber != null && <span className="text-xs text-muted-foreground">ревизия {v.currentRevisionNumber}</span>}
                  <VariantStatusBadge status={v.status} size="sm" className="ml-auto" />
                  {v.errorReason && <span className="w-full text-xs text-red-700 dark:text-red-300">{v.errorReason}</span>}
                </a>
              </li>
            ))}
            {publication.variants.length === 0 && <li className="px-3 py-2 text-muted-foreground">Вариантов пока нет</li>}
          </ul>
        </div>
      )}
      {!publication && ctx.variant && (
        <a href={routes.publication(task.projectId, ctx.variant.publicationId, ctx.variant.id)} className="flex items-center gap-2 text-sky-700 dark:text-sky-300 hover:underline">
          Вариант #{shortId(ctx.variant.id)} <VariantStatusBadge status={ctx.variant.status} publishMode={ctx.variant.publishMode} size="sm" />
        </a>
      )}
      {ctx.currentRevision && (
        <p className="text-xs text-muted-foreground">
          Текущая ревизия {ctx.currentRevision.number} · {formatShortDateTime(ctx.currentRevision.createdAt)}
        </p>
      )}
      {result && task.type === "check_feedback" && task.status === "done" && <FeedbackReportView result={result} />}
      {result && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">Ответ агента (result)</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2">{JSON.stringify(result, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}

function TaskActionsBar({ task, workers, onChanged }: { task: GTask; workers: GWorker[]; onChanged: () => void }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [completeOpen, setCompleteOpen] = React.useState(false);
  const open = task.status === "pending" || task.status === "claimed";
  const humanTask = HUMAN_TASK_TYPES.has(task.type);
  const removal = task.type === "unschedule" && task.payload?.confirmRemoval === true;
  const finished = task.status === "failed" || task.status === "cancelled";
  const usable = workers.filter((w) => w.status === "active" && (!w.allowedProjectIds.length || w.allowedProjectIds.includes(task.projectId)));

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const reassign = (workerId: string | null) =>
    run("reassign", async () => {
      await gql(REASSIGN_TASK, { id: task.id, workerId });
      onChanged();
    });

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        {open && !humanTask && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={!!busy}>
                {busy === "reassign" ? <Spinner /> : <Shuffle aria-hidden />} Передать <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>Кому отдать задание</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => reassign(null)}>
                {task.status === "claimed" ? "Вернуть в очередь (любой агент)" : "Любой агент"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {usable.length === 0 && <div className="px-2 py-1.5 text-sm text-muted-foreground">Нет активных агентов</div>}
              {usable.map((w) => (
                <DropdownMenuItem key={w.id} onSelect={() => reassign(w.id)} disabled={w.id === (task.workerId ?? task.assignedWorkerId)}>
                  <span className="truncate">{w.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{CONNECTION_LABELS[w.connection] ?? w.connection}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {(open || (finished && removal)) && (
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setCompleteOpen(true)}>
            <CheckCheck aria-hidden /> {removal ? "Подтвердить снятие" : humanTask ? "Сделано" : "Завершить"}
          </Button>
        )}
        {finished && canRetryTask(task) && (
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run("retry", async () => navigate(await retryTask(task)))}>
            {busy === "retry" ? <Spinner /> : <RotateCcw aria-hidden />} Повторить
          </Button>
        )}
        {(open || task.status === "failed") && (
          <Button size="sm" variant="outline" className="text-red-700 dark:text-red-300" disabled={!!busy} onClick={() => setCancelOpen(true)}>
            <Ban aria-hidden /> {task.status === "failed" ? "Отклонить" : "Отменить"}
          </Button>
        )}
      </div>
      {error && <span className="max-w-sm text-right text-xs text-red-700 dark:text-red-300">{error}</span>}
      <TaskCloseDialog task={task} open={cancelOpen} onOpenChange={setCancelOpen} onChanged={onChanged} />
      <ConfirmDialog
        open={completeOpen}
        onOpenChange={setCompleteOpen}
        title={removal ? "Пост снят с площадки?" : humanTask ? "Отметить напоминание выполненным?" : "Отметить задание выполненным?"}
        description={
          removal
            ? "Проверьте отложенные и вышедшие посты на самой площадке. Подтвердите, только если прежний пост снят и не вышел. После этого вариант можно согласовать заново."
            : humanTask
            ? "Чтобы пост попал в учёт, он должен быть отмечен «Опубликовал вручную» со ссылкой. Комментарий сохранится в result.note."
            : "Используйте, если работа сделана вручную или агент сделал всё, но не закрыл задание. Комментарий сохранится в result.note."
        }
        confirmLabel={removal ? "Проверил, пост снят" : humanTask ? "Сделано" : "Завершить"}
        comment="optional"
        onConfirm={async (comment) => {
          await gql(COMPLETE_TASK, { id: task.id, result: { completedBy: "human", ...(comment && { note: comment }), ...(removal && { removed: true }) } });
          onChanged();
        }}
      />
    </div>
  );
}
