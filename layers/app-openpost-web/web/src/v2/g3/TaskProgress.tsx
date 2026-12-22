/*
 * The agent's progress on a task: its stage plan as a checklist, a progress bar, the current message,
 * «агент молчит» / «ждёт агента» warnings, and the work log. Used by the task card, the task list /
 * board and the publication editor (after edits went to the agent).
 */
import * as React from "react";
import { EXEC_FIELDS, ExecBadge, type GExec } from "@/v2/exec";
import { AlertTriangle, Bot, CheckCircle2, Circle, CircleDashed, CircleSlash, Info, Loader2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatAgo, formatShortDateTime, shortId } from "@/v2/format";
import { routes } from "@/v2/routes";
import { TASK_FIELDS, useGql, type GTask, type GTaskStage } from "./api";
import { QUESTION_FIELDS, QuestionCard, type GTaskQuestion } from "./Questions";

/** No sign of life from the holder for this long → «агент молчит». */
export const SILENT_AFTER_MIN = 10;
/** A due task nobody claimed for this long → «ждёт агента». */
export const WAITING_AFTER_MIN = 15;

/** Re-renders every `ms` so «N мин назад» and the silence checks stay current. */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

const minutesSince = (iso: string | null | undefined, now: Date) => (iso ? (now.getTime() - new Date(iso).getTime()) / 60_000 : 0);

export type TaskAlert = { kind: "silent" | "waiting" | "no_plan" | "question"; text: string } | null;

/** Is the task stuck? Claimed and silent, or due and unclaimed for long. */
export function taskAlert(task: GTask, now: Date): TaskAlert {
  if (task.openQuestionCount > 0 && (task.status === "claimed" || task.status === "pending")) {
    return { kind: "question", text: task.openQuestionCount > 1 ? `агент ждёт ответа на ${task.openQuestionCount} вопроса` : "агент ждёт вашего ответа" };
  }
  if (task.status === "claimed") {
    const last = task.lastActivityAt ?? task.claimedAt;
    if (minutesSince(last, now) >= SILENT_AFTER_MIN) return { kind: "silent", text: `агент молчит ${formatAgo(last!, now).replace(" назад", "")}` };
    if (!task.progress && minutesSince(task.claimedAt, now) >= 3) return { kind: "no_plan", text: "агент не прислал план работы" };
    return null;
  }
  if (task.status === "pending" && new Date(task.runAt).getTime() <= now.getTime()) {
    if (minutesSince(task.runAt, now) >= WAITING_AFTER_MIN) return { kind: "waiting", text: `ждёт агента ${formatAgo(task.runAt, now).replace(" назад", "")}` };
  }
  return null;
}

export function TaskAlertBadge({ alert, className }: { alert: TaskAlert; className?: string }) {
  if (!alert) return null;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300", className)}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden /> {alert.text}
    </span>
  );
}

function percentOf(task: GTask): number | null {
  if (task.status === "done") return 100;
  return task.progress?.percent ?? null;
}

export function ProgressBar({ percent, tone = "sky", className }: { percent: number | null; tone?: "sky" | "amber" | "emerald"; className?: string }) {
  const color = tone === "amber" ? "bg-amber-500" : tone === "emerald" ? "bg-emerald-500" : "bg-sky-500";
  return (
    <div
      className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
    >
      {percent == null ? (
        <div className={cn("h-full w-1/3 animate-pulse rounded-full opacity-60", color)} />
      ) : (
        <div className={cn("h-full rounded-full transition-all", color)} style={{ width: `${Math.max(2, percent)}%` }} />
      )}
    </div>
  );
}

function currentStage(task: GTask): GTaskStage | null {
  const p = task.progress;
  if (!p) return null;
  return p.stages.find((s) => s.key === p.current) ?? null;
}

/** One-line progress for lists and boards: «Монтаж · 3/8 · Склеиваю сцены» + bar. */
export function TaskProgressLine({ task, now, className }: { task: GTask; now: Date; className?: string }) {
  const alert = taskAlert(task, now);
  if (task.status !== "claimed" && !alert) return null;
  const p = task.progress;
  const stage = currentStage(task);
  const finished = p ? p.stages.filter((s) => s.status === "done" || s.status === "skipped").length : 0;
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      {task.status === "claimed" && (
        <>
          <ProgressBar percent={percentOf(task)} tone={alert ? "amber" : "sky"} />
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {p ? (
              <>
                {stage && <span className="shrink-0 font-medium text-foreground">{stage.title}</span>}
                {p.stages.length > 0 && <span className="shrink-0">{finished}/{p.stages.length}</span>}
                {p.message && <span className="truncate" title={p.message}>· {p.message}</span>}
              </>
            ) : (
              <span>агент взялся, плана пока нет</span>
            )}
          </div>
        </>
      )}
      <TaskAlertBadge alert={alert} />
    </div>
  );
}

