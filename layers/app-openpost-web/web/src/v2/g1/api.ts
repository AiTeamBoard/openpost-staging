/*
 * G1 data helpers: GraphQL v2 calls, readable errors (extensions.code), a tiny query hook and the
 * shapes the G1 screens read. Schema: layers/app-openpost/graphql/v2/schema.ts.
 */
import * as React from "react";
import { EXEC_FIELDS, RUNNER_FIELDS, type GExec, type GRunnerInfo, type GWorkerCapability } from "@/v2/exec";
import { GraphQLClientError, graphqlRequest } from "@/lib/graphql";
import { useLiveRefresh } from "@/lib/live";

export const gql = graphqlRequest;

// ---- errors ------------------------------------------------------------------------------

const CODE_LABELS: Record<string, string> = {
  UNAUTHENTICATED: "Сессия истекла, войдите заново",
  NOT_FOUND: "Не найдено",
  FORBIDDEN: "Нет доступа",
  VALIDATION: "Проверьте поля",
  CONFLICT: "Конфликт: данные уже изменились",
  INVALID_TRANSITION: "Это действие сейчас недоступно",
  LEASE_LOST: "Задание уже у другого агента",
  INTERNAL_SERVER_ERROR: "Ошибка сервера",
};

export interface ReadableError {
  /** Russian headline from the code. */
  title: string;
  /** Server message (English, technical). */
  message: string;
  code: string | null;
  /** extensions.details.field, when the server names the bad field. */
  field: string | null;
  /** extensions.details.taskId: the task that stands in the way. */
  taskId: string | null;
}

interface ErrorItemWithExtensions {
  message: string;
  extensions?: { code?: string; details?: { field?: string; taskId?: string } };
}

export function readError(error: unknown): ReadableError {
  if (error instanceof GraphQLClientError) {
    const first = (error.errors?.[0] ?? null) as ErrorItemWithExtensions | null;
    const code = first?.extensions?.code ?? (error.status === 401 ? "UNAUTHENTICATED" : null);
    const field = first?.extensions?.details?.field ?? null;
    const taskId = first?.extensions?.details?.taskId ?? null;
    return {
      title: (code && CODE_LABELS[code]) || "Запрос не выполнен",
      message: first?.message ?? error.message,
      code,
      field,
      taskId,
    };
  }
  if (error instanceof TypeError) {
    return { title: "Нет связи с сервером", message: error.message, code: null, field: null, taskId: null };
  }
  return { title: "Ошибка", message: error instanceof Error ? error.message : String(error), code: null, field: null, taskId: null };
}

/** One line for toasts: «Проверьте поля: name is required (VALIDATION)». */
export function errorText(error: unknown): string {
  const e = readError(error);
  return `${e.title}: ${e.message}${e.code ? ` (${e.code})` : ""}`;
}

// ---- query hook --------------------------------------------------------------------------

export interface QueryState<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

/** Runs `query` on mount, when `deps` change and on live backend changes; keeps the previous data while reloading. */
export function useGql<T>(query: string, variables: Record<string, unknown> | undefined, deps: React.DependencyList): QueryState<T> {
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState<unknown>(null);
  const [loading, setLoading] = React.useState(true);
  const seq = React.useRef(0);
  const varsRef = React.useRef(variables);
  varsRef.current = variables;

  const run = React.useCallback(async (silent: boolean) => {
    const n = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const result = await gql<T>(query, varsRef.current);
      if (n === seq.current) {
        setData(result);
        setError(null);
      }
    } catch (e) {
      // A failed quiet refetch keeps what is on screen.
      if (n === seq.current && !silent) setError(e);
    } finally {
      if (n === seq.current) setLoading(false);
    }
    // `deps` are the caller's: they say when `variables` changed.
  }, [query, ...deps]);

  const reload = React.useCallback(() => run(false), [run]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  // Backend changes (agents, scheduler, other tabs) → quiet refetch, no loading flicker.
  useLiveRefresh(() => void run(true));

  return { data, error, loading, reload, setData };
}

// ---- shapes ------------------------------------------------------------------------------

export interface ProjectCounters {
  tasksOpen: number;
  pendingReview: number;
  needsHelp: number;
  publishedLast7d: number;
}

export interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  agentPrompt: string | null;
  timezone: string;
  notifyTelegramChatIds: string[];
  statsSchedule: { enabled: boolean; time: string; includeAccounts: boolean; accountFrequency: string };
  createdAt: string;
  updatedAt: string;
  counters: ProjectCounters;
  networks: string[];
  nextPlanRunAt: string | null;
}

export const PROJECT_FIELDS = `id name description agentPrompt timezone notifyTelegramChatIds statsSchedule { enabled time includeAccounts accountFrequency } createdAt updatedAt
  counters { tasksOpen pendingReview needsHelp publishedLast7d } networks nextPlanRunAt`;

export interface ProjectInput {
  name?: string;
  description?: string | null;
  agentPrompt?: string | null;
  timezone?: string;
  notifyTelegramChatIds?: string[];
  statsSchedule?: { enabled: boolean; time?: string; includeAccounts?: boolean; accountFrequency?: string };
}

