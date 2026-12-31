/* Task helpers shared by the task list/board (4) and the task card (6). */
import * as React from "react";
import { Bot, CalendarClock, Hand, User, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { NetworkIcon } from "@/components/v2";
import { formatAgo, isPast, shortId } from "@/v2/format";
import { routes } from "@/v2/routes";
import { gql, TASK_FIELDS, type GAccount, type GTask } from "./api";
import { ConfirmDialog, SOURCE_LABELS } from "./ui";
import { ExecBadge } from "@/v2/exec";

export const CANCEL_TASK = `mutation G3CancelTask($id: ID!) { cancelTask(id: $id) { ${TASK_FIELDS} } }`;
export const DISMISS_TASK = `mutation G3DismissTask($id: ID!) { dismissTask(id: $id) { id status } }`;
export const REASSIGN_TASK = `mutation G3ReassignTask($id: ID!, $workerId: ID) { reassignTask(id: $id, workerId: $workerId) { ${TASK_FIELDS} } }`;
export const COMPLETE_TASK = `mutation G3CompleteTask($id: ID!, $result: JSON) { completeTask(id: $id, result: $result) { ${TASK_FIELDS} } }`;
export const CREATE_TASK = `mutation G3CreateTask($input: CreateTaskInput!) { createTask(input: $input) { ${TASK_FIELDS} } }`;
const RETRY_PUBLISH = `mutation G3TaskRetryPublish($variantId: ID!) { retryPublish(variantId: $variantId) { id openTaskId } }`;

const SOURCE_ICONS = { plan: CalendarClock, auto: Zap, human: User } as const;

export function TaskCloseDialog({ task, open, onOpenChange, onChanged }: {
  task: GTask;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const dismiss = task.status === "failed";
  const action = dismiss ? "Отклонить задание" : "Отменить задание";
  const note = dismiss
    ? "Задание перейдёт в «Отменено». Ошибка сохранится в истории."
    : task.status === "claimed"
      ? "Сервер отзовёт задание у агента."
      : "Задание будет снято с очереди.";
  const publicationNote = (task.type === "publish" || task.type === "verify") && (dismiss || task.status === "claimed")
    ? " Если пост уже отправлен на площадку, проверьте его там."
    : "";
  return (
    <ConfirmDialog open={open} onOpenChange={onOpenChange} title={`${action}?`}
      description={`«${task.title}». ${note}${publicationNote}`} confirmLabel={action} destructive
      onConfirm={async () => {
        await gql(dismiss ? DISMISS_TASK : CANCEL_TASK, { id: task.id });
        onChanged();
      }} />
  );
}

export function SourceBadge({ source, className }: { source: string; className?: string }) {
  const Icon = SOURCE_ICONS[source as keyof typeof SOURCE_ICONS] ?? Hand;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)} title={`Источник: ${SOURCE_LABELS[source] ?? source}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {SOURCE_LABELS[source] ?? source}
    </span>
  );
}

export function AccountIcons({ ids, accounts, max = 5 }: { ids: string[]; accounts: Map<string, GAccount>; max?: number }) {
  if (!ids.length) return <span className="text-xs text-muted-foreground">все площадки</span>;
  const shown = ids.slice(0, max);
  return (
    <span className="inline-flex items-center gap-1">
      {shown.map((id) => {
        const a = accounts.get(id);
        return a ? (
          <span key={id} title={a.name}>
            <NetworkIcon network={a.socialNetwork} size="xs" decorative />
            <span className="sr-only">{a.name}</span>
          </span>
        ) : (
          <span key={id} className="text-xs text-muted-foreground">
            #{shortId(id)}
          </span>
        );
      })}
      {ids.length > max && <span className="text-xs text-muted-foreground">+{ids.length - max}</span>}
    </span>
  );
}

export function WorkerLabel({ task, className }: { task: GTask; className?: string }) {
  if (!task.workerName && task.assignedWorkerId == null) return <span className={cn("text-xs text-muted-foreground", className)}>любой агент</span>;
  return (
    <span className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-1 text-xs", className)}>
      <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{task.workerName ?? `#${shortId(task.workerId ?? task.assignedWorkerId)}`}</span>
      {task.status === "pending" && task.assignedWorkerId != null && <span className="text-muted-foreground">(назначен)</span>}
      {task.exec && <span className="block w-full min-w-0"><ExecBadge exec={task.exec} runner={task.workerName} className="min-w-0" /></span>}
    </span>
  );
}

