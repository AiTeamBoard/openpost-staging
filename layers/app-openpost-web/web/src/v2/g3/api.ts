/*
 * G3 data layer: GraphQL v2 fragments, row types and a tiny query hook. Shapes follow
 * layers/app-openpost/graphql/v2/schema.ts.
 */
import { asId } from "@/v2/url";
import { EXEC_FIELDS, RUNNER_FIELDS, type GExec, type GRunnerInfo, type GWorkerCapability } from "@/v2/exec";
import * as React from "react";
import { GraphQLClientError, graphqlRequest } from "@/lib/graphql";
import { useLiveRefresh } from "@/lib/live";
import type { ActorType, ReviewEventDTO, TaskStatus, TaskType, VariantStatus } from "@/v2/types";

// ---- types --------------------------------------------------------------------------------

export interface GAccount {
  id: string;
  name: string;
  socialNetwork: string;
  category: string;
  url?: string | null;
  isActive?: boolean;
  lastPublishedAt?: string | null;
  failedCount?: number;
  publishMode?: string | null;
  formats?: string[] | null;
  language?: string | null;
  audience?: { id: string; name: string; language: string | null } | null;
}

export interface GTask {
  id: string;
  projectId: string;
  type: TaskType;
  status: TaskStatus;
  title: string;
  instructions: string | null;
  planId: string | null;
  publicationId: string | null;
  variantId: string | null;
  accountIds: string[];
  payload: Record<string, unknown> | null;
  runAt: string;
  workerId: string | null;
  assignedWorkerId: string | null;
  workerName: string | null;
  claimedAt: string | null;
  lockedUntil: string | null;
  attempt: number;
  maxAttempts: number;
  result: Record<string, unknown> | null;
  lastError: string | null;
  createdAt: string;
  finishedAt: string | null;
  source: "plan" | "auto" | "human" | string;
  /** The agent's stage plan and where it is now; null until it reports. */
  progress: GTaskProgress | null;
  lastActivityAt: string | null;
  /** Agent questions waiting for a human answer. */
  openQuestionCount: number;
  /** What the runner reported it works on in the current attempt. */
  exec?: GExec | null;
  /** What a human asked the run to use. */
  requestedExec?: GExec | null;
}

export interface GTaskStage {
  key: string;
  title: string;
  status: "pending" | "active" | "done" | "skipped" | "failed" | string;
  startedAt: string | null;
  finishedAt: string | null;
  note: string | null;
}

export interface GTaskProgress {
  stages: GTaskStage[];
  current: string | null;
  percent: number | null;
  message: string | null;
  updatedAt: string;
}

export interface GMedia {
  id: string;
  projectId: string;
  variantId: string | null;
  name: string;
  kind: string;
  source: string;
  mimeType: string;
  size: number;
  status: string;
  url: string;
  previewUrl: string | null;
  generationPrompt: string | null;
  createdAt: string;
}

export interface GVariant {
  id: string;
  publicationId: string;
  publication: { id: string; name: string; scheduledAt: string | null; topicId: string | null };
  accountId: string | null;
  account: GAccount | null;
  status: VariantStatus;
  content: string;
  mediaIds: string[];
  scheduledAt: string | null;
  effectiveScheduledAt: string | null;
  currentRevisionNumber: number | null;
  externalUrl: string | null;
  screenshotMediaId: string | null;
  screenshotUrl: string | null;
  publishedAt: string | null;
  /** v3: when the post is queued to go out (status `scheduled`). */
  platformScheduledAt: string | null;
  /** v3: "agent" | "openpost". */
  publishMode: string;
  /** post | short | video | story | video_note */
  format?: string;
  errorReason: string | null;
  needsHuman: boolean;
  openTaskId: string | null;
  /** The latest publishing run (a task in any status). */
  lastRunTaskId: string | null;
  waitingSince: string | null;
}

/** The time a variant goes out: queued time for `scheduled`, else the planned time. */
export function plannedAt(v: Pick<GVariant, "status" | "platformScheduledAt" | "effectiveScheduledAt">): string | null {
  return (v.status === "scheduled" && v.platformScheduledAt) || v.effectiveScheduledAt;
}