export interface AccountRow {
  id: string;
  projectId: string;
  name: string;
  socialNetwork: string;
  category: string;
  url: string | null;
  postingDescription: string | null;
  cadence: string | null;
  isActive: boolean;
  /** Our own channel; false — someone else's community we only post into. */
  isOwn: boolean;
  lastPublishedAt: string | null;
  failedCount: number;
  /** v3: "agent" | "openpost" (OpenPost's own sender); v4: "human" (only a person writes and posts). */
  publishMode: string;
  /** The audience the account speaks to; null = none chosen. */
  audienceId?: string | null;
  audience?: { id: string; name: string; language: string | null } | null;
  /** v4: language of the posts — the audience's (ru, en, es…); read-only. */
  language: string | null;
  /** v4: the readers' timezone; null = the project's. */
  timezone: string | null;
  /** v4: best posting time HH:MM in the account's timezone. */
  postTime: string | null;
  /** v4: how often the agent checks comments/reviews (FEEDBACK_CHECKS). */
  feedbackCheck: string;
  feedbackNextAt: string | null;
  feedbackLastAt: string | null;
  /** v3: a sender (Telegram bot) is stored for the account. The token itself is never returned. */
  senderConfigured: boolean;
  /** Telegram: the bot's business connection for stories is stored. */
  storiesConfigured?: boolean;
  /** Formats the platform has (post | short | video | story | video_note), first = default. */
  formats?: string[];
}

export const ACCOUNT_FIELDS = `id projectId name socialNetwork category url postingDescription cadence isActive isOwn lastPublishedAt failedCount
  publishMode senderConfigured storiesConfigured formats audienceId audience { id name language } language timezone postTime feedbackCheck feedbackNextAt feedbackLastAt`;

export interface AccountGroupRow {
  category: string;
  accounts: AccountRow[];
}

export interface AudienceRuleRow {
  audienceIds?: string[];
  categories?: string[];
  networks?: string[];
}

export interface TopicRow {
  id: string;
  projectId: string;
  name: string;
  color: string | null;
  prompt: string | null;
  description: string | null;
  expectedOutput: string | null;
  formats: string[];
  accountIds: string[];
  excludedAccountIds: string[];
  selectionMode: "accounts" | "rules";
  audienceRules: AudienceRuleRow[];
  networkFormats: Record<string, string[]>;
  variantFormats: Record<string, string[]>;
  mediaPresets: string[];
  isDefault: boolean;
}

export const TOPIC_FIELDS = `id projectId name color prompt description expectedOutput formats accountIds excludedAccountIds selectionMode audienceRules networkFormats variantFormats mediaPresets isDefault`;

export interface PlanSchedule {
  frequency: "daily" | "weekly" | "monthly";
  time: string;
  weekdays: number[] | null;
  monthDay: number | null;
}

export interface TaskRow {
  id: string;
  type: string;
  status: string;
  title: string;
  createdAt: string;
  finishedAt: string | null;
  lastError: string | null;
  workerName: string | null;
  publicationId: string | null;
}

export const TASK_FIELDS = `id type status title createdAt finishedAt lastError workerName publicationId`;

export interface PlanRow {
  id: string;
  projectId: string;
  name: string;
  isActive: boolean;
  cron: string;
  schedule: PlanSchedule | null;
  brief: string;
  /** Ideas a run proposes and posts it writes; 1 and 1 = writes straight away. */
  ideas: number;
  picks: number;
  /** Ask which ideas to take before writing. */
  askIdeas: boolean;
  /** Skills of the runner every run uses. */
  skills: string[];
  /** What every run is made with; null = the agent decides. */
  exec: GExec | null;
  topicId: string | null;
  topic: { id: string; name: string; color: string | null } | null;
  /** Bound post type: the plan posts to its platforms minus excludedAccountIds. */
  postTypeId: string | null;
  postType: { id: string; name: string } | null;
  excludedAccountIds: string[];
  prototypeAccountId: string | null;
  variantFormats: Record<string, string>;
  accountIds: string[];
  /** Chunks every run attaches (on top of the auto ones). */
  chunkIds: string[];
  /** Effective platforms (from the post type when bound). */
  accounts: Array<{ id: string; name: string; socialNetwork: string }>;
  formats: string[];
  lastRunAt: string | null;
  nextRunAt: string | null;
  nextRuns: string[];
}

export const PLAN_FIELDS = `id projectId name isActive cron schedule { frequency time weekdays monthDay } brief ideas picks askIdeas skills exec { ${EXEC_FIELDS} } topicId
  topic { id name color } postTypeId postType { id name } excludedAccountIds prototypeAccountId variantFormats accountIds chunkIds accounts { id name socialNetwork } formats lastRunAt nextRunAt nextRuns`;

export interface WorkerRow {
  id: string;
  name: string;
  keyPrefix: string;
  status: "active" | "paused" | "revoked";
  allowedProjectIds: string[];
  lastSeenAt: string | null;
  connection: "online" | "offline" | "never";
  openTaskCount: number;
  createdAt: string;
  ownerId?: number | null;
  /** "consult": the key only reads and answers ChatGPT in «Беседы»; null — a full agent. */
  scope?: string | null;
  /** The owner lets it act in their name: verdicts, answers, browser sign-in. */
  actsForOwner?: boolean;
  runner?: GRunnerInfo | null;
  capabilities?: GWorkerCapability[];
}

export const WORKER_FIELDS = `id name keyPrefix status allowedProjectIds lastSeenAt connection openTaskCount createdAt scope actsForOwner ownerId ${RUNNER_FIELDS}`;

export interface IssuedKey {
  worker: WorkerRow;
  key: string;
  header: string;
  mcpUrl: string;
}

// ---- labels ------------------------------------------------------------------------------

export const FORMAT_LABELS: Record<string, string> = {
  text: "Текст",
  image: "Картинка",
  video: "Видео",
  carousel: "Карусель",
  article: "Статья",
  story: "Сторис",
  poll: "Опрос",
  thread: "Ветка",
  video_note: "Кружок",
};

export function formatLabel(format: string): string {
  return FORMAT_LABELS[format] ?? format;
}

/** Empty string → null (optional text fields). */
export function blankToNull(value: string): string | null {
  const v = value.trim();
  return v ? v : null;
}