/** A claimed task whose lease ran out: the agent went silent («аренда зависла»). */
export function isLeaseStale(task: GTask, now: string | Date): boolean {
  return task.status === "claimed" && !!task.lockedUntil && isPast(task.lockedUntil, now);
}

export function taskAge(task: GTask, now: string | Date): string {
  return formatAgo(task.finishedAt ?? task.claimedAt ?? task.createdAt, now);
}

export function taskHref(task: Pick<GTask, "projectId" | "id">): string {
  return routes.task(task.projectId, task.id);
}

/**
 * v3 workflow tasks (verify: check a platform-scheduled post went out; unschedule: remove it from
 * the platform). The workflow creates them; a human does not re-create them via createTask.
 */
export const WORKFLOW_TASK_TYPES: ReadonlySet<string> = new Set(["verify", "unschedule", "check_feedback", "manual"]);

/** Tasks only a human does (agents never get them): «Сделано» instead of «Завершить», no «Передать». */
export const HUMAN_TASK_TYPES: ReadonlySet<string> = new Set(["manual"]);

export function canRetryTask(task: Pick<GTask, "type" | "status" | "variantId">): boolean {
  return (
    (task.status === "failed" || task.status === "cancelled") &&
    !WORKFLOW_TASK_TYPES.has(task.type) &&
    !(task.type === "collect_stats" && task.variantId == null)
  );
}

/** What the agent does for a workflow task, in plain Russian. */
export const WORKFLOW_TASK_TEXT: Record<string, string> = {
  collect_stats: "Открыть вышедшие посты и прислать их статистику: просмотры, реакции, комментарии и остальное, что показывает площадка. Кнопка на посте даёт задание на один пост, расписание — одно на площадку в день. На площадке агент ничего не меняет.",
  verify: "Проверить, что запланированный пост вышел на площадке, и прислать ссылку (или сообщить об ошибке).",
  unschedule: "Удалить пост из отложенных на площадке: публикацию отменили или отозвали утверждение.",
  check_feedback:
    "Прочитать новые комментарии, отзывы и сообщения на площадке и прислать сводку: что нового и на что стоит ответить. Агент сам ничего не отвечает.",
  manual:
    "Напоминание для человека: на этой площадке пишет и публикует только человек. Опубликуйте сами, отметьте пост «Опубликовал вручную» со ссылкой и нажмите «Сделано».",
};

/**
 * «Повторить» a failed/cancelled task. There is no retryTask mutation: publish → retryPublish on its
 * variant (when the variant is in failed); everything else → a new task with the same inputs.
 * Returns the href to go to.
 */
export async function retryTask(task: GTask): Promise<string> {
  if (task.type === "publish" && task.variantId != null) {
    const r = await gql<{ retryPublish: { id: string; openTaskId: string | null } }>(RETRY_PUBLISH, { variantId: task.variantId });
    return r.retryPublish.openTaskId ? routes.task(task.projectId, r.retryPublish.openTaskId) : routes.tasks(task.projectId);
  }
  const p = (task.payload ?? {}) as Record<string, unknown>;
  const input: Record<string, unknown> = {
    projectId: task.projectId,
    type: task.type,
    title: task.title,
    instructions: task.instructions,
    accountIds: task.accountIds,
    topicId: typeof p.topicId === "string" ? p.topicId : null,
    formats: Array.isArray(p.formats) ? p.formats : null,
    publishAt: typeof p.publishAt === "string" && !isPast(p.publishAt) ? p.publishAt : null,
    references: Array.isArray(p.references) ? p.references : null,
    referenceMediaIds: Array.isArray(p.referenceMediaIds) ? p.referenceMediaIds : null,
    assignedWorkerId: task.assignedWorkerId,
    publicationId: task.publicationId,
    variantId: task.variantId,
  };
  const r = await gql<{ createTask: GTask }>(CREATE_TASK, { input });
  return routes.task(task.projectId, r.createTask.id);
}

export function useAccountsMap(accounts: GAccount[] | undefined | null) {
  return React.useMemo(() => new Map((accounts ?? []).map((a) => [a.id, a])), [accounts]);
}
