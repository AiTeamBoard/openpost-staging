import type { AccountPublishMode, ActorType, FeedbackCheck, ReviewAction, TaskStatus, TaskType, VariantStatus, WorkerStatus } from "./types";

/** Colour tones shared by all status badges. Classes live in components/v2/status/tones.ts. */
export type Tone = "neutral" | "info" | "progress" | "warning" | "revise" | "success" | "published" | "danger" | "muted" | "scheduled";

export interface StatusMeta {
  label: string;
  /** Glyph from the UI-v2 status table, for compact text contexts (tabs, CSV, notifications). */
  glyph: string;
  /** What the human sees (UI-v2 «Статусы варианта», column «Что видит человек»). */
  hint: string;
  tone: Tone;
}

export const VARIANT_STATUS_META: Record<VariantStatus, StatusMeta> = {
  draft: { label: "Черновик", glyph: "✎", hint: "Черновик, ещё не отправлен на согласование", tone: "neutral" },
  generating: { label: "Генерация", glyph: "⟳", hint: "Агент готовит", tone: "progress" },
  pending_review: { label: "На согласовании", glyph: "⏳", hint: "Ждёт решения человека", tone: "warning" },
  changes_requested: { label: "На доработке", glyph: "↺", hint: "Агент дорабатывает", tone: "revise" },
  approved: { label: "Утверждено", glyph: "✓", hint: "Утверждено, ждёт времени публикации", tone: "success" },
  rejected: { label: "Отклонено", glyph: "✕", hint: "Вариант снят с публикации", tone: "muted" },
  publishing: { label: "Публикуется", glyph: "🚀", hint: "Агент публикует", tone: "info" },
  scheduled: { label: "Запланировано", glyph: "🕒", hint: "Запланировано, ждёт времени выхода", tone: "scheduled" },
  published: { label: "Опубликовано", glyph: "✅", hint: "Опубликовано: ссылка, скриншот, время", tone: "published" },
  failed: { label: "Ошибка", glyph: "⚠", hint: "Требует помощи", tone: "danger" },
  cancelled: { label: "Отменено", glyph: "⦸", hint: "Вариант отменён", tone: "muted" },
};

export const TASK_STATUS_META: Record<TaskStatus, StatusMeta> = {
  pending: { label: "В очереди", glyph: "…", hint: "Ждёт, пока агент возьмёт задание", tone: "neutral" },
  claimed: { label: "Агент работает", glyph: "⟳", hint: "Агент взял задание", tone: "progress" },
  done: { label: "Готово", glyph: "✓", hint: "Задание выполнено", tone: "success" },
  failed: { label: "Ошибка", glyph: "⚠", hint: "Задание не выполнено", tone: "danger" },
  cancelled: { label: "Отменено", glyph: "⦸", hint: "Задание отменено", tone: "muted" },
};

export interface TaskTypeMeta {
  label: string;
  hint: string;
  tone: Tone;
}

export const TASK_TYPE_META: Record<TaskType, TaskTypeMeta> = {
  generate: { label: "Создание", hint: "generate: подготовить публикацию", tone: "info" },
  revise: { label: "Доработка", hint: "revise: доработать вариант по комментарию", tone: "revise" },
  publish: { label: "Публикация", hint: "publish: опубликовать утверждённый вариант", tone: "success" },
  update_listing: { label: "Карточка", hint: "update_listing: обновить карточку предприятия", tone: "neutral" },
  verify: { label: "Проверка выхода", hint: "verify: проверить, что запланированный пост вышел, и прислать ссылку", tone: "scheduled" },
  unschedule: { label: "Снять с площадки", hint: "unschedule: удалить пост из отложенных на площадке", tone: "warning" },
  check_feedback: { label: "Отзывы", hint: "check_feedback: прочитать новые комментарии и отзывы и прислать сводку", tone: "info" },
  manual: { label: "Вручную", hint: "manual: напоминание человеку — опубликовать на площадке, где пишет только человек", tone: "warning" },
  collect_stats: { label: "Системный сбор статистики", hint: "collect_stats: открыть вышедший пост и прислать его цифры", tone: "info" },
};

export const WORKER_STATUS_META: Record<WorkerStatus, StatusMeta> = {
  active: { label: "Активен", glyph: "●", hint: "Ключ действует", tone: "success" },
  paused: { label: "Пауза", glyph: "‖", hint: "Агент не получает задания", tone: "warning" },
  revoked: { label: "Отозван", glyph: "✕", hint: "Ключ отозван", tone: "muted" },
};