export interface GWorker {
  id: string;
  name: string;
  status: string;
  connection: string;
  lastSeenAt: string | null;
  openTaskCount: number;
  allowedProjectIds: string[];
  runner?: GRunnerInfo | null;
  capabilities?: GWorkerCapability[];
}

export interface GTopic {
  id: string;
  name: string;
  color: string | null;
  prompt: string | null;
  expectedOutput: string | null;
  formats: string[];
}

export interface GNotification {
  id: string;
  /** Unique: review:<id> | task:<id>. */
  key: string;
  kind: string;
  createdAt: string;
  projectId: string;
  publicationId: string | null;
  publicationName: string | null;
  variantId: string | null;
  /** task_failed / task_error: the task. */
  taskId: string | null;
  taskTitle: string | null;
  accountId: string | null;
  accountName: string | null;
  socialNetwork: string | null;
  comment: string | null;
  actorType: string;
}

export interface GReviewEvent {
  id: string;
  variantId: string;
  revisionId: string | null;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  comment: string | null;
  actorType: string;
  userId: number | null;
  workerId: string | null;
  taskId: string | null;
  data: Record<string, unknown> | null;
  createdAt: string;
}

export interface GMediaUploadInfo {
  url: string;
  method: string;
  maxImageBytes: number;
  maxVideoBytes: number;
  allowedMimeTypes: string[];
}

// ---- fragments ----------------------------------------------------------------------------

export const ACCOUNT_FIELDS = `id name socialNetwork category url isActive lastPublishedAt failedCount publishMode formats language audience { id name language }`;

export const TASK_FIELDS = `id projectId type status title instructions planId publicationId variantId accountIds payload
  runAt workerId assignedWorkerId workerName claimedAt lockedUntil attempt maxAttempts result lastError createdAt finishedAt source
  lastActivityAt openQuestionCount exec { ${EXEC_FIELDS} } requestedExec { ${EXEC_FIELDS} } progress { current percent message updatedAt stages { key title status startedAt finishedAt note } }`;

export const VARIANT_FIELDS = `id publicationId publication { id name scheduledAt topicId } accountId
  account { id name socialNetwork category url } status content mediaIds scheduledAt effectiveScheduledAt currentRevisionNumber
  externalUrl screenshotMediaId screenshotUrl publishedAt platformScheduledAt publishMode format errorReason needsHuman openTaskId lastRunTaskId waitingSince`;

export const MEDIA_FIELDS = `id projectId variantId name kind source mimeType size status url previewUrl generationPrompt createdAt`;

export const WORKER_FIELDS = `id name status connection lastSeenAt openTaskCount allowedProjectIds ${RUNNER_FIELDS}`;

export const NOTIFICATION_FIELDS = `id key taskId taskTitle kind createdAt projectId publicationId publicationName variantId accountId accountName socialNetwork comment actorType`;

export const EVENT_FIELDS = `id variantId revisionId action fromStatus toStatus comment actorType userId workerId taskId data createdAt`;

// ---- errors -------------------------------------------------------------------------------

const CODE_MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "Сессия истекла, войдите снова",
  FORBIDDEN: "Нет доступа",
  NOT_FOUND: "Не найдено",
  INVALID_TRANSITION: "Действие недоступно в текущем статусе",
  CONFLICT: "Конфликт: данные уже изменились, обновите страницу",
  LEASE_LOST: "Агент уже не держит это задание",
};

/** Human-readable Russian error text; VALIDATION keeps the server message (it names the field). */
export function errorText(error: unknown): string {
  if (error instanceof GraphQLClientError) {
    const code = (error.errors?.[0] as { extensions?: { code?: string } } | undefined)?.extensions?.code;
    if (code && CODE_MESSAGES[code]) return `${CODE_MESSAGES[code]}${code === "INVALID_TRANSITION" ? ` (${error.message})` : ""}`;
    if (code === "VALIDATION") return `Проверьте данные: ${error.message}`;
    if (error.status === 0 || error.status >= 500) return "Сервер недоступен или ответил ошибкой, попробуйте ещё раз";
    return error.message;
  }
  if (error instanceof TypeError) return "Нет связи с сервером";
  if (error instanceof Error) return error.message;
  return "Неизвестная ошибка";
}

