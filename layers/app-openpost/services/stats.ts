import { Op, UniqueConstraintError } from "sequelize";
import { AgentTaskModel } from "../models/AgentTask.js";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { PostStatModel } from "../models/PostStat.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { getServices } from "./registry.js";
import { scheduledPostsOf, scheduledProgress } from "./statsBatch.js";
import { WorkflowError, notFound, type Actor } from "./workflow/contracts.js";

/**
 * Statistics of published posts. Somebody opens the post on the platform (usually an agent with a browser, task
 * `collect_stats`) and reports what it showed; each report is one measurement, kept forever. Numbers are the
 * platform's totals at that moment. Nothing here touches the post. The button makes a task about one post, the
 * schedule (services/statsSchedule.ts) a task per platform with several.
 */

export const STAT_SOURCES = ["cabinet", "public", "api"] as const;
export type StatSource = (typeof STAT_SOURCES)[number];

export const STAT_COUNTS = ["views", "viewers", "likes", "comments", "shares", "saves", "clicks", "follows"] as const;
export type StatCount = (typeof STAT_COUNTS)[number];

export const STAT_LIMITS = { note: 2000, extraKeys: 60, extraKey: 80, extraValue: 300, count: 2_000_000_000, clockSkewMs: 5 * 60_000 } as const;

export type PostStatDTO = {
  id: string;
  variantId: string;
  taskId: string | null;
  measuredAt: string;
  source: StatSource;
  url: string | null;
  avgWatchSec: number | null;
  extra: Record<string, number | string> | null;
  note: string | null;
  authorName: string | null;
  createdAt: string;
} & Record<StatCount, number | null>;

export type PostStatInput = {
  variantId?: string | null;
  taskId?: string | null;
  measuredAt?: unknown;
  source?: unknown;
  url?: unknown;
  avgWatchSec?: unknown;
  extra?: unknown;
  note?: unknown;
} & Partial<Record<StatCount, unknown>>;

const invalid = (message: string, details?: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

export function postStatDTO(row: PostStatModel): PostStatDTO {
  const num = (v: unknown) => (v == null ? null : Number(v));
  const extra = typeof row.extra === "string" ? (JSON.parse(row.extra) as PostStatDTO["extra"]) : row.extra;
  return {
    id: String(row.id),
    variantId: String(row.variantId),
    taskId: row.taskId == null ? null : String(row.taskId),
    measuredAt: new Date(row.measuredAt).toISOString(),
    source: row.source as StatSource,
    url: row.url ?? null,
    ...(Object.fromEntries(STAT_COUNTS.map((k) => [k, num(row[k])])) as Record<StatCount, number | null>),
    avgWatchSec: num(row.avgWatchSec),
    extra: extra ?? null,
    note: row.note ?? null,
    authorName: row.authorName ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

// ---- input ---------------------------------------------------------------------------------

export function countOf(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > STAT_LIMITS.count) {
    throw invalid(`${field} must be a whole number ≥ 0 (leave it out when the platform does not show it)`, { field });
  }
  return value;
}

export function extraOf(value: unknown): Record<string, number | string> | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw invalid("extra must be an object: name → number or text", { field: "extra" });
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== null && v !== "");
  if (entries.length > STAT_LIMITS.extraKeys) throw invalid(`extra: at most ${STAT_LIMITS.extraKeys} values`, { field: "extra" });
  for (const [key, v] of entries) {
    if (!key.trim() || key.length > STAT_LIMITS.extraKey) throw invalid("extra: a name is empty or too long", { field: "extra" });
    const ok = (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= STAT_LIMITS.extraValue);
    if (!ok) throw invalid(`extra.${key} must be a number or a short text`, { field: "extra" });
  }
  return entries.length ? (Object.fromEntries(entries) as Record<string, number | string>) : null;
}

export function measuredAtOf(value: unknown, now: Date): Date {
  if (value === undefined || value === null) return now;
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw invalid("measuredAt must be an ISO date and time", { field: "measuredAt" });
  if (date.getTime() > now.getTime() + STAT_LIMITS.clockSkewMs) throw invalid("measuredAt is in the future", { field: "measuredAt" });
  return date;
}