export const ACTOR_LABELS: Record<ActorType, string> = {
  user: "человек",
  agent: "агент",
  system: "система",
};

export interface ReviewActionMeta {
  label: string;
  tone: Tone;
}

/** Journal labels (ReviewEvent.action). */
export const REVIEW_ACTION_META: Record<ReviewAction, ReviewActionMeta> = {
  created: { label: "Вариант создан", tone: "neutral" },
  revision_added: { label: "Новая ревизия", tone: "info" },
  submitted: { label: "Отправлено на согласование", tone: "warning" },
  approved: { label: "Утверждено", tone: "success" },
  changes_requested: { label: "На доработку", tone: "revise" },
  rejected: { label: "Отклонено", tone: "muted" },
  approval_revoked: { label: "Утверждение отозвано", tone: "warning" },
  redo_requested: { label: "Сделать заново", tone: "revise" },
  publish_started: { label: "Публикация началась", tone: "info" },
  published: { label: "Опубликовано", tone: "published" },
  publish_failed: { label: "Ошибка публикации", tone: "danger" },
  manual_published: { label: "Опубликовано вручную", tone: "published" },
  reassigned: { label: "Передано другому агенту", tone: "neutral" },
  cancelled: { label: "Отменено", tone: "muted" },
  commented: { label: "Комментарий", tone: "neutral" },
  generation_started: { label: "Агент взял в работу", tone: "progress" },
  publish_returned: { label: "Публикация возвращена в очередь", tone: "warning" },
  generation_returned: { label: "Генерация не завершена", tone: "warning" },
  scheduled: { label: "Запланировано", tone: "scheduled" },
  unschedule_requested: { label: "Запрошено снятие с площадки", tone: "warning" },
  note_resolved: { label: "Ответ по метке на видео", tone: "neutral" },
  note_reopened: { label: "Метка на видео переоткрыта", tone: "warning" },
};

/** Unknown/new actions (e.g. a comment-only event) fall back to this. */
export const REVIEW_ACTION_FALLBACK: ReviewActionMeta = { label: "Комментарий", tone: "neutral" };

export function reviewActionMeta(action: string): ReviewActionMeta {
  return (REVIEW_ACTION_META as Record<string, ReviewActionMeta>)[action] ?? REVIEW_ACTION_FALLBACK;
}

/** Statuses after which nothing can be approved/published any more. */
export const TERMINAL_VARIANT_STATUSES: VariantStatus[] = ["published", "rejected", "cancelled"];

/**
 * Order used for «самый отстающий вариант» (UI-v2 §10: a publication sits in the column of its most
 * lagging variant). Lower = more behind.
 */
export const VARIANT_STATUS_ORDER: Record<VariantStatus, number> = {
  failed: 0,
  draft: 1,
  generating: 2,
  changes_requested: 3,
  pending_review: 4,
  approved: 5,
  publishing: 6,
  scheduled: 7,
  published: 8,
  rejected: 9,
  cancelled: 10,
};

export const PUBLISH_MODE_LABELS: Record<AccountPublishMode, string> = {
  agent: "Агент",
  openpost: "OpenPost",
  human: "Человек",
};

export const FEEDBACK_CHECK_LABELS: Record<FeedbackCheck, string> = {
  off: "Не проверять",
  daily: "Каждый день",
  twice_weekly: "2 раза в неделю (пн, чт)",
  weekly: "Раз в неделю (пн)",
  biweekly: "Раз в 2 недели",
};

/** Where a scheduled post waits, by the variant's publishMode. */
export const SCHEDULED_WHERE: Record<AccountPublishMode, string> = {
  agent: "на площадке (агент)",
  openpost: "в очереди OpenPost",
  human: "(публикует человек)",
};

/** Status hint that knows where a scheduled post sits («на площадке» vs «в очереди OpenPost»). */
export function variantStatusHint(status: VariantStatus, publishMode?: string | null): string {
  const meta = VARIANT_STATUS_META[status] ?? VARIANT_STATUS_META.draft;
  if (status === "scheduled" && (publishMode === "agent" || publishMode === "openpost")) {
    return `Запланировано ${SCHEDULED_WHERE[publishMode]}`;
  }
  return meta.hint;
}