export const gql = graphqlRequest;

// ---- hook ---------------------------------------------------------------------------------

export interface QueryState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

/**
 * Runs `query` on mount and whenever `key` changes (stringified variables are a good key). Stale
 * responses (an older key) are dropped; `reload()` keeps the old data visible while refetching.
 */
export function useGql<T>(query: string, variables: Record<string, unknown> | null, key: string = JSON.stringify(variables)): QueryState<T> {
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [tick, setTick] = React.useState(0);
  const varsRef = React.useRef(variables);
  varsRef.current = variables;
  /** The next run comes from a live signal: refetch quietly, without the loading flag. */
  const silentRef = React.useRef(false);

  React.useEffect(() => {
    if (varsRef.current === null) {
      setLoading(false);
      return;
    }
    let alive = true;
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) setLoading(true);
    graphqlRequest<T>(query, varsRef.current)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      })
      // A failed quiet refetch keeps what is on screen.
      .catch((e) => alive && !silent && setError(errorText(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [query, key, tick]);

  const reload = React.useCallback(() => setTick((t) => t + 1), []);
  // Backend changes (agents, scheduler, other tabs) → quiet refetch.
  useLiveRefresh(() => {
    silentRef.current = true;
    setTick((t) => t + 1);
  }, variables !== null);
  return { data, error, loading, reload, setData };
}

// ---- media upload -------------------------------------------------------------------------

export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} КБ`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1).replace(".0", "")} МБ`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} ГБ`;
}

/** Client-side check against mediaUploadInfo; null = ok. */
export function checkUpload(file: File, info: GMediaUploadInfo | null): string | null {
  if (!info) return null;
  const type = file.type || "application/octet-stream";
  if (info.allowedMimeTypes.length && !info.allowedMimeTypes.includes(type)) {
    return `«${file.name}»: формат ${file.type || "неизвестен"} не поддерживается`;
  }
  const max = type.startsWith("video/") ? info.maxVideoBytes : info.maxImageBytes;
  if (max && file.size > max) return `«${file.name}»: файл больше ${formatBytes(max)}`;
  return null;
}

/** POST /api/media/upload?projectId=&name= with the raw body; returns the Media JSON. */
export async function uploadMedia(projectId: string, file: File): Promise<GMedia> {
  const url = `/api/media/upload?projectId=${projectId}&name=${encodeURIComponent(file.name)}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
  } catch {
    throw new Error(`«${file.name}»: нет связи с сервером`);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const b = body as { error?: string; message?: string } | null;
    const msg = res.status === 413 ? "файл слишком большой" : b?.message ?? `ошибка ${res.status}`;
    throw new Error(`«${file.name}»: ${msg}`);
  }
  return body as GMedia;
}

// ---- misc ---------------------------------------------------------------------------------

/** GReviewEvent → the DTO ReviewTimeline expects. */
export function toEventDTO(e: GReviewEvent): ReviewEventDTO {
  return {
    ...e,
    action: e.action as ReviewEventDTO["action"],
    fromStatus: e.fromStatus as VariantStatus | null,
    toStatus: e.toStatus as VariantStatus | null,
    actorType: e.actorType as ActorType,
    data: e.data ?? {},
  };
}

export function workerNameMap(workers: GWorker[] | undefined | null): Record<string, string> {
  const m: Record<string, string> = {};
  for (const w of workers ?? []) m[w.id] = w.name;
  return m;
}

export function snippet(text: string | null | undefined, max = 140): string {
  const t = (text ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Replace the query string without reloading (filters survive a refresh / are shareable). */
export function syncQuery(params: Record<string, string | number | null | undefined | string[]>): void {
  if (typeof window === "undefined") return;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v)) {
      if (v.length) sp.set(k, v.join(","));
    } else sp.set(k, String(v));
  }
  const qs = sp.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
}

export function qStr(query: Record<string, unknown>, key: string): string {
  const v = query[key];
  return typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : "";
}

export function qList(query: Record<string, unknown>, key: string): string[] {
  const s = qStr(query, key);
  return s ? s.split(",").filter(Boolean) : [];
}

export function qId(query: Record<string, unknown>, key: string): string | null {
  return asId(qStr(query, key));
}