function valuesOf(input: PostStatInput) {
  const counts = Object.fromEntries(STAT_COUNTS.map((k) => [k, countOf(input[k], k)])) as Record<StatCount, number | null>;
  let avgWatchSec: number | null = null;
  if (input.avgWatchSec !== undefined && input.avgWatchSec !== null) {
    const v = input.avgWatchSec;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 86_400) throw invalid("avgWatchSec must be seconds ≥ 0", { field: "avgWatchSec" });
    avgWatchSec = v;
  }
  const extra = extraOf(input.extra);
  if (input.note != null && typeof input.note !== "string") throw invalid("note must be a string", { field: "note" });
  const note = (input.note as string | null | undefined)?.trim() || null;
  if (note && note.length > STAT_LIMITS.note) throw invalid(`note is longer than ${STAT_LIMITS.note} characters`, { field: "note" });
  const source = input.source ?? "cabinet";
  if (!STAT_SOURCES.includes(source as StatSource)) throw invalid(`source must be one of: ${STAT_SOURCES.join(", ")}`, { field: "source" });
  if (input.url != null && (typeof input.url !== "string" || input.url.length > 2048)) throw invalid("url must be a link", { field: "url" });
  const empty = Object.values(counts).every((v) => v === null) && avgWatchSec === null && !extra && !note;
  if (empty) throw invalid("Nothing to record: give at least one number, or a note saying why there are none");
  return { ...counts, avgWatchSec, extra, note, source: source as StatSource, url: (input.url as string | null | undefined)?.trim() || null };
}

// ---- access --------------------------------------------------------------------------------

/** The variant, if the actor sees its project; NOT_FOUND otherwise (its existence must not leak). */
async function visibleVariant(actor: Actor, variantId: string) {
  const variant = await PostVariantModel.findByPk(variantId);
  const publication = variant && (await PublicationModel.findByPk(variant.publicationId));
  if (!variant || !publication) throw notFound("Variant");
  try {
    await getServices().access.assertProject(actor, String(publication.projectId));
  } catch (e) {
    if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Variant");
    throw e;
  }
  return { variant, publication };
}

/** The collect_stats task a report answers. An agent must hold it, as with every other task report. */
export async function reportableTask(actor: Actor, taskId: string) {
  const task = await AgentTaskModel.findByPk(taskId);
  if (!task) throw notFound("Task");
  try {
    await getServices().access.assertProject(actor, String(task.projectId));
  } catch (e) {
    if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Task");
    throw e;
  }
  if (task.type !== "collect_stats") throw invalid(`Task ${taskId} is a ${task.type} task, not collect_stats`, { taskId });
  if (actor.type === "agent" && (task.status !== "claimed" || task.workerId !== actor.workerId)) {
    throw new WorkflowError("LEASE_LOST", "This worker does not hold the task", { taskId });
  }
  return task;
}

export async function authorOf(actor: Actor) {
  if (actor.type === "agent") {
    const worker = await AgentWorkerModel.findByPk(actor.workerId, { attributes: ["id", "name"] });
    return { createdByUserId: null, createdByWorkerId: actor.workerId, authorName: worker?.name ?? null };
  }
  if (actor.type === "user") return { createdByUserId: actor.userId, createdByWorkerId: null, authorName: null };
  return { createdByUserId: null, createdByWorkerId: null, authorName: "system" };
}

// ---- operations ----------------------------------------------------------------------------

/**
 * Records one measurement. With `taskId` it also completes that collect_stats task. The same post and `measuredAt`
 * again overwrites the row (a repeated upload adds nothing).
 */
