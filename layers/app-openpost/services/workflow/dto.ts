import type { AgentTaskModel } from "../../models/AgentTask.js";
import type { AgentTaskLogModel } from "../../models/AgentTaskLog.js";
import type { AgentTaskQuestionModel } from "../../models/AgentTaskQuestion.js";
import { parseProgress } from "./progress.js";
import type { PostVariantModel } from "../../models/PostVariant.js";
import type { PublicationModel } from "../../models/Publication.js";
import type { ReviewEventModel } from "../../models/ReviewEvent.js";
import type { VariantRevisionModel } from "../../models/VariantRevision.js";
import { revisionVideoOf } from "../video/revisionVideo.js";
import { normalizeFormat } from "../formats.js";
import type { VariantStatus } from "../../models/enums.js";
import type {
  PublicationDTO,
  PublicationRollup,
  ReviewEventDTO,
  RevisionDTO,
  TaskDTO,
  TaskLogEntryDTO,
  TaskQuestionDTO,
  VariantDTO,
} from "./contracts.js";

export const iso = (d: Date | string | null | undefined): string | null =>
  d == null ? null : (d instanceof Date ? d : new Date(d)).toISOString();

export const num = (v: unknown): number => Number(v);
export const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

/** JSON columns may come back as strings from some dialects. */
export function jsonArray(v: unknown): number[] {
  let value = v;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value.map(Number).filter((n) => Number.isFinite(n)) : [];
}