const STAGE_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  pending: Circle,
  active: Loader2,
  done: CheckCircle2,
  skipped: CircleSlash,
  failed: XCircle,
};
const STAGE_TONE: Record<string, string> = {
  pending: "text-muted-foreground",
  active: "text-sky-600 dark:text-sky-400 animate-spin",
  done: "text-emerald-600 dark:text-emerald-400",
  skipped: "text-muted-foreground",
  failed: "text-red-600 dark:text-red-400",
};

function stageDuration(s: GTaskStage, now: Date): string | null {
  if (!s.startedAt) return null;
  const end = s.finishedAt ? new Date(s.finishedAt) : now;
  const sec = Math.max(0, Math.round((end.getTime() - new Date(s.startedAt).getTime()) / 1000));
  if (sec < 60) return `${sec} с`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} мин` : `${Math.floor(min / 60)} ч ${min % 60} мин`;
}

/** Full view for the task card: bar, message, stage checklist. */
export function TaskProgressPanel({ task, now }: { task: GTask; now: Date }) {
  const p = task.progress;
  const alert = taskAlert(task, now);
  const open = task.status === "pending" || task.status === "claimed";
  if (!p) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-muted-foreground">
          {task.status === "pending"
            ? "Задание в очереди: агент ещё не взял его."
            : task.status === "claimed"
              ? "Агент взял задание, но ещё не прислал план работы."
              : "Агент не присылал план и ход работы."}
        </p>
        <TaskAlertBadge alert={alert} />
      </div>
    );
  }
  const percent = percentOf(task);
  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{percent != null ? `${percent}%` : "идёт работа"}</span>
          <span title={formatShortDateTime(p.updatedAt)}>обновлено {formatAgo(p.updatedAt, now)}</span>
        </div>
        <ProgressBar percent={percent} tone={alert ? "amber" : task.status === "done" ? "emerald" : "sky"} />
      </div>
      {p.message && open && (
        <p className="flex items-start gap-2 rounded-md bg-sky-50 px-3 py-2 text-sky-950 dark:bg-sky-950/40 dark:text-sky-100">
          <Bot className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="whitespace-pre-wrap">{p.message}</span>
        </p>
      )}
      <TaskAlertBadge alert={alert} />
      {p.stages.length > 0 && (
        <ol className="space-y-1.5">
          {p.stages.map((s, i) => {
            const Icon = STAGE_ICON[s.status] ?? CircleDashed;
            const tone = s.status === "active" && !open ? STAGE_TONE.pending : STAGE_TONE[s.status];
            return (
              <li key={s.key} className={cn("flex items-start gap-2", s.status === "skipped" && "opacity-60")}>
                <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", tone)} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className={cn(s.status === "active" && "font-medium", s.status === "skipped" && "line-through")}>
                      {i + 1}. {s.title}
                    </span>
                    {stageDuration(s, now) && <span className="text-xs text-muted-foreground">{stageDuration(s, now)}</span>}
                  </div>
                  {s.note && s.status !== "pending" && <p className="truncate text-xs text-muted-foreground" title={s.note}>{s.note}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

// ---- log ------------------------------------------------------------------------------------

export interface GTaskLogEntry {
  id: string;
  attempt: number;
  kind: "status" | "plan" | "progress" | string;
  level: "info" | "warn" | "error" | string;
  stage: string | null;
  message: string;
  percent: number | null;
  data: Record<string, unknown> | null;
  actorType: string;
  userId: number | null;
  workerId: string | null;
  exec?: GExec | null;
  createdAt: string;
}

export const TASK_LOG_FIELDS = `id attempt kind level stage message percent data actorType userId workerId exec { ${EXEC_FIELDS} } createdAt`;

export function TaskLog({ entries, workerNames, stageTitles }: { entries: GTaskLogEntry[]; workerNames: Record<string, string>; stageTitles: Record<string, string> }) {
  if (!entries.length) return <p className="text-sm text-muted-foreground">Записей нет.</p>;
  const newest = [...entries].reverse();
  return (
    <ol className="space-y-0 text-sm">
      {newest.map((e, i) => {
        const prev = newest[i + 1];
        const newAttempt = prev && prev.attempt !== e.attempt;
        const who = e.actorType === "agent" ? (e.workerId != null && workerNames[e.workerId]) || "агент" : e.actorType === "user" ? "человек" : "OpenPost";
        const Icon = e.level === "error" ? XCircle : e.level === "warn" ? AlertTriangle : e.kind === "status" ? Info : Bot;
        const tone =
          e.level === "error" ? "text-red-600 dark:text-red-400" : e.level === "warn" ? "text-amber-600 dark:text-amber-400" : e.kind === "status" ? "text-muted-foreground" : "text-sky-600 dark:text-sky-400";
        const stages = e.kind === "plan" && Array.isArray(e.data?.stages) ? (e.data!.stages as Array<{ key: string; title: string }>) : null;
        const extra = e.data && !stages ? Object.fromEntries(Object.entries(e.data).filter(([k]) => k !== "stages" && k !== "exec")) : null;
        return (
          <li key={e.id}>
            <div className="flex gap-2 border-l py-1.5 pl-3">
              <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", tone)} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className={cn(e.kind === "status" && "text-muted-foreground")}>{e.message}</span>
                  {e.kind === "progress" && e.stage && <span className="rounded bg-muted px-1.5 text-xs">{stageTitles[e.stage] ?? e.stage}</span>}
                  {e.kind !== "status" && e.percent != null && <span className="text-xs text-muted-foreground">{e.percent}%</span>}
                </div>
                {stages && <p className="text-xs text-muted-foreground">План: {stages.map((s) => s.title).join(" → ")}</p>}
                {e.exec && <ExecBadge exec={e.exec} runner={e.workerId != null ? workerNames[e.workerId] : null} className="mt-0.5" />}
                {extra && Object.keys(extra).length > 0 && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted-foreground">данные</summary>
                    <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2">{JSON.stringify(extra, null, 2)}</pre>
                  </details>
                )}
                <div className="text-xs text-muted-foreground">
                  {formatShortDateTime(e.createdAt)} · {who}
                </div>
              </div>
            </div>
            {newAttempt && <div className="py-1 pl-3 text-xs font-medium text-muted-foreground">{prev.attempt ? `— попытка ${prev.attempt} —` : "— до первой попытки —"}</div>}
          </li>
        );
      })}
    </ol>
  );
}

// ---- the open task of a variant (publication editor) -----------------------------------------

const OPEN_TASK = `query G3OpenTask($id: ID!) { task(id: $id) { task { ${TASK_FIELDS} } questions { ${QUESTION_FIELDS} } } }`;

/** «Агент работает над правками»: the variant's open task with its progress and a link to the card. */
export function AgentWorkBanner({ taskId, projectId, compact }: { taskId: string; projectId: string; compact?: boolean }) {
  const state = useGql<{ task: { task: GTask; questions: GTaskQuestion[] } }>(OPEN_TASK, { id: taskId });
  const questions = (state.data?.task.questions ?? []).filter((q) => q.status === "open");
  const now = useNow();
  const task = state.data?.task.task;
  if (!task || (task.status !== "pending" && task.status !== "claimed")) return null;
  const stage = currentStage(task);
  const alert = taskAlert(task, now);
  const href = routes.task(projectId, task.id);
  if (compact) {
    return (
      <a href={href} className="inline-flex min-w-0 max-w-xs items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs hover:bg-muted" title={task.progress?.message ?? task.title}>
        {task.status === "claimed" ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-600" aria-hidden /> : <Circle className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="truncate">
          {task.status === "pending" ? "Ждёт агента" : stage ? stage.title : "Агент работает"}
          {task.progress?.percent != null && ` · ${task.progress.percent}%`}
        </span>
        {alert && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />}
        {questions.length > 0 && <span className="shrink-0 rounded bg-amber-500 px-1 text-[10px] font-semibold text-white">вопрос</span>}
      </a>
    );
  }
  return (
    <div className="space-y-1.5 rounded-md border border-sky-200 bg-sky-50/60 px-3 py-2 text-sm dark:border-sky-800 dark:bg-sky-950/30">
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="h-4 w-4 text-sky-700 dark:text-sky-300" aria-hidden />
        <span className="font-medium">
          {task.status === "pending" ? "Задание ждёт агента" : task.workerName ? `${task.workerName} работает` : "Агент работает"}
        </span>
        <a href={href} className="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-300">
          задание #{shortId(task.id)} →
        </a>
      </div>
      <TaskProgressLine task={task} now={now} />
      {questions.map((q) => (
        <QuestionCard key={q.id} q={q} onAnswered={state.reload} />
      ))}
    </div>
  );
}