export async function reportPostStats(
  actor: Actor,
  input: PostStatInput,
  now: Date = new Date(),
): Promise<PostStatDTO & { postsLeft?: number; accountLeft?: boolean }> {
  const task = input.taskId ? await reportableTask(actor, input.taskId) : null;
  /** The posts of a scheduled task; empty for a task about one post. */
  const posts = task && task.variantId == null ? scheduledPostsOf(task.payload) : [];
  const variantId = input.variantId ?? (task?.variantId == null ? null : String(task.variantId));
  if (!variantId) {
    throw invalid(posts.length ? "variantId is required: the task lists several posts" : "variantId or taskId is required", { field: "variantId" });
  }
  if (task && (posts.length ? !posts.some((p) => p.variantId === variantId) : String(task.variantId) !== variantId)) {
    throw invalid("The task is about another post", { field: "variantId" });
  }
  const { variant } = await visibleVariant(actor, variantId);
  if (variant.status !== "published") {
    throw invalid(`The post is ${variant.status}, not published: there is nothing to measure`, { variantId });
  }
  const values = valuesOf(input);
  const measuredAt = measuredAtOf(input.measuredAt, now);
  const fields = {
    ...values,
    url: values.url ?? variant.externalUrl ?? null,
    taskId: task ? String(task.id) : null,
    ...(await authorOf(actor)),
  };
  let row = await PostStatModel.findOne({ where: { variantId, measuredAt } });
  if (row) await row.update(fields);
  else {
    try {
      row = await PostStatModel.create({ variantId, measuredAt, ...fields });
    } catch (e) {
      if (!(e instanceof UniqueConstraintError)) throw e;
      throw new WorkflowError("CONFLICT", "This measurement is being written right now; try again", { variantId });
    }
  }
  const stat = postStatDTO(row);
  if (task && posts.length) {
    // done with the last post of the list (and the account report, if requested)
    const progress = await scheduledProgress(String(task.id), task.payload);
    if (!progress.left.length && !progress.accountLeft && (task.status === "claimed" || task.status === "pending")) {
      await getServices().workflow.completeTask(actor, String(task.id), { posts: progress.reported });
    }
    return { ...stat, postsLeft: progress.left.length, ...(progress.collectAccount ? { accountLeft: progress.accountLeft } : {}) };
  }
  if (task && (task.status === "claimed" || task.status === "pending")) {
    const numbers = Object.fromEntries(STAT_COUNTS.filter((k) => stat[k] !== null).map((k) => [k, stat[k]]));
    await getServices().workflow.completeTask(actor, String(task.id), { statId: stat.id, ...numbers, ...(stat.note ? { note: stat.note } : {}) });
  }
  return stat;
}

/** Measurements of one post or of a whole project, newest first. */
export async function listPostStats(
  actor: Actor,
  filter: { variantId?: string | null; projectId?: string | null; limit?: number; offset?: number },
): Promise<{ items: PostStatDTO[]; total: number }> {
  const where: Record<string, unknown> = {};
  if (filter.variantId) {
    await visibleVariant(actor, filter.variantId);
    where.variantId = filter.variantId;
  } else if (filter.projectId) {
    await getServices().access.assertProject(actor, filter.projectId);
    const publications = await PublicationModel.findAll({ attributes: ["id"], where: { projectId: filter.projectId } });
    const variants = await PostVariantModel.findAll({ attributes: ["id"], where: { publicationId: { [Op.in]: publications.map((p) => p.id) } } });
    where.variantId = { [Op.in]: variants.map((v) => v.id) };
  } else {
    throw invalid("variantId or projectId is required");
  }
  const { rows, count } = await PostStatModel.findAndCountAll({
    where,
    order: [["measuredAt", "DESC"], ["id", "DESC"]],
    limit: Math.min(Math.max(filter.limit ?? 100, 1), 500),
    offset: Math.max(filter.offset ?? 0, 0),
  });
  return { items: rows.map(postStatDTO), total: count };
}

/** All measurements of these posts, oldest first, by variant id. The caller has already checked access to them. */
export async function statsOfVariants(variantIds: string[]): Promise<Map<string, PostStatDTO[]>> {
  const found = new Map<string, PostStatDTO[]>(variantIds.map((id) => [id, []]));
  const rows = await PostStatModel.findAll({ where: { variantId: { [Op.in]: variantIds } }, order: [["measuredAt", "ASC"], ["id", "ASC"]] });
  for (const row of rows) found.get(String(row.variantId))?.push(postStatDTO(row));
  return found;
}