export function jsonObject(v: unknown): Record<string, unknown> {
  let value = v;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function toTaskDTO(t: AgentTaskModel): TaskDTO {
  return {
    id: num(t.id),
    projectId: num(t.projectId),
    type: t.type,
    status: t.status,
    title: t.title,
    instructions: t.instructions ?? null,
    planId: numOrNull(t.planId),
    publicationId: numOrNull(t.publicationId),
    variantId: numOrNull(t.variantId),
    accountIds: jsonArray(t.accountIds),
    payload: jsonObject(t.payload),
    runAt: iso(t.runAt)!,
    workerId: numOrNull(t.workerId),
    assignedWorkerId: numOrNull(t.assignedWorkerId),
    claimedAt: iso(t.claimedAt),
    lockedUntil: iso(t.lockedUntil),
    attempt: num(t.attempt),
    maxAttempts: num(t.maxAttempts),
    result: t.result == null ? null : jsonObject(t.result),
    lastError: t.lastError ?? null,
    createdAt: iso(t.createdAt)!,
    finishedAt: iso(t.finishedAt),
    progress: parseProgress(t.progress),
    lastActivityAt: iso(t.heartbeatAt ?? t.claimedAt),
  };
}

export function toQuestionDTO(q: AgentTaskQuestionModel): TaskQuestionDTO {
  const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
  const options = parse(q.options);
  const answer = parse(q.answer);
  return {
    id: num(q.id),
    taskId: num(q.taskId),
    projectId: num(q.projectId),
    workerId: numOrNull(q.workerId),
    header: q.header ?? null,
    question: q.question,
    options: Array.isArray(options) ? options : [],
    multiSelect: !!q.multiSelect,
    allowOther: !!q.allowOther,
    status: q.status,
    answer: answer && typeof answer === "object" ? answer : null,
    answeredByUserId: numOrNull(q.answeredByUserId),
    answeredAt: iso(q.answeredAt),
    createdAt: iso(q.createdAt)!,
  };
}

export function toTaskLogDTO(e: AgentTaskLogModel): TaskLogEntryDTO {
  return {
    id: num(e.id),
    taskId: num(e.taskId),
    attempt: num(e.attempt),
    kind: e.kind,
    level: e.level,
    stage: e.stage ?? null,
    message: e.message,
    percent: numOrNull(e.percent),
    data: e.data == null ? null : jsonObject(e.data),
    actorType: e.actorType,
    userId: numOrNull(e.userId),
    workerId: numOrNull(e.workerId),
    createdAt: iso(e.createdAt)!,
  };
}

export function toRevisionDTO(r: VariantRevisionModel): RevisionDTO {
  return {
    id: num(r.id),
    variantId: num(r.variantId),
    number: num(r.number),
    content: r.content,
    title: r.title ?? null,
    mediaIds: jsonArray(r.mediaIds),
    authorType: r.authorType,
    authorUserId: numOrNull(r.authorUserId),
    authorWorkerId: numOrNull(r.authorWorkerId),
    note: r.note ?? null,
    video: revisionVideoOf(r.video),
    createdAt: iso(r.createdAt)!,
  };
}

export function toEventDTO(e: ReviewEventModel): ReviewEventDTO {
  return {
    id: num(e.id),
    variantId: num(e.variantId),
    revisionId: numOrNull(e.revisionId),
    action: e.action,
    fromStatus: e.fromStatus ?? null,
    toStatus: e.toStatus ?? null,
    comment: e.comment ?? null,
    actorType: e.actorType,
    userId: numOrNull(e.userId),
    workerId: numOrNull(e.workerId),
    taskId: numOrNull(e.taskId),
    data: jsonObject(e.data),
    createdAt: iso(e.createdAt)!,
  };
}

export function toVariantDTO(
  v: PostVariantModel,
  extra: { currentRevisionNumber: number | null; openTaskId: number | null; publishMode?: VariantDTO["publishMode"] },
): VariantDTO {
  return {
    id: num(v.id),
    publicationId: num(v.publicationId),
    accountId: numOrNull(v.accountId),
    status: v.status,
    content: v.content,
    mediaIds: jsonArray(v.mediaIds),
    scheduledAt: iso(v.scheduledAt),
    currentRevisionId: numOrNull(v.currentRevisionId),
    currentRevisionNumber: extra.currentRevisionNumber,
    approvedRevisionId: numOrNull(v.approvedRevisionId),
    approvedAt: iso(v.approvedAt),
    approvedByUserId: numOrNull(v.approvedByUserId),
    externalUrl: v.externalUrl ?? null,
    screenshotMediaId: numOrNull(v.screenshotMediaId),
    publishedAt: iso(v.publishedAt),
    platformScheduledAt: iso(v.platformScheduledAt),
    publishMode: extra.publishMode ?? "agent",
    format: normalizeFormat(v.format),
    errorReason: v.errorReason ?? null,
    needsHuman: !!v.needsHuman,
    openTaskId: extra.openTaskId,
  };
}

/**
 * Publication status derived from its variants:
 *  - cancelled variants are ignored; no live variants → draft;
 *  - any failed → needs_help;
 *  - all live variants rejected → rejected (rejected ones are ignored below);
 *  - all published → published; some published → partially_published;
 *  - all approved/publishing/scheduled → approved (scheduled = queued on the platform or in
 *    OpenPost's sender, still in flight); all draft → draft; otherwise in_progress.
 */
export function computeRollup(statuses: VariantStatus[]): PublicationRollup {
  const live = statuses.filter((s) => s !== "cancelled");
  if (live.length === 0) return "draft";
  if (live.includes("failed")) return "needs_help";
  const active = live.filter((s) => s !== "rejected");
  if (active.length === 0) return "rejected";
  const published = active.filter((s) => s === "published").length;
  if (published === active.length) return "published";
  if (published > 0) return "partially_published";
  if (active.every((s) => s === "approved" || s === "publishing" || s === "scheduled")) return "approved";
  if (active.every((s) => s === "draft")) return "draft";
  return "in_progress";
}

export function toPublicationDTO(p: PublicationModel, variants: VariantDTO[]): PublicationDTO {
  return {
    id: num(p.id),
    projectId: num(p.projectId),
    name: p.name,
    topicId: numOrNull(p.rubricId),
    scheduledAt: iso(p.scheduledAt),
    rollup: computeRollup(variants.map((v) => v.status)),
    variants,
  };
}
