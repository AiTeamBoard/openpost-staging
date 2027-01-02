import { isId } from "../../models/ids.js";
import { Op, literal, type Transaction, type WhereOptions } from "sequelize";
import { adaptationBrief, buildAdaptPlan, defaultAdaptationBrief, type AdaptRequest } from "../adaptPlan.js";
import { findTopic, postFormatPlan, topicAccountIds, type PostFormatPlan } from "../topics.js";
import { AccountModel } from "../../models/Account.js";
import { AudienceModel } from "../../models/Audience.js";
import { audienceSnapshot } from "../audiences.js";
import { prototypeOf } from "../prototype.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentTaskLogModel, type TaskLogKind, type TaskLogLevel } from "../../models/AgentTaskLog.js";
import { AgentTaskQuestionModel, type QuestionOption } from "../../models/AgentTaskQuestion.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostStatModel } from "../../models/PostStat.js";
import { collectAccountOf, scheduledPostsOf, scheduledProgress } from "../statsBatch.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { RubricModel } from "../../models/Rubric.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";
import { VideoNoteModel } from "../../models/VideoNote.js";
import {
  TASK_STATUSES,
  TASK_TYPES,
  type AccountPublishMode,
  type ActorType,
  type ReviewAction,
  type TaskStatus,
  type TaskType,
  type VariantStatus,
} from "../../models/enums.js";
import { normalizePublishMode, type VariantFormat } from "../../models/enums.js";
import { formatFor, formatLabel, formatsOf, normalizeFormat, safeFieldsOf, variantFormatsOf } from "../formats.js";
import { variantReadiness } from "../readiness.js";
import {
  activeAccounts, checkAdaptation, checkLoadedAccounts, checkReviewTarget, checkSavedAccounts,
  checkTaskDestinations, checkTaskVariant, destination, needsTargetReview, queuedExternally,
  reviewTarget, reviewTargetVersion,
} from "./destinations.js";
import { createProjectAccess } from "./access.js";
import { normalizeRevisionVideo } from "../video/revisionVideo.js";
import { notesOfVariant, openNotesBrief, visibleWhere } from "../video/notes.js";
import { normalizeFeedbackReport } from "./feedback.js";
import { validateBuildFile, validateBuildOptions, videoBuildOf, type VideoBuild } from "./videoBuild.js";
import { ChunkModel } from "../../models/Chunk.js";
import { CHUNK_RULES, CHUNK_TASK_TYPES, chunkIdsInput, chunkNotesOf, chunkRequestsInput, pickChunks, pinsOf, resolvePins } from "../chunks.js";
import { applyProgress, execInput, isVideoTask, normalizeProgressInput, notesMedia, parseProgress, reportingInstructions } from "./progress.js";
import { ExecInputError, normalizeExec, readExec, sameExec, type ExecProfile } from "../exec.js";
import {
  TEXT_CHUNK_KINDS,
  ideasQuestion,
  madeByTask,
  normalizeSkills,
  planHistory,
  selectionOf,
  selectionRules,
  selectionState,
  MAX_IDEAS,
  type Selection,
} from "../contentIdeas.js";
import {
  ENV_DEFAULTS,
  WorkflowError,
  canTransition,
  forbidden,
  notFound,
  type Actor,
  type AgentActor,
  type CreatePublicationInput,
  type AskQuestionInput,
  type CreateTaskInput,
  type ProjectAccess,
  type PublicationDTO,
  type PublishResultInput,
  type ReviewEventDTO,
  type RevisionInput,
  type UpdatePublicationInput,
  type ScheduledInput,
  type TaskContext,
  type UserActor,
  type VariantDTO,
  type WorkflowService,
} from "./contracts.js";
import { iso, jsonArray, jsonObject, num, numOrNull, toEventDTO, toPublicationDTO, toRevisionDTO, toTaskDTO, toQuestionDTO, toTaskLogDTO, toVariantDTO, idOf, idOrNull } from "./dto.js";
import { taskListConditions } from "./taskFilters.js";

export interface WorkflowServiceOptions {
  now?: () => Date;
  /** Lease length; default `TASK_LEASE_SECONDS` env, then ENV_DEFAULTS. */
  leaseSeconds?: number;
  access?: ProjectAccess;
  /** Verify task delay after the platform-scheduled time; default `VERIFY_GRACE_MINUTES` env, then ENV_DEFAULTS. */
  verifyGraceMinutes?: number;
}

/**
 * Journal actions not (yet) in REVIEW_ACTIONS; the column is a plain string.
 * Requested for enums.ts: "generation_returned" (generating → previous status when the
 * generation task ended without a submit).
 */
type JournalAction = ReviewAction | "generation_returned";

/** Tasks whose claim moves the variant into `generating`. */
const GENERATION_TASKS: TaskType[] = ["revise", "generate", "update_listing"];
/** Task types only a human does (closed in the UI). */
const HUMAN_TASKS: TaskType[] = ["manual"];

/**
 * TODO(contracts): VARIANT_TRANSITIONS has no system edge out of `generating` back to where the
 * generation started (only generating → draft for "user"). Until contracts.ts gains
 * `generating: { changes_requested: ["system"], draft: ["system"], rejected: ["system"] }`,
 * these system-only edges are allowed here and used only by returnGeneratingVariant.
 */
const LOCAL_SYSTEM_EDGES: Partial<Record<VariantStatus, VariantStatus[]>> = {
  generating: ["changes_requested", "draft", "rejected"],
};

const OPEN_TASK: TaskStatus[] = ["pending", "claimed"];
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

// ---- low-level helpers ---------------------------------------------------------------------

function db() {
  const s = AgentTaskModel.sequelize;
  if (!s) throw new Error("OpenPost models are not initialised");
  return s;
}

/**
 * SQLite (tests, small installs) has one shared connection, so concurrent transactions would
 * interleave on it. Serialise them per Sequelize instance; Postgres runs them concurrently and
 * relies on row locks + conditional updates.
 */
const sqliteQueues = new WeakMap<object, Promise<unknown>>();
const DEADLOCK_ATTEMPTS = 3;

/** Postgres `deadlock_detected` (40P01), as surfaced by Sequelize's DatabaseError. */
export function isDeadlock(e: unknown): boolean {
  const err = e as { parent?: { code?: string }; original?: { code?: string }; code?: string } | null;
  return !!err && (err.parent?.code === "40P01" || err.original?.code === "40P01" || err.code === "40P01");
}

/**
 * Task paths (claim, complete/fail/release/cancel, lease expiry) lock the task row and then the
 * variant row, while approve/addRevision/revoke lock the variant and then update its tasks. The
 * claim path locks the variant first; for the rest Postgres may pick a deadlock victim, which is
 * retried here (the whole transaction body is re-run, so it must only depend on DB state).
 */
export async function withDeadlockRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= DEADLOCK_ATTEMPTS || !isDeadlock(e)) throw e;
    }
  }
}

export function runTx<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
  const s = db();
  if (s.getDialect() !== "sqlite") return withDeadlockRetry(() => s.transaction(fn));
  const prev = sqliteQueues.get(s) ?? Promise.resolve();
  const run = prev.then(() => s.transaction(fn));
  sqliteQueues.set(s, run.catch(() => undefined));
  return run;
}

/**
 * Atomic claim: flips one pending task to claimed only if it is still pending. Returns false
 * when another worker got there first. Exported for tests.
 */
export async function tryClaimTask(
  taskId: string,
  workerId: string,
  now: Date,
  lockedUntil: Date,
  transaction?: Transaction,
): Promise<boolean> {
  const [affected] = await AgentTaskModel.update(
    {
      status: "claimed",
      workerId,
      claimedAt: now,
      heartbeatAt: now,
      lockedUntil,
      progress: null,
      exec: null,
      attempt: literal("attempt + 1"),
    },
    {
      where: {
        id: taskId,
        status: "pending",
        runAt: { [Op.lte]: now },
        [Op.or]: [{ assignedWorkerId: null }, { assignedWorkerId: workerId }],
      },
      transaction,
    },
  );
  return affected === 1;
}

export function actorFields(actor: Actor): { actorType: ActorType; userId: number | null; workerId: string | null } {
  if (actor.type === "user") return { actorType: "user", userId: actor.userId, workerId: null };
  if (actor.type === "agent") return { actorType: "agent", userId: null, workerId: actor.workerId };
  return { actorType: "system", userId: null, workerId: null };
}

/** Journal mark of a verdict or edit an agent made in the person's name. */
function delegateData(actor: Actor): { delegateWorkerId?: string } {
  return actor.type === "user" && actor.delegate ? { delegateWorkerId: actor.delegate.workerId } : {};
}

function assertActor(actor: Actor): void {
  if (!actor || typeof actor !== "object" || !["user", "agent", "system"].includes((actor as Actor).type)) {
    throw forbidden("Unknown actor");
  }
}

/** Runtime guard: the TS signature says UserActor, but adapters may pass anything. */
function assertHuman(actor: Actor): asserts actor is UserActor {
  assertActor(actor);
  if (actor.type !== "user") throw forbidden("Only a human can do this");
  // The human's AI assistant is a user actor too, but a verdict is the person's own click.
  if (actor.via === "assistant") throw forbidden("Only a human can do this: the assistant cannot approve, reject or answer for you");
}

function assertAgent(actor: Actor): asserts actor is AgentActor {
  assertActor(actor);
  if (actor.type !== "agent") throw forbidden("Only an agent worker can do this");
}

function validation(message: string, details?: Record<string, unknown>) {
  return new WorkflowError("VALIDATION", message, details);
}

function invalidTransition(from: VariantStatus, to: VariantStatus, actor: ActorType) {
  return new WorkflowError("INVALID_TRANSITION", `Variant cannot go ${from} → ${to} (${actor})`, { from, to, actor });
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw validation(`${field} is required`, { field });
  return value.trim();
}

function pageOf(limit?: number, offset?: number) {
  const l = Math.min(Math.max(Number(limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const o = Math.max(Number(offset ?? 0) || 0, 0);
  return { limit: l, offset: o };
}

function maxDate(a: Date, b: Date | null | undefined): Date {
  return b && b.getTime() > a.getTime() ? b : a;
}

// ---- journal + transitions (also used by the OpenPost sender, ./sender.ts) -------------------

export async function journal(
  t: Transaction,
  e: {
    variantId: string;
    action: JournalAction;
    from: VariantStatus | null;
    to: VariantStatus | null;
    actor: Actor;
    revisionId?: string | null;
    taskId?: string | null;
    comment?: string | null;
    data?: Record<string, unknown>;
    /** Record a system-driven change but keep who triggered it. */
    asSystem?: boolean;
  },
): Promise<ReviewEventModel> {
  const f = actorFields(e.actor);
  return ReviewEventModel.create(
    {
      variantId: e.variantId,
      action: e.action as ReviewAction,
      fromStatus: e.from,
      toStatus: e.to,
      actorType: e.asSystem ? "system" : f.actorType,
      userId: f.userId,
      workerId: f.workerId,
      revisionId: e.revisionId ?? null,
      taskId: e.taskId ?? null,
      comment: e.comment ?? null,
      // An agent acting for the person: the event is theirs, and says through whom.
      data: { ...(e.data ?? {}), ...delegateData(e.actor) },
    },
    { transaction: t },
  );
}

/**
 * The only place a variant's status changes. Checks VARIANT_TRANSITIONS, saves the variant
 * (with any other pending field changes) and writes the journal row in the same transaction.
 */
export async function move(
  t: Transaction,
  variant: PostVariantModel,
  to: VariantStatus,
  actor: Actor,
  action: JournalAction,
  extra: { comment?: string | null; taskId?: string | null; data?: Record<string, unknown>; asSystem?: boolean } = {},
): Promise<void> {
  const from = variant.status;
  const actorType: ActorType = extra.asSystem ? "system" : actorFields(actor).actorType;
  const localEdge = actorType === "system" && action === "generation_returned" && !!LOCAL_SYSTEM_EDGES[from]?.includes(to);
  if (!canTransition(from, to, actorType) && !localEdge) throw invalidTransition(from, to, actorType);
  variant.status = to;
  await variant.save({ transaction: t });
  await journal(t, {
    variantId: idOf(variant.id),
    action,
    from,
    to,
    actor,
    revisionId: idOrNull(variant.currentRevisionId),
    taskId: extra.taskId,
    comment: extra.comment,
    data: extra.data,
    asSystem: extra.asSystem,
  });
}

// ---- publish modes / OpenPost's own sender ------------------------------------------------------

/** Who publishes to the account (no account → the agent). */
export async function publishModeOf(accountId: string | null | undefined, t?: Transaction): Promise<AccountPublishMode> {
  if (accountId == null) return "agent";
  const account = await AccountModel.findByPk(accountId, { attributes: ["id", "publishMode"], transaction: t });
  return normalizePublishMode(account?.publishMode);
}

export { normalizePublishMode };

/**
 * The OpenPost sender's claim on a variant (`automationFlags.openpostSend`), set by
 * claimForSend (./sender.ts) under the variant row lock and cleared when the send ends.
 */
export interface SendMarker {
  token: string;
  claimedAt: string;
  until: string;
}

export function sendMarkerOf(variant: PostVariantModel): SendMarker | null {
  const marker = jsonObject(variant.automationFlags).openpostSend as SendMarker | undefined;
  return marker && typeof marker === "object" && typeof marker.token === "string" ? marker : null;
}

export function setSendMarker(variant: PostVariantModel, marker: SendMarker | null): void {
  const flags = { ...jsonObject(variant.automationFlags) };
  if (marker) flags.openpostSend = marker;
  else delete flags.openpostSend;
  variant.automationFlags = flags;
}

/** A human change to a variant OpenPost is sending right now would race the send. */
function assertNotSending(variant: PostVariantModel) {
  if (sendMarkerOf(variant)) {
    throw new WorkflowError("CONFLICT", "OpenPost is sending this post right now; try again in a minute", { variantId: idOf(variant.id) });
  }
}

/** Tasks that put the post out: the variant's status and error come from them. */
const RUN_TASK_TYPES: TaskType[] = ["publish", "verify", "unschedule", "manual"];

/** VariantDTOs with revision numbers, open task and last run ids and the account's publish mode. */
export async function variantDTOsFor(variants: PostVariantModel[], t?: Transaction): Promise<VariantDTO[]> {
  if (variants.length === 0) return [];
  const revIds = variants.map((v) => v.currentRevisionId).filter((x): x is string => x != null);
  const revs = revIds.length
    ? await VariantRevisionModel.findAll({ attributes: ["id", "number"], where: { id: { [Op.in]: revIds } }, transaction: t })
    : [];
  const revNum = new Map(revs.map((r) => [idOf(r.id), num(r.number)]));
  const tasks = await AgentTaskModel.findAll({
    attributes: ["id", "variantId", "type", "status"],
    where: {
      variantId: { [Op.in]: variants.map((v) => v.id) },
      [Op.or]: [{ status: { [Op.in]: OPEN_TASK } }, { type: { [Op.in]: RUN_TASK_TYPES } }],
    },
    order: [["id", "ASC"]],
    transaction: t,
  });
  const open = new Map<string, string>();
  const lastRun = new Map<string, string>();
  for (const task of tasks) {
    // latest wins
    // reading the statistics is not work on the post: no «the agent is working» on it
    if ((OPEN_TASK as readonly string[]).includes(task.status) && task.type !== "collect_stats") open.set(idOf(task.variantId), idOf(task.id));
    if (RUN_TASK_TYPES.includes(task.type)) lastRun.set(idOf(task.variantId), idOf(task.id));
  }
  const accountIds = [...new Set(variants.map((v) => v.accountId).filter((x): x is string => x != null).map(String))];
  const accounts = accountIds.length
    ? await AccountModel.findAll({ attributes: ["id", "publishMode"], where: { id: { [Op.in]: accountIds } }, transaction: t })
    : [];
  const modes = new Map(accounts.map((a) => [idOf(a.id), normalizePublishMode(a.publishMode)]));
  return variants.map((v) =>
    toVariantDTO(v, {
      currentRevisionNumber: v.currentRevisionId == null ? null : revNum.get(idOf(v.currentRevisionId)) ?? null,
      openTaskId: open.get(idOf(v.id)) ?? null,
      lastRunTaskId: lastRun.get(idOf(v.id)) ?? null,
      publishMode: v.accountId == null ? "agent" : modes.get(idOf(v.accountId)) ?? "agent",
    }),
  );
}

/** VERIFY_GRACE_MINUTES (0 allowed). */
function envMinutes(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// ---- task work log ----

async function appendLog(
  t: Transaction | undefined,
  task: AgentTaskModel,
  actor: Actor,
  entry: { kind: TaskLogKind; message: string; level?: TaskLogLevel; stage?: string | null; percent?: number | null; data?: Record<string, unknown> | null },
) {
  const f = actorFields(actor);
  await AgentTaskLogModel.create(
    {
      taskId: task.id,
      projectId: task.projectId,
      attempt: num(task.attempt ?? 0),
      kind: entry.kind,
      level: entry.level ?? "info",
      stage: entry.stage ?? null,
      message: entry.message,
      percent: entry.percent ?? null,
      data: entry.data ?? null,
      actorType: f.actorType,
      userId: f.userId,
      workerId: f.workerId,
    },
    { transaction: t },
  );
}

/** Lifecycle line: created / claimed / done / failed / back to the queue / cancelled. */
export async function logStatus(t: Transaction | undefined, task: AgentTaskModel, actor: Actor, event: TaskStatus | "created", reason?: string | null) {
  const why = reason ? `: ${reason}` : "";
  const messages: Record<string, [string, TaskLogLevel]> = {
    created: ["Задание создано", "info"],
    claimed: [`Агент взял задание (попытка ${num(task.attempt)} из ${num(task.maxAttempts)})`, "info"],
    pending: [`Возвращено в очередь${why}`, reason ? "warn" : "info"],
    done: ["Задание выполнено", "info"],
    failed: [`Не выполнено${why}`, "error"],
    cancelled: [`Отменено${why}`, "warn"],
  };
  const [message, level] = messages[event] ?? [`Статус: ${event}${why}`, "info"];
  await appendLog(t, task, actor, { kind: "status", stage: event, message, level });
  // A closed task asks nothing any more (a task back in the queue keeps its questions).
  if (event === "done" || event === "failed" || event === "cancelled") {
    await AgentTaskQuestionModel.update({ status: "cancelled" }, { where: { taskId: task.id, status: "open" }, transaction: t });
  }
}

/**
 * generating → the status the generation started from, when the task that moved the variant into
 * `generating` ends (or goes back to pending) without the variant being submitted.
 *  - `terminal` (task done/failed/cancelled): back to draft, changes_requested or (redo) rejected.
 *  - not terminal (task back to pending; its next claim moves the variant again): only
 *    draft/changes_requested — a claim can't move rejected → generating, so a pending redo
 *    task keeps its variant in generating.
 */
export async function returnGeneratingVariant(t: Transaction, task: AgentTaskModel, reason: string, terminal: boolean) {
  if (!GENERATION_TASKS.includes(task.type) || task.variantId == null) return;
  const variant = await PostVariantModel.findByPk(task.variantId, { transaction: t, lock: t.LOCK.UPDATE });
  if (!variant || variant.status !== "generating") return;
  const entered = await ReviewEventModel.findOne({
    // Intermediate saves are generating → generating. Only an actual transition tells us where to return.
    where: { variantId: variant.id, toStatus: "generating", fromStatus: { [Op.ne]: "generating" } },
    order: [["id", "DESC"]],
    transaction: t,
  });
  if (!entered || idOrNull(entered.taskId) !== idOf(task.id)) return; // moved there by something else
  const back = entered.fromStatus;
  const allowed: VariantStatus[] = terminal ? ["changes_requested", "draft", "rejected"] : ["changes_requested", "draft"];
  if (!back || !allowed.includes(back)) return;
  await move(t, variant, back, { type: "system" }, "generation_returned", {
    taskId: idOf(task.id),
    data: { reason, taskStatus: task.status },
    asSystem: true,
  });
}

// ---- service -------------------------------------------------------------------------------

export function createWorkflowService(opts: WorkflowServiceOptions = {}): WorkflowService {
  const clock = opts.now ?? (() => new Date());
  const access = opts.access ?? createProjectAccess();
  const leaseSeconds = () => {
    if (opts.leaseSeconds && opts.leaseSeconds > 0) return opts.leaseSeconds;
    const env = Number(process.env.TASK_LEASE_SECONDS);
    return env > 0 ? env : ENV_DEFAULTS.TASK_LEASE_SECONDS;
  };
  const leaseUntil = (now: Date) => new Date(now.getTime() + leaseSeconds() * 1000);

  // -- access ------------------------------------------------------------------------------

  async function scopeOf(actor: Actor): Promise<string[] | null> {
    assertActor(actor);
    return access.projectIdsFor(actor);
  }

  async function assertProject(actor: Actor, projectId: string): Promise<void> {
    assertActor(actor);
    await access.assertProject(actor, String(projectId));
  }

  async function loadVariant(actor: Actor, variantId: string, t?: Transaction) {
    const variant = await PostVariantModel.findByPk(variantId, { transaction: t, lock: t ? t.LOCK.UPDATE : undefined });
    if (!variant) throw notFound("Variant");
    const publication = await PublicationModel.findByPk(variant.publicationId, { transaction: t });
    if (!publication) throw notFound("Variant");
    try {
      await assertProject(actor, idOf(publication.projectId));
    } catch (e) {
      if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Variant");
      throw e;
    }
    return { variant, publication };
  }

  async function loadTask(actor: Actor, taskId: string, t?: Transaction) {
    const task = await AgentTaskModel.findByPk(taskId, { transaction: t, lock: t ? t.LOCK.UPDATE : undefined });
    if (!task) throw notFound("Task");
    try {
      await assertProject(actor, idOf(task.projectId));
    } catch (e) {
      if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Task");
      throw e;
    }
    return task;
  }

  async function assertAccounts(projectId: string, accountIds: string[], t?: Transaction) {
    const ids = [...new Set(accountIds.map(String))];
    if (ids.length === 0) return;
    const count = await AccountModel.count({ where: { id: { [Op.in]: ids }, projectId }, transaction: t });
    if (count !== ids.length) throw validation("Unknown account for this project", { accountIds: ids });
  }

  /** An agent never writes posts for publishMode=human accounts (e.g. Hacker News: generated text is banned there). */
  async function assertAgentMayWrite(actor: Actor, accountIds: Array<string | null>, t?: Transaction) {
    if (actor.type !== "agent") return;
    const ids = [...new Set(accountIds.filter((x): x is string => x != null).map(String))];
    if (ids.length === 0) return;
    const human = await AccountModel.findAll({ attributes: ["id", "name"], where: { id: { [Op.in]: ids }, publishMode: "human" }, transaction: t });
    if (human.length) {
      throw validation(`Only a person writes and posts to: ${human.map((a) => a.name).join(", ")} (publishMode=human). Skip these accounts.`, {
        accountIds: human.map((a) => idOf(a.id)),
      });
    }
  }

  /** Media must belong to the project and be uploaded (`ready`): a pending slot could get its bytes after approval. */
  async function assertMedia(projectId: string, mediaIds: string[], t?: Transaction) {
    const ids = [...new Set(mediaIds.map(String))];
    if (ids.length === 0) return;
    const count = await MediaFileModel.count({ where: { id: { [Op.in]: ids }, projectId, status: "ready" }, transaction: t });
    if (count !== ids.length) throw validation("Unknown or not uploaded media for this project", { mediaIds: ids });
  }

  async function assertTopic(projectId: string, topicId: string | null | undefined, t?: Transaction) {
    if (topicId == null) return;
    const topic = await RubricModel.findOne({ where: { id: topicId, projectId }, transaction: t });
    if (!topic) throw validation("Unknown topic for this project", { topicId });
  }

  async function assertWorkerFor(actor: UserActor, workerId: string, t?: Transaction) {
    const worker = await AgentWorkerModel.findByPk(workerId, { transaction: t });
    if (!worker) throw notFound("Worker");
    if (!actor.isAdmin && numOrNull(worker.ownerId) !== actor.userId) throw notFound("Worker");
  }

  /** Who a task may be assigned to: user → own workers (admin: any); agent → its owner's workers; system → any. */
  async function assertAssignable(actor: Actor, workerId: string, t?: Transaction) {
    if (actor.type === "user") return assertWorkerFor(actor, workerId, t);
    const worker = await AgentWorkerModel.findByPk(workerId, { transaction: t });
    if (!worker) throw notFound("Worker");
    if (actor.type === "agent" && (actor.ownerId == null || numOrNull(worker.ownerId) !== actor.ownerId)) throw notFound("Worker");
  }

  function normalizeRevision(input: RevisionInput, allowEmpty = false): Required<Pick<RevisionInput, "content" | "mediaIds">> & RevisionInput {
    if (!input || typeof input !== "object") throw validation("revision is required");
    if (typeof input.content !== "string") throw validation("content is required", { field: "content" });
    const mediaIds = Array.isArray(input.mediaIds) ? input.mediaIds.map(String) : [];
    if (mediaIds.some((id) => !isId(id))) throw validation("mediaIds must be ids (uuid)");
    if (!allowEmpty && input.content.trim() === "" && mediaIds.length === 0) throw validation("content or media is required", { field: "content" });
    return { ...input, mediaIds, video: normalizeRevisionVideo(input.video), exec: execInput(input.exec) };
  }

  /**
   * What wrote a revision: the exec given with it, else what the agent reported on the task it
   * holds (`tasks.plan`). Humans write without one.
   */
  async function revisionExec(t: Transaction, actor: Actor, given: unknown, taskId: string | null | undefined): Promise<ExecProfile | null> {
    if (given) return given as ExecProfile;
    if (actor.type !== "agent" || taskId == null) return null;
    const task = await AgentTaskModel.findByPk(taskId, { attributes: ["id", "exec"], transaction: t });
    return readExec(task?.exec);
  }

  /** The first pass of an ideas run is plain text: pictures and video come with the reformat. */
  function assertTextOnly(revision: RevisionInput) {
    const rev = normalizeRevision(revision);
    if (rev.mediaIds.length || rev.video) {
      throw validation("This run writes text only; media is made later from the approved text", { field: "mediaIds" });
    }
  }

  /** An ideas run ends with the chosen texts written, or with the human wanting none. */
  async function assertIdeasDone(t: Transaction, task: AgentTaskModel, selection: Selection, result: Record<string, unknown>) {
    const state = await selectionState(idOf(task.id), selection, t);
    if (!state.answered) throw validation("Ask which ideas to take (openpost.tasks.ask { kind: \"ideas\" }) and write them first");
    const written = await PublicationModel.count({ where: { originTaskId: task.id }, transaction: t });
    if (!written && !state.declined) throw validation("Write the chosen posts with this taskId before completing the task");
    if (!selection.ask && selection.ideas > selection.picks) {
      const dropped = Array.isArray(result.dropped) ? result.dropped : [];
      if (!dropped.some((d) => typeof jsonObject(d).title === "string")) {
        throw validation("List the ideas you did not take: result.dropped [{ title, reason }]", { field: "dropped" });
      }
    }
  }

  function assertCan(variant: PostVariantModel, to: VariantStatus, actorType: ActorType) {
    if (!canTransition(variant.status, to, actorType)) throw invalidTransition(variant.status, to, actorType);
  }

  // -- tasks helpers -----------------------------------------------------------------------

  async function openTasksOf(t: Transaction | undefined, variantId: string, types?: TaskType[]) {
    const where: WhereOptions = { variantId, status: { [Op.in]: OPEN_TASK } };
    if (types) Object.assign(where, { type: { [Op.in]: types } });
    return AgentTaskModel.findAll({ where, order: [["id", "ASC"]], transaction: t });
  }

  /**
   * Cancels the variant's open tasks (of `types`, default: all but `unschedule` — removing a post
   * the agent queued on the platform must happen whatever the human decides next).
   */
  async function cancelOpenTasks(t: Transaction, variantId: string, reason: string, types?: TaskType[]) {
    const tasks = await openTasksOf(t, variantId, types ?? TASK_TYPES.filter((type) => type !== "unschedule"));
    const now = clock();
    for (const task of tasks) {
      await task.update(
        { status: "cancelled", finishedAt: now, lastError: reason, lockedUntil: null },
        { transaction: t },
      );
      await logStatus(t, task, { type: "system" }, "cancelled", reason);
    }
    return tasks.map((x) => idOf(x.id));
  }

  /** A statistics task is only good while its post is still out (or its account exists): cancels it otherwise (true = dropped). */
  async function dropStaleStats(t: Transaction, task: AgentTaskModel): Promise<boolean> {
    if (task.type !== "collect_stats") return false;
    let reason: string;
    if (task.variantId == null) {
      const progress = await scheduledProgress(idOf(task.id), task.payload, t);
      if (progress.published > 0) return false;
      const target = collectAccountOf(task.payload);
      if (target) {
        const account = await AccountModel.findByPk(target.accountId, { attributes: ["id"], transaction: t });
        if (account) return false;
        reason = "account is gone";
      } else {
        reason = "none of its posts is published any more";
      }
    } else {
      const variant = await PostVariantModel.findByPk(task.variantId, { attributes: ["id", "status"], transaction: t });
      if (variant?.status === "published") return false;
      reason = variant ? `variant is ${variant.status}, not published` : "variant is gone";
    }
    await task.update({ status: "cancelled", finishedAt: clock(), lastError: reason, lockedUntil: null }, { transaction: t });
    await logStatus(t, task, { type: "system" }, "cancelled", reason);
    return true;
  }

  async function insertTask(
    t: Transaction,
    actor: Actor,
    fields: {
      projectId: string;
      type: TaskType;
      title: string;
      instructions?: string | null;
      planId?: string | null;
      publicationId?: string | null;
      variantId?: string | null;
      accountIds?: string[];
      payload?: Record<string, unknown>;
      runAt?: Date;
      assignedWorkerId?: string | null;
      requestedExec?: ExecProfile | null;
    },
  ): Promise<AgentTaskModel> {
    const f = actorFields(actor);
    let payload = { ...fields.payload };
    delete payload.destinations;
    let accountIds = fields.accountIds ?? [];
    if (fields.type === "generate" || fields.type === "revise" || fields.type === "publish") {
      if (fields.variantId) {
        const variant = await PostVariantModel.findByPk(fields.variantId, { transaction: t, lock: t.LOCK.UPDATE });
        if (!variant?.accountId || (fields.publicationId && variant.publicationId !== fields.publicationId)
            || accountIds.some(id => id !== variant.accountId)) {
          throw validation("Задание не соответствует площадке варианта.");
        }
        accountIds = [variant.accountId];
        payload.variantFormats = { [variant.accountId]: normalizeFormat(variant.format) };
        await checkReviewTarget(t, fields.projectId, variant);
      }
      const later = prototypeOf(payload)?.restAccountIds ?? [];
      const planned = Object.keys(jsonObject(jsonObject(payload.formatPlan).formats));
      const accounts = await activeAccounts(t, fields.projectId, [...accountIds, ...later, ...planned]);
      payload.destinations = Object.fromEntries(accounts.map(a => [a.id, destination(a)]));
    }
    const explicitChunkIds = jsonArray(payload.chunkIds);
    // New content gets the auto chunks too; any other task only the chunks a human named for it.
    if (CHUNK_TASK_TYPES.includes(fields.type) || explicitChunkIds.length) {
      // Pin the versions now: a later edit of a chunk must not change a task already queued.
      const postType = jsonObject(payload.postType);
      const chunks = await pickChunks(
        fields.projectId,
        {
          topicId: idOrNull(payload.topicId) ?? idOrNull(postType.id),
          postTypeId: idOrNull(postType.id) ?? idOrNull(payload.topicId),
          accountIds,
          explicitIds: explicitChunkIds,
          formats: variantFormatsOf(payload.variantFormats),
          keep: pinsOf(payload.chunks),
          notes: chunkNotesOf(payload.chunkNotes),
          explicitOnly: !CHUNK_TASK_TYPES.includes(fields.type),
          ...(selectionOf(payload) ? { kinds: TEXT_CHUNK_KINDS } : {}),
        },
        t,
      );
      payload = { ...payload, chunks };
    }
    const task = await AgentTaskModel.create(
      {
        projectId: fields.projectId,
        type: fields.type,
        status: "pending",
        title: fields.title.slice(0, 255),
        instructions: fields.instructions ?? null,
        planId: fields.planId ?? null,
        publicationId: fields.publicationId ?? null,
        variantId: fields.variantId ?? null,
        accountIds,
        payload,
        runAt: fields.runAt ?? clock(),
        assignedWorkerId: fields.assignedWorkerId ?? null,
        requestedExec: fields.requestedExec ?? null,
        attempt: 0,
        createdByUserId: f.userId,
        createdByWorkerId: f.workerId,
      },
      { transaction: t },
    );
    await logStatus(t, task, actor, "created");
    return task;
  }

  // ---- chosen formats ----

  async function variantFormatsInput(value: unknown, accountIds: string[]) {
    const field = "variantFormats";
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw validation("variantFormats must be an object", { field });
    const out: Record<string, VariantFormat> = {};
    for (const [key, format] of Object.entries(value)) {
      if (format == null) continue;
      if (!accountIds.includes(key)) throw validation(`variantFormats: ${key} is not one of the task's accounts`, { field });
      const account = await AccountModel.findByPk(key, { attributes: ["id", "socialNetwork"] });
      out[key] = formatFor(account!.socialNetwork, format, field);
    }
    return out;
  }

  /** The human's format wins: it is the default, and an agent can't write another one. */
  function chosenFormat(actor: Actor, payload: unknown, accountId: string, given: VariantFormat | null | undefined) {
    const chosen = variantFormatsOf(jsonObject(payload).variantFormats)[String(accountId)];
    if (!chosen) return given ?? null;
    if (actor.type === "agent" && given && given !== chosen) {
      throw validation(`The human chose the ${chosen} format for this account`, { field: "format", accountId });
    }
    return given ?? chosen;
  }

  async function assertUnusedFormat(t: Transaction, publicationId: string, accountId: string, format: VariantFormat) {
    const existing = await PostVariantModel.findOne({
      where: { publicationId, accountId, format, status: { [Op.ne]: "cancelled" } },
      transaction: t,
    });
    if (existing) throw new WorkflowError("CONFLICT", "This publication already has this format for the account", { variantId: idOf(existing.id) });
  }

  // ---- prototype ----

  /** The publication's prototype tasks (cancelled ones no longer count) and the tasks made after them. */
  async function prototypeTasks(publicationId: string, t?: Transaction) {
    // One ideas run writes several posts, so it is found from the post; it counts whatever became of it.
    const publication = await PublicationModel.findByPk(publicationId, { attributes: ["id", "originTaskId"], transaction: t });
    const byPost: WhereOptions = { publicationId, status: { [Op.ne]: "cancelled" } };
    const tasks = await AgentTaskModel.findAll({
      where: {
        type: "generate",
        [Op.or]: publication?.originTaskId ? [byPost, { id: publication.originTaskId }] : [byPost],
      },
      order: [["id", "ASC"]],
      transaction: t,
    });
    const origins = tasks.flatMap((task) => {
      const prototype = prototypeOf(task.payload);
      return prototype ? [{ task, prototype }] : [];
    });
    return { tasks, origins, next: tasks.filter((task) => jsonObject(task.payload).prototypeVariantId != null) };
  }

  type GenerationTasks = Awaited<ReturnType<typeof prototypeTasks>>;

  async function prototypeState(publicationId: string, t?: Transaction, generation?: GenerationTasks) {
    const { origins, next } = generation ?? await prototypeTasks(publicationId, t);
    if (!origins.length) return null;
    const variants = await PostVariantModel.findAll({ where: { publicationId, status: { [Op.ne]: "cancelled" } }, order: [["id", "ASC"]], transaction: t });
    const { accountId } = origins[0].prototype;
    const primary = variantFormatsOf(jsonObject(origins[0].task.payload).variantFormats);
    const made = new Set(variants.filter((v) => !primary[String(v.accountId)] || normalizeFormat(v.format) === primary[String(v.accountId)]).map((v) => idOrNull(v.accountId)));
    const candidates = variants.filter((v) => idOrNull(v.accountId) === accountId);
    const variant = candidates.find((v) => normalizeFormat(v.format) === primary[accountId]) ?? candidates[0] ?? null;
    const queued = new Set(next.filter((task) => OPEN_TASK.includes(task.status)).flatMap((task) => jsonArray(task.accountIds).map(String)));
    const rest = [...new Set(origins.flatMap((o) => o.prototype.restAccountIds))].filter((id) => !made.has(id));
    return {
      origin: origins[0].task,
      variant,
      state: {
        accountId,
        approved: variant?.approvedRevisionId != null,
        waitingAccountIds: rest.filter((id) => !queued.has(id)),
        queuedAccountIds: rest.filter((id) => queued.has(id)),
      },
    };
  }

  async function formatPlanState(publication: PublicationModel, t?: Transaction, generation?: GenerationTasks) {
    const publicationId = idOf(publication.id);
    const projectId = idOf(publication.projectId);
    const { tasks, origins, next } = generation ?? await prototypeTasks(publicationId, t);
    const origin = tasks.find((item) => postTypeOf(jsonObject(item.payload).postType));
    if (!publication.formatPlan && !origin) return null;
    const payload = jsonObject(origin?.payload);
    const variants = await PostVariantModel.findAll({
      where: { publicationId, status: { [Op.ne]: "cancelled" } },
      order: [["id", "ASC"]],
      transaction: t,
    });
    let plan = publication.formatPlan ?? (payload.formatPlan as PostFormatPlan | undefined);
    if (!plan && origin) {
      // Publications started before type formats were saved still have the plan's run targets.
      const type = postTypeOf(payload.postType)!;
      const typeRow = await RubricModel.findOne({ where: { id: type.id, projectId }, transaction: t });
      const ids = [...new Set([
        ...jsonArray(origin.accountIds).map(String),
        ...jsonArray(jsonObject(payload.plan).accountIds).map(String),
        ...origins.flatMap((item) => item.prototype.restAccountIds),
      ])];
      const accounts = await AccountModel.findAll({ where: { projectId, id: { [Op.in]: ids } }, transaction: t });
      const existing = Object.fromEntries(variants.map((variant) => [String(variant.accountId), normalizeFormat(variant.format)]));
      plan = postFormatPlan(typeRow ?? type, accounts, { ...existing, ...variantFormatsOf(payload.variantFormats) });
    }
    if (!plan) return null;

    const accounts = await AccountModel.findAll({ where: { projectId, id: { [Op.in]: Object.keys(plan.formats) }, isActive: true }, transaction: t });
    const byId = new Map(accounts.map((account) => [idOf(account.id), account]));
    const targets = Object.entries(plan.formats).flatMap(([accountId, formats]) => {
      const account = byId.get(accountId);
      if (!account) return [];
      const allowed = formatsOf(account.socialNetwork);
      return formats.filter((format) => allowed.includes(format)).map((format) => ({ accountId, format }));
    });
    const queued = next.filter((task) => OPEN_TASK.includes(task.status));
    const missing = targets.filter(({ accountId, format }) =>
      !variants.some((v) => idOrNull(v.accountId) === accountId && normalizeFormat(v.format) === format) &&
      !queued.some((task) => {
        if (!jsonArray(task.accountIds).map(String).includes(accountId)) return false;
        const assigned = variantFormatsOf(jsonObject(task.payload).variantFormats)[accountId];
        return !assigned || assigned === format;
      }),
    );
    const canFill = variants.some((v) => v.status !== "rejected" && v.approvedRevisionId != null);
    return { name: plan.name, targets, missing, canFill, byId };
  }

  /**
   * An agent adds a platform only to a publication a human has approved something in; a platform
   * waiting behind a prototype, only once a task for it was made.
   */
  async function assertAgentMayAdd(actor: Actor, publicationId: string, accountId: string, t: Transaction) {
    if (actor.type !== "agent") return;
    const approved = await PostVariantModel.count({
      where: { publicationId, status: { [Op.ne]: "cancelled" }, approvedRevisionId: { [Op.ne]: null } },
      transaction: t,
    });
    const { origins, tasks } = await prototypeTasks(publicationId, t);
    const open = tasks.filter(task => task.variantId == null && task.publicationId === publicationId && OPEN_TASK.includes(task.status));
    const chosen = open.find(task => jsonArray(task.accountIds).includes(accountId)
      && (!origins.length || jsonObject(task.payload).prototypeVariantId != null));
    if (!approved || ((origins.length > 0 || open.length > 0) && !chosen)) {
      throw new WorkflowError(
        "CONFLICT",
        approved
          ? "This platform is waiting: the human has not chosen it yet"
          : "Nothing in this publication is approved yet: the other platforms wait for it",
        { accountId },
      );
    }
    if (chosen) {
      const locked = await loadTask(actor, chosen.id, t);
      assertHolder(actor, locked);
      await checkTaskDestinations(t, locked, accountId);
      await checkPrototypeSource(t, locked);
      return locked;
    }
  }

  async function checkPrototypeSource(t: Transaction, task: AgentTaskModel) {
    const payload = jsonObject(task.payload);
    if (!payload.prototypeVariantId || !task.publicationId) return;
    const source = await PostVariantModel.findOne({
      where: { id: String(payload.prototypeVariantId), publicationId: task.publicationId }, transaction: t,
    });
    if (!source?.approvedRevisionId || source.approvedRevisionId !== payload.prototypeRevisionId) {
      throw new WorkflowError("CONFLICT", "Согласованная основа изменилась. Выберите её заново.");
    }
    await checkReviewTarget(t, task.projectId, source);
  }

  /** Withdraw queued and claimed work that depends on the old source, keeping any draft for the editor. */
  async function cancelDependentWork(t: Transaction, actor: Actor, variant: PostVariantModel, editedTarget = false) {
    const tasks = await AgentTaskModel.findAll({
      where: { publicationId: variant.publicationId, type: { [Op.in]: GENERATION_TASKS }, status: { [Op.in]: OPEN_TASK } },
      order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE,
    });
    for (const task of tasks) {
      const p = jsonObject(task.payload);
      const build = videoBuildOf(p);
      const target = editedTarget && task.variantId === variant.id && (!!p.adaptFromVariantId || !!build);
      if (!target && p.prototypeVariantId !== variant.id && p.adaptFromVariantId !== variant.id && build?.sourceVariantId !== variant.id) continue;
      const reason = target
        ? "Черновик изменился после заказа подготовки."
        : "Основа изменилась или её согласование отозвано. Проверьте материал заново.";
      await finishTask(t, actor, task, {
        status: "cancelled", finishedAt: clock(), lockedUntil: null, lastError: reason,
      }, { manage: true });
      if (!task.variantId) continue;
      await returnGeneratingVariant(t, task, reason, true);
      if (target) await variant.reload({ transaction: t });
      else await PostVariantModel.update({ needsHuman: true, errorReason: reason }, { where: { id: task.variantId }, transaction: t });
    }
  }

  function cleanQuestion(input: AskQuestionInput) {
    const question = nonEmpty(input?.question, "question");
    if (question.length > 4000) throw validation("question is longer than 4000 characters", { field: "question" });
    const header = typeof input.header === "string" && input.header.trim() ? input.header.trim().slice(0, 64) : null;
    const kind = input.kind ?? null;
    if (kind !== null && kind !== "ideas") throw validation("kind must be \"ideas\" or omitted", { field: "kind" });
    const raw = input.options ?? [];
    if (!Array.isArray(raw)) throw validation("options must be an array", { field: "options" });
    const max = kind === "ideas" ? MAX_IDEAS : 8;
    if (raw.length > max) throw validation(`at most ${max} options`, { field: "options" });
    if (kind === "ideas" && raw.length < 1) throw validation("list the ideas as options", { field: "options" });
    const seen = new Set<string>();
    const options: QuestionOption[] = raw.map((o, i) => {
      const label = nonEmpty(o?.label, `options[${i}].label`).slice(0, 200);
      if (seen.has(label)) throw validation(`option «${label}» is repeated`, { field: "options" });
      seen.add(label);
      const description = typeof o?.description === "string" && o.description.trim() ? o.description.trim().slice(0, 1000) : null;
      const recommended = kind === "ideas" && (o as { recommended?: unknown }).recommended === true;
      return { label, description, ...(recommended ? { recommended } : {}) };
    });
    return {
      kind,
      question,
      header,
      options,
      multiSelect: options.length > 0 && (kind === "ideas" || input.multiSelect === true),
      // Without options the human can only write; about ideas they may always add their own.
      allowOther: kind === "ideas" || options.length === 0 || input.allowOther !== false,
    };
  }

  async function loadQuestion(actor: Actor, questionId: string) {
    const q = await AgentTaskQuestionModel.findByPk(questionId);
    if (!q) throw notFound("Question");
    try {
      await loadTask(actor, idOf(q.taskId));
    } catch (e) {
      if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Question");
      throw e;
    }
    return q;
  }

  async function questionsOf(taskId: string) {
    const rows = await AgentTaskQuestionModel.findAll({ where: { taskId }, order: [["id", "ASC"]] });
    return rows.map(toQuestionDTO);
  }

  async function accountName(accountId: string | null, t?: Transaction) {
    if (accountId == null) return "—";
    const acc = await AccountModel.findByPk(accountId, { transaction: t });
    return acc?.name ?? `#${accountId}`;
  }

  async function createPublishTask(
    t: Transaction,
    actor: Actor,
    variant: PostVariantModel,
    publication: PublicationModel,
    opts: { runAt: Date; assignedWorkerId?: string | null; retry?: boolean },
  ) {
    // One open publish task per variant: callers hold the variant row lock, so this is race-free.
    await cancelOpenTasks(t, idOf(variant.id), "superseded by a new publish task", ["publish"]);
    return insertTask(t, actor, {
      projectId: idOf(publication.projectId),
      type: "publish",
      title: `Публикация: ${publication.name} — ${await accountName(idOrNull(variant.accountId), t)}`,
      publicationId: idOf(publication.id),
      variantId: idOf(variant.id),
      accountIds: variant.accountId == null ? [] : [idOf(variant.accountId)],
      payload: { revisionId: idOrNull(variant.currentRevisionId), retry: !!opts.retry },
      runAt: opts.runAt,
      assignedWorkerId: opts.assignedWorkerId ?? null,
    });
  }

  /** publishing → approved after the publish task was returned. */
  async function returnPublishingVariant(t: Transaction, task: AgentTaskModel, actor: Actor, reason: string) {
    if (task.type !== "publish" || task.variantId == null) return;
    const variant = await PostVariantModel.findByPk(task.variantId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!variant || variant.status !== "publishing") return;
    await move(t, variant, "approved", actor, "publish_returned", {
      taskId: idOf(task.id),
      data: { reason },
      asSystem: true,
    });
  }

  /**
   * publishing → failed when the publish task ends without a confirmed result; scheduled → failed when its
   * verify task failed for good (nobody confirmed the post went out: a human must look).
   */
  async function failPublishingVariant(t: Transaction, task: AgentTaskModel, actor: Actor, reason: string) {
    if (task.variantId == null) return;
    const expected: VariantStatus | null = task.type === "publish" ? "publishing" : task.type === "verify" ? "scheduled" : null;
    if (!expected) return;
    const variant = await PostVariantModel.findByPk(task.variantId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!variant || variant.status !== expected) return;
    variant.errorReason = reason;
    variant.needsHuman = true;
    await move(t, variant, "failed", actor, "publish_failed", { taskId: idOf(task.id), comment: reason, asSystem: true });
  }

  // Older clients may omit taskId. That must not bypass a dedicated assignment or its format.
  async function checkImplicitAssignment(t: Transaction, actor: Actor, variant: PostVariantModel) {
    if (actor.type !== "agent") return;
    const tasks = await openTasksOf(t, variant.id, GENERATION_TASKS);
    if (!tasks.length && jsonObject(variant.automationFlags).requiresAssignment) {
      throw new WorkflowError("CONFLICT", "Адаптация завершена или отменена. Для новой правки нужно действующее задание.");
    }
    if (!tasks.length) return;
    if (tasks.length !== 1) throw validation("У варианта несколько заданий. Укажите taskId.");
    const task = await loadTask(actor, tasks[0].id, t);
    assertHolder(actor, task);
    await checkTaskVariant(t, task, variant);
    return task;
  }

  async function checkMaterial(t: Transaction, variant: PostVariantModel) {
    const readiness = await variantReadiness(variant.id, { live: false, transaction: t });
    const errors = readiness.checks.filter(check => !check.ok && check.level === "error");
    if (errors.length) {
      const code = errors.some(e => e.conflict) ? "CONFLICT" : "VALIDATION";
      throw new WorkflowError(code, errors.map(e => e.text).join(" "), { variantId: variant.id, errors });
    }
  }

  async function checkBuildSource(t: Transaction, task: AgentTaskModel, variant: PostVariantModel, build: VideoBuild) {
    const source = build.sourceVariantId === variant.id ? variant : await PostVariantModel.findOne({
      where: { id: build.sourceVariantId, publicationId: variant.publicationId }, transaction: t, lock: t.LOCK.UPDATE,
    });
    if (!source || source.currentRevisionId !== build.sourceRevisionId || variant.currentRevisionId !== build.targetRevisionId
        || source.status === "cancelled" || source.status === "rejected") {
      throw new WorkflowError("CONFLICT", "Исходник или черновик изменился. Закажите сборку заново.");
    }
    await checkReviewTarget(t, task.projectId, source);
  }

  /** Side effects of a successful claim. Returns false if the task turned out stale (then it's cancelled). */
  async function onClaimed(t: Transaction, task: AgentTaskModel, actor: AgentActor): Promise<boolean> {
    const variant = task.variantId == null ? null : await PostVariantModel.findByPk(task.variantId, { transaction: t, lock: t.LOCK.UPDATE });
    const cancel = async (reason: string) => {
      await task.update({ status: "cancelled", finishedAt: clock(), lastError: reason, lockedUntil: null }, { transaction: t });
      await logStatus(t, task, { type: "system" }, "cancelled", reason);
      return false;
    };
    if (task.variantId != null && !variant) return cancel("variant is gone");
    // Verification and unscheduling remain available even when a channel is disconnected.
    if (task.type === "generate" || task.type === "revise" || task.type === "publish") {
      try {
        if (variant) await checkTaskVariant(t, task, variant);
        else await checkTaskDestinations(t, task);
        const build = videoBuildOf(task.payload);
        if (build && variant) await checkBuildSource(t, task, variant, build);
        if (task.type === "generate") await checkPrototypeSource(t, task);
        if (task.type === "publish") {
          if (!variant) return cancel("publish task has no variant");
          const account = await checkReviewTarget(t, task.projectId, variant);
          if (normalizePublishMode(account.publishMode) !== "agent") throw validation("Способ отправки изменился. Согласуйте пост заново.");
          await checkMaterial(t, variant);
        }
      } catch (e) {
        if (!(e instanceof WorkflowError)) throw e;
        await cancel(e.message);
        if (variant && task.type !== "publish") {
          await returnGeneratingVariant(t, task, e.message, true);
          await variant.update({ needsHuman: true, errorReason: e.message }, { transaction: t });
        }
        if (variant && task.type === "publish" && (variant.status === "approved" || variant.status === "publishing")) {
          variant.needsHuman = true;
          variant.errorReason = e.message;
          if (variant.status === "publishing") {
            await move(t, variant, "failed", { type: "system" }, "publish_failed", { taskId: task.id, comment: e.message });
          } else {
            variant.approvedRevisionId = null;
            variant.approvedByUserId = null;
            variant.approvedAt = null;
            await move(t, variant, "pending_review", { type: "system" }, "approval_revoked", { taskId: task.id, comment: e.message });
          }
        }
        return false;
      }
    }
    if (!variant) return true;

    if (task.type === "verify") {
      // Checking a platform-scheduled post leaves the variant `scheduled`.
      return variant.status === "scheduled" ? true : cancel(`variant is ${variant.status}, not scheduled`);
    }

    if (task.type === "publish") {
      if (variant.status !== "approved" && variant.status !== "publishing") {
        return cancel(`variant is ${variant.status}, not approved`);
      }
      if (variant.approvedRevisionId == null || idOrNull(variant.approvedRevisionId) !== idOrNull(variant.currentRevisionId)) {
        return cancel("approved revision is not the current one");
      }
      if (variant.status === "publishing") {
        // retryPublish already moved it; accept only if no other publish task is being worked on.
        const other = await AgentTaskModel.count({
          where: { variantId: variant.id, type: "publish", status: "claimed", id: { [Op.ne]: task.id } },
          transaction: t,
        });
        return other === 0 ? true : cancel("another publish task holds this variant");
      }
      await move(t, variant, "publishing", actor, "publish_started", { taskId: idOf(task.id) });
      return true;
    }

    if ((task.type === "revise" || task.type === "generate" || task.type === "update_listing") &&
        (variant.status === "changes_requested" || variant.status === "draft")) {
      await move(t, variant, "generating", actor, "generation_started", { taskId: idOf(task.id), asSystem: true });
    }
    return true;
  }

  /** Agent must hold the (claimed) task; user/system may act on any open task. */
  /**
   * Cancel / reassign: any actor of the project, holding the task or not. Except for agents on
   * `unschedule` (carries out a human's revoke / cancel) and `manual` (a human's to-do).
   */
  function assertManageable(actor: Actor, task: AgentTaskModel) {
    if (!OPEN_TASK.includes(task.status)) {
      throw new WorkflowError("INVALID_TRANSITION", `Task is ${task.status}`, { status: task.status });
    }
    if (actor.type === "agent" && (task.type === "unschedule" || task.type === "manual")) {
      throw forbidden(`Only a human can cancel or reassign a ${task.type} task`);
    }
  }

  function assertHolder(actor: Actor, task: AgentTaskModel) {
    if (!OPEN_TASK.includes(task.status)) {
      throw new WorkflowError("INVALID_TRANSITION", `Task is ${task.status}`, { status: task.status });
    }
    if (actor.type === "agent" && (task.status !== "claimed" || idOrNull(task.workerId) !== actor.workerId)) {
      throw new WorkflowError("LEASE_LOST", "This worker does not hold the task", { taskId: idOf(task.id) });
    }
  }

  /** Conditional finish: guards against a concurrent reclaim/expiry between read and write. */
  async function finishTask(
    t: Transaction,
    actor: Actor,
    task: AgentTaskModel,
    values: Record<string, unknown>,
    /** Cancel / reassign (assertManageable): an agent need not hold the task. */
    opts: { manage?: boolean } = {},
  ): Promise<void> {
    const where: WhereOptions =
      actor.type === "agent" && !opts.manage
        ? { id: task.id, status: "claimed", workerId: actor.workerId }
        : { id: task.id, status: { [Op.in]: OPEN_TASK } };
    const [affected] = await AgentTaskModel.update(values, { where, transaction: t });
    if (affected !== 1) throw new WorkflowError("LEASE_LOST", "Task changed concurrently", { taskId: idOf(task.id) });
    await task.reload({ transaction: t });
    if (typeof values.status === "string") {
      const reason = typeof values.lastError === "string" ? values.lastError : values.status === "pending" && actor.type === "agent" ? "агент отпустил задание" : null;
      await logStatus(t, task, actor, values.status as TaskStatus, reason);
    }
  }

  /**
   * The task an agent must hold to report on a variant: the publish task while `publishing`, the
   * verify task while `scheduled`.
   */
  async function heldPublishTask(t: Transaction, actor: AgentActor, variant: PostVariantModel, taskId?: string) {
    const type: TaskType = variant.status === "scheduled" ? "verify" : "publish";
    const variantId = idOf(variant.id);
    const where: WhereOptions = { variantId, type, status: "claimed", workerId: actor.workerId };
    if (taskId != null) Object.assign(where, { id: taskId });
    const task = await AgentTaskModel.findOne({ where, transaction: t, lock: t.LOCK.UPDATE });
    if (!task) throw new WorkflowError("LEASE_LOST", `This worker does not hold the ${type} task`, { variantId, type });
    return task;
  }

  const verifyGraceMs = () =>
    (opts.verifyGraceMinutes != null && opts.verifyGraceMinutes >= 0
      ? opts.verifyGraceMinutes
      : envMinutes("VERIFY_GRACE_MINUTES", ENV_DEFAULTS.VERIFY_GRACE_MINUTES)) * 60_000;

  /** approved → scheduled (system): OpenPost's own sender will post it at max(now, scheduledAt). */
  async function queueForSender(t: Transaction, variant: PostVariantModel, publication: PublicationModel | null, actor: Actor) {
    const scheduledFor = maxDate(clock(), variant.scheduledAt ?? publication?.scheduledAt ?? null);
    variant.platformScheduledAt = scheduledFor;
    setSendMarker(variant, null);
    await move(t, variant, "scheduled", actor, "scheduled", {
      asSystem: true,
      data: { scheduledFor: scheduledFor.toISOString(), sender: "openpost" },
    });
  }

  /**
   * A human takes a `scheduled` variant back (revoke / cancel / new revision). Agent-queued: the open
   * verify task is cancelled and an `unschedule` task asks the agent to remove the post from the
   * platform. OpenPost-queued: just leaves the sender's queue (CONFLICT while it is being sent).
   * Clears platformScheduledAt. The caller then moves the variant.
   */
  async function leaveScheduled(
    t: Transaction, actor: Actor, variant: PostVariantModel, publication: PublicationModel, reason: string,
    originalTarget: unknown = jsonObject(variant.automationFlags).reviewTarget,
  ) {
    if (variant.status !== "scheduled") return { unscheduleTaskId: null as string | null, cancelledTaskIds: [] as string[] };
    const external = await queuedExternally(t, variant, originalTarget);
    assertNotSending(variant);
    const cancelledTaskIds = await cancelOpenTasks(t, idOf(variant.id), reason, ["verify", "publish"]);
    let unscheduleTaskId: string | null = null;
    if (external) {
      const payload = {
        platformScheduledAt: iso(variant.platformScheduledAt),
        externalUrl: variant.externalUrl ?? null,
        revisionId: idOrNull(variant.approvedRevisionId),
        reason,
        confirmRemoval: true,
        originalTarget: originalTarget ?? null,
      };
      const task = await insertTask(t, actor, {
        projectId: idOf(publication.projectId),
        type: "unschedule",
        title: `Снять с площадки: ${publication.name} — ${await accountName(idOrNull(variant.accountId), t)}`,
        instructions:
          `Снимите отложенный пост с площадки: он был запланирован на ${payload.platformScheduledAt ?? "—"}` +
          `${payload.externalUrl ? ` (${payload.externalUrl})` : ""}. Причина: ${reason}. ` +
          (originalTarget ? "" : "Исходный адрес не сохранён. Сверьте ссылку и историю с редактором до снятия. ") +
          "Проверьте исходную площадку и удалите пост из очереди. Только после проверки подтвердите снятие " +
          "через openpost.tasks.complete с result.removed=true. Если пост уже вышел, сообщите об этом через openpost.tasks.fail.",
        publicationId: idOf(publication.id),
        variantId: idOf(variant.id),
        accountIds: variant.accountId == null ? [] : [idOf(variant.accountId)],
        payload,
      });
      unscheduleTaskId = idOf(task.id);
      variant.automationFlags = { ...jsonObject(variant.automationFlags), pendingRemovalTaskId: unscheduleTaskId };
      await journal(t, {
        variantId: idOf(variant.id),
        action: "unschedule_requested",
        from: "scheduled",
        to: "scheduled",
        actor,
        revisionId: idOrNull(variant.currentRevisionId),
        taskId: unscheduleTaskId,
        data: { ...payload, cancelledTaskIds },
      });
    }
    variant.platformScheduledAt = null;
    setSendMarker(variant, null);
    return { unscheduleTaskId, cancelledTaskIds };
  }

  /**
   * completeTask on a verify task: while the variant is still `scheduled` it is the same as
   * markPublished (scheduled → published) with `result.externalUrl` (or the link given at schedule time).
   */
  async function completeVerify(t: Transaction, actor: Actor, task: AgentTaskModel, result: Record<string, unknown>) {
    const variant = task.variantId == null ? null : await PostVariantModel.findByPk(task.variantId, { transaction: t, lock: t.LOCK.UPDATE });
    const now = clock();
    if (!variant || variant.status !== "scheduled") {
      await finishTask(t, actor, task, { status: "done", result, finishedAt: now, lockedUntil: null });
      return;
    }
    const given = typeof result.externalUrl === "string" && result.externalUrl.trim() ? result.externalUrl.trim() : null;
    const externalUrl = given ?? variant.externalUrl ?? null;
    if (!externalUrl) {
      throw validation("A verify task needs the link of the live post: result.externalUrl, or use publish.done / publish.failed", {
        taskId: idOf(task.id),
      });
    }
    await finishTask(t, actor, task, { status: "done", result: { ...result, externalUrl }, finishedAt: now, lockedUntil: null });
    variant.externalUrl = externalUrl;
    variant.publishedAt = now;
    variant.errorReason = null;
    variant.needsHuman = false;
    await move(t, variant, "published", actor, "published", { taskId: idOf(task.id), data: { externalUrl, verified: true } });
  }

  // -- DTO builders --------------------------------------------------------------------------

  const variantDTOs = variantDTOsFor;

  async function variantDTO(variant: PostVariantModel, t?: Transaction) {
    return (await variantDTOs([variant], t))[0];
  }

  async function publicationDTO(publication: PublicationModel, t?: Transaction): Promise<PublicationDTO> {
    const variants = await PostVariantModel.findAll({ where: { publicationId: publication.id }, order: [["id", "ASC"]], transaction: t });
    return toPublicationDTO(publication, await variantDTOs(variants, t));
  }

  async function lastFeedbackOf(variantId: string): Promise<string | null> {
    const ev = await ReviewEventModel.findOne({
      where: {
        variantId,
        comment: { [Op.ne]: null },
        action: { [Op.in]: ["changes_requested", "rejected", "redo_requested", "approval_revoked"] },
      },
      order: [["id", "DESC"]],
    });
    return ev?.comment ?? null;
  }

  function postTypeOf(value: unknown): TaskContext["postType"] {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    const id = idOrNull(v.id);
    if (id == null || typeof v.name !== "string") return null;
    const opt = (x: unknown) => (typeof x === "string" && x ? x : null);
    return { id, name: v.name, description: opt(v.description) };
  }

  async function buildContext(task: AgentTaskModel, actor: Actor): Promise<TaskContext> {
    const project = await ProjectModel.findByPk(task.projectId);
    if (!project) throw notFound("Project");
    const payload = jsonObject(task.payload);

    let variant: PostVariantModel | null = null;
    if (task.variantId != null) variant = await PostVariantModel.findByPk(task.variantId);
    const publication = task.publicationId != null
      ? await PublicationModel.findByPk(task.publicationId)
      : variant ? await PublicationModel.findByPk(variant.publicationId) : null;
    const plan = task.planId != null ? await ContentPlanModel.findByPk(task.planId) : null;

    const topicId = idOrNull(payload.topicId) ?? idOrNull(plan?.topicId) ?? idOrNull(plan?.postTypeId) ?? idOrNull(publication?.rubricId);
    const topic = topicId != null ? await RubricModel.findOne({ where: { id: topicId, projectId: project.id } }) : null;

    let accountIds = jsonArray(task.accountIds);
    if (accountIds.length === 0 && variant?.accountId != null) accountIds = [idOf(variant.accountId)];
    const accounts = accountIds.length
      ? await AccountModel.findAll({ where: { id: { [Op.in]: accountIds }, projectId: project.id }, order: [["id", "ASC"]] })
      : [];
    if (actor.type === "agent" && (task.type === "generate" || task.type === "revise" || task.type === "publish")) {
      checkLoadedAccounts(task, accounts, accountIds);
      if (variant && payload.adaptFromVariantId && OPEN_TASK.includes(task.status)) {
        const target = variant;
        await runTx(t => checkAdaptation(t, task, target));
      }
    }
    // Verify/remove on the platform that actually received the post, even after an account edit.
    if (task.type === "unschedule" || task.type === "verify") {
      const original = jsonObject(payload.originalTarget);
      for (const account of accounts) {
        if (original.accountId !== account.id || original.projectId !== project.id) {
          // Legacy jobs may have an external link but no saved route. Do not suggest today's URL.
          account.url = null;
          continue;
        }
        account.url = typeof original.url === "string" ? original.url : null;
        account.socialNetwork = original.network as AccountModel["socialNetwork"];
        account.language = typeof original.language === "string" ? original.language : null;
        account.audienceId = typeof original.audienceId === "string" ? original.audienceId : null;
      }
    }
    const audienceIds = [...new Set(accounts.map((a) => a.audienceId).filter((x): x is string => x != null).map(String))];
    const audiences = new Map(
      (audienceIds.length ? await AudienceModel.findAll({ where: { id: { [Op.in]: audienceIds } } }) : []).map((r) => [idOf(r.id), r]),
    );

    const currentRevision = variant?.currentRevisionId != null
      ? await VariantRevisionModel.findOne({ where: { id: variant.currentRevisionId, variantId: variant.id } })
      : null;
    let lastFeedback: string | null = null;
    if (variant) lastFeedback = await lastFeedbackOf(idOf(variant.id));
    if (!lastFeedback && task.type === "revise") lastFeedback = task.instructions ?? null;
    const chunks = await resolvePins(pinsOf(payload.chunks));
    const videoNotes = variant ? await notesOfVariant(idOf(variant.id), ["open"], jsonArray(payload.videoNoteIds)) : [];
    const selection = task.type === "generate" ? selectionOf(payload) : null;
    const skills = Array.isArray(payload.skills) ? payload.skills.filter((s): s is string => typeof s === "string") : [];
    // Only a run that makes new posts needs what came before: not a redo, not another platform of one post.
    const newContent = task.type === "generate" && task.planId != null && task.variantId == null && task.publicationId == null;

    return {
      task: toTaskDTO(task),
      project: {
        id: idOf(project.id),
        name: project.name,
        description: project.description ?? null,
        agentPrompt: project.agentPrompt ?? null,
        timezone: project.timezone,
      },
      topic: topic
        ? {
            id: idOf(topic.id),
            name: topic.name,
            prompt: topic.prompt ?? null,
            expectedOutput: topic.expectedOutput ?? null,
            formats: Array.isArray(topic.formats) ? topic.formats : [],
          }
        : null,
      postType: postTypeOf(payload.postType),
      accounts: accounts.map((a) => ({
        id: idOf(a.id),
        name: a.name,
        socialNetwork: a.socialNetwork,
        category: a.category,
        url: a.url ?? null,
        postingDescription: a.postingDescription ?? null,
        audience: audienceSnapshot(a.audienceId != null ? audiences.get(idOf(a.audienceId)) : null),
        language: a.language ?? null,
        timezone: a.timezone || project.timezone || "UTC",
        postTime: a.postTime ?? null,
        publishMode: normalizePublishMode(a.publishMode),
        formats: formatsOf(a.socialNetwork),
        // Formats whose picture the platform crops: {short: {shape, x, y, w, h, px, guide}} — compose the video by it.
        safeFields: safeFieldsOf(a.socialNetwork),
        // A text-only run writes a plain post; the plan's formats apply when the text is reformatted.
        format: selection ? ("post" as const) : (videoBuildOf(payload)?.format ?? variantFormatsOf(payload.variantFormats)[String(a.id)] ?? null),
      })),
      variant: variant ? await variantDTO(variant) : null,
      currentRevision: currentRevision ? toRevisionDTO(currentRevision) : null,
      lastFeedback,
      // Open edits + the ones this task was given (another platform's task may have answered a shared one).
      videoNotes,
      questions: await questionsOf(idOf(task.id)),
      chunks,
      chunkRules: chunks.length ? CHUNK_RULES : null,
      // With review notes, what they are on decides (a cover on a YouTube variant is still a picture).
      reporting: reportingInstructions(
        task.type,
        videoNotes.length
          ? notesMedia(videoNotes)
          : { video: !selection && (!!videoBuildOf(payload) || isVideoTask(payload, variant?.format ?? null, false)), image: false, ideas: !!selection },
      ),
      skills,
      runNote: typeof payload.runNote === "string" ? payload.runNote : null,
      selection: selection ? await selectionContext(idOf(task.id), selection, skills) : null,
      history: newContent ? await planHistory(idOf(project.id), idOf(task.planId), idOf(task.id)) : null,
    };
  }

  async function selectionContext(taskId: string, selection: Selection, skills: string[]): Promise<NonNullable<TaskContext["selection"]>> {
    const state = await selectionState(taskId, selection);
    return {
      ...selection,
      howTo: selectionRules(selection, skills),
      answered: state.answered,
      limit: state.limit,
      made: await madeByTask(taskId),
    };
  }

  // -- content helpers -----------------------------------------------------------------------

  async function nextRevisionNumber(t: Transaction, variantId: string) {
    const max = (await VariantRevisionModel.max("number", { where: { variantId }, transaction: t })) as number | null;
    return (Number(max) || 0) + 1;
  }

  async function createVariantWithRevision(
    t: Transaction,
    actor: Actor,
    publication: PublicationModel,
    accountId: string,
    revisionInput: RevisionInput,
    opts: { scheduledAt?: Date | null; submit: boolean; taskId?: string | null; format?: VariantFormat | null; requiresAssignment?: boolean },
  ): Promise<PostVariantModel> {
    const rev = normalizeRevision(revisionInput, !opts.submit && actor.type === "user");
    const f = actorFields(actor);
    const [account] = await activeAccounts(t, publication.projectId, [accountId]);
    const format = formatFor(account.socialNetwork, opts.format);
    const variant = await PostVariantModel.create(
      {
        publicationId: publication.id,
        accountId,
        format,
        content: rev.content,
        mediaIds: rev.mediaIds,
        scheduledAt: opts.scheduledAt ?? null,
        status: "draft",
        automationFlags: {},
      },
      { transaction: t },
    );

    const revision = await VariantRevisionModel.create(
      {
        variantId: variant.id,
        number: 1,
        content: rev.content,
        title: rev.title ?? null,
        mediaIds: rev.mediaIds,
        video: rev.video ?? null,
        authorType: f.actorType,
        authorUserId: f.userId,
        authorWorkerId: f.workerId,
        note: rev.note ?? null,
        exec: await revisionExec(t, actor, rev.exec, opts.taskId),
      },
      { transaction: t },
    );
    variant.currentRevisionId = idOf(revision.id);
    variant.automationFlags = { reviewTarget: reviewTarget(account, variant), ...(opts.requiresAssignment ? { requiresAssignment: true } : {}) };
    await variant.save({ transaction: t });
    await journal(t, {
      variantId: idOf(variant.id),
      action: "created",
      from: null,
      to: "draft",
      actor,
      revisionId: idOf(revision.id),
      taskId: opts.taskId,
    });
    if (opts.submit) await move(t, variant, "pending_review", actor, "submitted", { taskId: opts.taskId });
    return variant;
  }

  /** Create both rows under the publication lock. A failed handoff must not leave a half-created draft. */
  async function prepareAdaptation(
    t: Transaction, actor: Actor, publication: PublicationModel, request: AdaptRequest, fill = false,
  ) {
    const { projectId } = publication;
    const { accountId, assignedWorkerId } = request;
    const plan = await buildAdaptPlan({ ...request, approvedOnly: fill || actor.type === "agent" }, t);
    if (request.expectedPlanVersion != null && plan.version !== request.expectedPlanVersion) {
      throw new WorkflowError("CONFLICT", "Основа, адресат или правки изменились. Обновите предпросмотр и проверьте выбор.");
    }
    if (plan.manual && !fill) throw validation("Эту площадку ведёт человек. Добавьте черновик без задания агенту.");
    if (!plan.source) throw new WorkflowError("CONFLICT", "Нет доступной основы для адаптации.");
    const source = await PostVariantModel.findOne({
      where: { id: plan.source.variantId, publicationId: publication.id }, transaction: t, lock: t.LOCK.UPDATE,
    });
    if (!source || source.currentRevisionId !== plan.source.revisionId) throw new WorkflowError("CONFLICT", "Основа изменилась.");
    await checkReviewTarget(t, projectId, source);
    const revision = await VariantRevisionModel.findOne({
      where: { id: plan.source.revisionId, variantId: source.id }, transaction: t,
    });
    if (!revision) throw notFound("Source revision");
    const format = plan.format as VariantFormat;
    if (assignedWorkerId) await assertAssignable(actor, assignedWorkerId, t);
    const continuation = await assertAgentMayAdd(actor, publication.id, accountId, t);
    chosenFormat(actor, continuation?.payload, accountId, format);
    await assertUnusedFormat(t, publication.id, accountId, format);
    const mediaIds = jsonArray(revision.mediaIds);
    if (!plan.manual) await assertMedia(projectId, mediaIds, t);
    const variant = await createVariantWithRevision(t, actor, publication, accountId, {
      content: plan.manual ? "" : revision.content,
      title: plan.manual ? null : revision.title,
      mediaIds: plan.manual ? [] : mediaIds,
    }, { submit: false, format, requiresAssignment: !plan.manual });
    if (plan.manual) return { variant, task: null, plan, carried: [] };

    const label = formatLabel(plan.network, format);
    const { picked, instructions } = fill ? defaultAdaptationBrief(plan, label) : adaptationBrief(plan, request);
    const chunks = picked.filter(item => item.chunkId);
    const task = await insertTask(t, actor, {
      projectId, type: "revise", publicationId: publication.id, variantId: variant.id, accountIds: [accountId],
      title: `Адаптация: ${publication.name} — ${plan.accountName} · ${label}`,
      instructions, assignedWorkerId,
      payload: {
        adaptFromVariantId: source.id,
        adaptFromRevisionId: revision.id,
        adaptFromApproved: plan.source.approved,
        adaptTargetRevisionId: variant.currentRevisionId,
        adaptPlanVersion: plan.version,
        chunkIds: chunks.map(item => item.chunkId),
        chunkNotes: Object.fromEntries(chunks.filter(item => item.note).map(item => [item.chunkId!, item.note])),
      },
    });
    if (pinsOf(jsonObject(task.payload).chunks).length !== chunks.length) {
      throw new WorkflowError("CONFLICT", "Не удалось закрепить выбранные чанки. Обновите предпросмотр.");
    }
    return { variant, task, plan, carried: picked.map(item => item.key) };
  }

  // -- the service ---------------------------------------------------------------------------

  const service: WorkflowService = {
    // ---- tasks ----

    async createTask(actor, input: CreateTaskInput) {
      await assertProject(actor, input?.projectId);
      const projectId = String(input.projectId);
      if (!TASK_TYPES.includes(input.type)) throw validation("Unknown task type", { type: input.type });
      // Publish tasks come only from approve/retryPublish: nothing is published without a human approval.
      if (input.type === "publish") throw validation("Publish tasks are created by approval, not directly", { type: input.type });
      // Verify tasks come only from markScheduled (a post queued on the platform).
      if (input.type === "verify") throw validation("Verify tasks are created when a post is scheduled, not directly", { type: input.type });
      // a statistics task gets its title and instructions from the post (or account) it is about
      const collectStats = input.type === "collect_stats";
      const targetAccount = collectStats && input.variantId == null ? collectAccountOf(input.payload) : null;
      const scheduledStats =
        collectStats &&
        actor.type === "system" &&
        input.variantId == null &&
        (scheduledPostsOf(input.payload).length > 0 || targetAccount !== null);
      const accountStatsHuman =
        collectStats &&
        actor.type === "user" &&
        input.variantId == null &&
        targetAccount !== null &&
        scheduledPostsOf(input.payload).length === 0;
      if (collectStats && input.variantId == null && !scheduledStats && !accountStatsHuman) {
        throw validation("Statistics are collected for one published post: variantId is required", { field: "variantId" });
      }
      let title = collectStats ? (input.title ?? "").trim() : nonEmpty(input.title, "title");
      const accountIds = (input.accountIds ?? []).map(String);
      await assertAccounts(projectId, accountIds);
      await assertTopic(projectId, input.topicId);
      let publicationId = input.publicationId ?? null;
      let statsOf: { variantId: string; accountId: string | null; url: string; name: string } | null = null;
      if (input.variantId != null) {
        const { variant, publication } = await loadVariant(actor, input.variantId);
        if (collectStats) {
          if (variant.status !== "published" || !variant.externalUrl) {
            throw validation("Statistics are collected for a published post with a link", { field: "variantId", status: variant.status });
          }
          statsOf = { variantId: idOf(variant.id), accountId: idOrNull(variant.accountId), url: variant.externalUrl, name: publication.name };
        }
        if (idOf(publication.projectId) !== projectId) throw validation("Variant belongs to another project");
        if (publicationId != null && String(publicationId) !== idOf(publication.id)) throw validation("Variant is not in this publication");
        publicationId = idOf(publication.id);
      } else if (publicationId != null) {
        const pub = await PublicationModel.findOne({ where: { id: publicationId, projectId } });
        if (!pub) throw validation("Unknown publication for this project", { publicationId });
      }
      if (input.planId != null) {
        const plan = await ContentPlanModel.findOne({ where: { id: input.planId, projectId } });
        if (!plan) throw validation("Unknown plan for this project", { planId: input.planId });
      }
      if (input.assignedWorkerId != null) await assertAssignable(actor, String(input.assignedWorkerId));
      const payload: Record<string, unknown> = { ...(input.payload ?? {}) };
      if (input.topicId != null) payload.topicId = String(input.topicId);
      if (input.formats) payload.formats = input.formats;
      delete payload.confirmRemoval;
      delete payload.originalTarget;
      delete payload.videoBuild;
      for (const key of ["adaptFromVariantId", "adaptFromRevisionId", "adaptFromApproved", "adaptTargetRevisionId", "adaptResultRevisionId", "adaptPlanVersion"]) delete payload[key];
      delete payload.prototype; // only prototypeAccountId sets it
      delete payload.selection; // only the validated input sets it
      if (input.selection) {
        if (input.type !== "generate" || input.variantId != null || publicationId != null) {
          throw validation("Ideas are offered for new posts only", { field: "selection" });
        }
        payload.selection = { ideas: input.selection.ideas, picks: input.selection.picks, ask: input.selection.ask };
      }
      let requestedExec: ExecProfile | null = null;
      try {
        requestedExec = normalizeExec(input.requestedExec);
      } catch (e) {
        if (e instanceof ExecInputError) throw validation(e.message, { field: "exec" });
        throw e;
      }
      delete payload.chunks; // pinned by insertTask
      delete payload.chunkIds; // only the validated input sets it
      delete payload.chunkNotes; // only the validated input sets it
      const chunkIds = await chunkIdsInput(projectId, input.chunkIds ?? undefined);
      if (chunkIds?.length) payload.chunkIds = chunkIds;
      if (input.chunkNotes != null) {
        if (typeof input.chunkNotes !== "object" || Array.isArray(input.chunkNotes)) throw validation("chunkNotes must be an object", { field: "chunkNotes" });
        const notes = chunkNotesOf(input.chunkNotes);
        const stray = Object.keys(notes).filter((k) => !chunkIds?.includes(k));
        if (stray.length) throw validation(`chunkNotes: ${stray.join(", ")} not in chunkIds`, { field: "chunkNotes" });
        if (Object.keys(notes).length) payload.chunkNotes = notes;
      }
      delete payload.variantFormats; // only the validated input sets it
      if (input.variantFormats != null) {
        const chosenFormats = await variantFormatsInput(input.variantFormats, accountIds);
        if (Object.keys(chosenFormats).length) payload.variantFormats = chosenFormats;
      }
      delete payload.formatPlan;
      const postType = postTypeOf(payload.postType);
      const effectiveTopicId = input.topicId != null ? String(input.topicId) : postType?.id ?? null;
      if (effectiveTopicId != null && input.topicId == null) payload.topicId = effectiveTopicId;
      if (effectiveTopicId && input.type === "generate" && input.variantId == null && publicationId == null) {
        const type = await findTopic(projectId, effectiveTopicId);
        const hasFormatConfig = !!postType || topicAccountIds(type).length > 0 || Object.keys(type.variantFormats ?? {}).length > 0;
        if (hasFormatConfig) {
          const accounts = await AccountModel.findAll({ where: { projectId, id: { [Op.in]: accountIds } } });
          const plan = postFormatPlan(type, accounts, variantFormatsOf(payload.variantFormats));
          payload.formatPlan = plan;
          payload.variantFormats = Object.fromEntries(Object.entries(plan.formats).map(([id, formats]) => [id, formats[0]]));
        }
      }
      // New posts for several platforms start with one of them (services/prototype.ts).
      let taskAccountIds = accountIds;
      const chosen = input.prototypeAccountId == null ? null : String(input.prototypeAccountId);
      if (input.selection && chosen && payload.formatPlan) {
        // An ideas run always starts from a plain Telegram post, even if the type adds other formats.
        payload.variantFormats = { ...variantFormatsOf(payload.variantFormats), [chosen]: "post" };
      }
      const field = "prototypeAccountId";
      if (chosen != null) {
        if (input.type !== "generate" || input.variantId != null) throw validation("A prototype is for new posts only", { field });
        if (!accountIds.includes(chosen)) throw validation("The prototype must be one of the task's accounts", { field });
        if ((await publishModeOf(chosen)) === "human") throw validation("Only a person posts there: it can't be the prototype", { field });
      }
      const approvedAlready =
        publicationId != null &&
        (await PostVariantModel.count({ where: { publicationId, approvedRevisionId: { [Op.ne]: null } } })) > 0;
      if (input.type === "generate" && input.variantId == null && !approvedAlready) {
        const writable: string[] = [];
        for (const id of new Set(accountIds)) if ((await publishModeOf(id)) !== "human") writable.push(id);
        if (writable.length > 1) {
          const first = chosen ?? writable[0];
          taskAccountIds = [first];
          payload.prototype = { accountId: first, restAccountIds: writable.filter((id) => id !== first) };
        }
      }

      let accountStatsOf: { accountId: string; name: string; url: string | null } | null = null;
      if (accountStatsHuman && targetAccount) {
        const account = await AccountModel.findOne({ where: { id: targetAccount.accountId, projectId } });
        if (!account) throw notFound("Account");
        if (!account.isOwn) {
          throw validation("This is not our channel: only the statistics of our posts there are collected", { field: "accountId" });
        }
        accountStatsOf = { accountId: idOf(account.id), name: account.name, url: account.url?.trim() || null };
      }

      let instructions = input.instructions ?? null;
      if (accountStatsOf) {
        taskAccountIds = [accountStatsOf.accountId];
        payload.trigger = "human";
        payload.collectAccount = true;
        payload.accountId = accountStatsOf.accountId;
        if (accountStatsOf.url) payload.url = accountStatsOf.url;
        title ||= `Статистика канала: ${accountStatsOf.name}`.slice(0, 255);
        instructions ||=
          `Откройте страницу площадки «${accountStatsOf.name}»${accountStatsOf.url ? ` (${accountStatsOf.url})` : ""} и снимите текущие показатели ` +
          "(подписчики/участники, всего публикаций, суммарные просмотры канала и доп. счётчики в extra). " +
          `Отправьте их через openpost.stats.reportAccount с taskId этого задания и accountId ${accountStatsOf.accountId}. ` +
          "Чего площадка не показывает, не заполняйте: пусто — это не ноль; если цифр нет, укажите причину в note. На площадке ничего не меняйте и не отвечайте.";
      }
      if (statsOf) {
        taskAccountIds = statsOf.accountId == null ? [] : [statsOf.accountId];
        payload.url = statsOf.url;
        title ||= `Статистика: ${statsOf.name} — ${await accountName(statsOf.accountId)}`.slice(0, 255);
        instructions ||=
          `Откройте вышедший пост ${statsOf.url} и снимите статистику, которую показывает площадка (кабинет, а без него — ` +
          "открытая страница). Отправьте её через openpost.stats.report с taskId этого задания. Чего площадка не " +
          "показывает, не заполняйте: пусто — это не ноль. На площадке ничего не меняйте и не отвечайте.";
      }

      const task = await runTx(async (t) => {
        if (accountStatsOf) {
          await AccountModel.findByPk(accountStatsOf.accountId, { transaction: t, lock: t.LOCK.UPDATE });
          const open = await AgentTaskModel.findAll({
            attributes: ["id", "payload"],
            where: { projectId, type: "collect_stats", variantId: null, status: ["pending", "claimed"] },
            transaction: t,
          });
          const dup = open.find((row) => collectAccountOf(row.payload)?.accountId === accountStatsOf!.accountId);
          if (dup) throw new WorkflowError("CONFLICT", "Statistics of this account are already being collected", { taskId: idOf(dup.id) });
        }
        if (statsOf) {
          // the variant lock makes two clicks at once create one task
          await PostVariantModel.findByPk(statsOf.variantId, { transaction: t, lock: t.LOCK.UPDATE });
          const open = (await openTasksOf(t, statsOf.variantId, ["collect_stats"]))[0];
          if (open) throw new WorkflowError("CONFLICT", "Statistics of this post are already being collected", { taskId: idOf(open.id) });
        }
        return insertTask(t, actor, {
          projectId,
          type: input.type,
          title,
          instructions,
          planId: input.planId ?? null,
          publicationId,
          variantId: input.variantId ?? null,
          accountIds: taskAccountIds,
          payload,
          runAt: input.runAt,
          assignedWorkerId: input.assignedWorkerId ?? null,
          requestedExec,
        });
      });
      return toTaskDTO(task);
    },

    async listTasks(actor, filter = {}) {
      const scope = await scopeOf(actor);
      const where: Record<string | symbol, unknown> = {};
      if (filter.projectId != null) {
        if (scope && !scope.includes(String(filter.projectId))) return { items: [], total: 0 };
        where.projectId = String(filter.projectId);
      } else if (scope) {
        where.projectId = { [Op.in]: scope };
      }
      if (filter.status?.length) where.status = { [Op.in]: filter.status.filter((s) => TASK_STATUSES.includes(s)) };
      if (filter.type?.length) where.type = { [Op.in]: filter.type };
      if (filter.workerId != null) where.workerId = filter.workerId;
      const conditions = taskListConditions(filter, db(), clock());
      if (conditions.length) where[Op.and] = conditions;
      const { limit, offset } = pageOf(filter.limit, filter.offset);
      const direction = filter.sortDirection === "desc" ? "DESC" : "ASC";
      const { rows, count } = await AgentTaskModel.findAndCountAll({
        where,
        order: [[filter.sortBy ?? "runAt", direction], ["id", direction]],
        limit,
        offset,
      });
      return { items: rows.map(toTaskDTO), total: count };
    },

    async getTask(actor, taskId) {
      return buildContext(await loadTask(actor, taskId), actor);
    },

    async claimTask(actor, opts = {}) {
      assertAgent(actor);
      let scope = (await scopeOf(actor)) ?? null;
      if (opts.projectId != null) {
        if (scope && !scope.includes(String(opts.projectId))) throw notFound("Project");
        scope = [String(opts.projectId)];
      }
      if (scope && scope.length === 0) return null;
      const now = clock();
      const lockedUntil = leaseUntil(now);
      const where: Record<string | symbol, unknown> = {
        status: "pending",
        runAt: { [Op.lte]: now },
        [Op.or]: [{ assignedWorkerId: null }, { assignedWorkerId: actor.workerId }],
      };
      if (scope) where.projectId = { [Op.in]: scope };
      // A task with an unanswered question waits for the human: nobody claims it until it is answered.
      const asked = await AgentTaskQuestionModel.findAll({ where: { status: "open" }, attributes: ["taskId"], group: ["taskId"], raw: true });
      if (asked.length) where.id = { [Op.notIn]: asked.map((r) => String((r as unknown as { taskId: string }).taskId)) };
      // `manual` tasks are a human's to-do: never handed to an agent.
      const types = (opts.types?.length ? opts.types : TASK_TYPES).filter((type) => !HUMAN_TASKS.includes(type));
      if (types.length === 0) return null;
      where.type = { [Op.in]: types };

      for (let round = 0; round < 5; round++) {
        // Scheduled statistics wait behind everything else: nobody is waiting for them.
        const candidates = await AgentTaskModel.findAll({
          where,
          order: [[literal("CASE WHEN type = 'collect_stats' AND variant_id IS NULL THEN 1 ELSE 0 END"), "ASC"], ["runAt", "ASC"], ["id", "ASC"]],
          limit: 10,
        });
        if (candidates.length === 0) return null;
        for (const candidate of candidates) {
          const claimed = await runTx(async (t) => {
            // Lock order variant → task, as in approve/addRevision/revokeApproval.
            if (candidate.variantId != null) {
              await PostVariantModel.findByPk(candidate.variantId, { transaction: t, lock: t.LOCK.UPDATE });
            }
            if ((await AgentTaskQuestionModel.count({ where: { taskId: candidate.id, status: "open" }, transaction: t })) > 0) return null;
            if (!(await tryClaimTask(idOf(candidate.id), actor.workerId, now, lockedUntil, t))) return null;
            const task = (await AgentTaskModel.findByPk(candidate.id, { transaction: t }))!;
            if (await dropStaleStats(t, task)) return null;
            if (!(await onClaimed(t, task, actor))) return null;
            await logStatus(t, task, actor, "claimed");
            return task;
          });
          if (claimed) {
            await claimed.reload();
            if (claimed.status !== "claimed" || claimed.workerId !== actor.workerId) continue;
            return buildContext(claimed, actor);
          }
        }
      }
      return null;
    },

    async heartbeat(actor, taskId) {
      assertAgent(actor);
      const task = await loadTask(actor, taskId);
      const lockedUntil = leaseUntil(clock());
      const [affected] = await runTx((t) =>
        AgentTaskModel.update(
          { lockedUntil, heartbeatAt: clock() },
          { where: { id: task.id, status: "claimed", workerId: actor.workerId }, transaction: t },
        ),
      );
      if (affected !== 1) throw new WorkflowError("LEASE_LOST", "This worker no longer holds the task", { taskId: idOf(task.id) });
      return { lockedUntil: lockedUntil.toISOString() };
    },

    async reportProgress(actor, taskId, raw) {
      assertAgent(actor);
      const input = normalizeProgressInput(raw);
      return runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        assertHolder(actor, task);
        const now = clock();
        const progress = applyProgress(parseProgress(task.progress), input, now);
        const lockedUntil = leaseUntil(now);
        const exec = (input.exec as ExecProfile | undefined) ?? null;
        const execChanged = exec !== null && !sameExec(readExec(task.exec), exec);
        const [affected] = await AgentTaskModel.update(
          { progress, lockedUntil, heartbeatAt: now, ...(execChanged ? { exec } : {}) },
          { where: { id: task.id, status: "claimed", workerId: actor.workerId }, transaction: t },
        );
        if (affected !== 1) throw new WorkflowError("LEASE_LOST", "This worker no longer holds the task", { taskId: idOf(task.id) });
        // The log keeps the history per attempt: the exec lands on the plan entry and on every change.
        const extra = exec && (input.stages || execChanged) ? { exec } : null;
        const base = input.stages ? { ...(input.data ?? {}), stages: input.stages } : (input.data ?? null);
        await appendLog(t, task, actor, {
          kind: input.stages ? "plan" : "progress",
          level: input.level,
          stage: input.stage ?? null,
          message: input.message,
          percent: progress.percent,
          data: extra ? { ...(base ?? {}), ...extra } : base,
        });
        return { lockedUntil: lockedUntil.toISOString(), progress };
      });
    },

    async askQuestion(actor, taskId, input) {
      assertAgent(actor);
      const q = cleanQuestion(input);
      const release = input.release !== false;
      const row = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        assertHolder(actor, task);
        if (q.kind === "ideas") {
          const selection = selectionOf(task.payload);
          if (!selection?.ask) throw validation("This task does not ask which ideas to take", { field: "kind" });
          if (q.options.length > selection.ideas) throw validation(`Offer at most ${selection.ideas} ideas`, { field: "options" });
          if (q.options.filter((o) => o.recommended).length > selection.picks) {
            throw validation(`Mark at most ${selection.picks} ideas as recommended`, { field: "options" });
          }
        }
        const now = clock();
        await AgentTaskModel.update(
          { lockedUntil: leaseUntil(now), heartbeatAt: now },
          { where: { id: task.id, status: "claimed", workerId: actor.workerId }, transaction: t },
        );
        const row = await AgentTaskQuestionModel.create(
          { taskId: task.id, projectId: task.projectId, workerId: actor.workerId, ...q, status: "open" },
          { transaction: t },
        );
        await appendLog(t, task, actor, {
          kind: "question",
          level: "warn",
          message: `Вопрос: ${q.question}`,
          data: { questionId: idOf(row.id), options: q.options.map((o) => o.label), released: release },
        });
        if (release) {
          // The agent lets go and is free for other work; the answer reaches whoever claims the task next.
          await finishTask(t, actor, task, { status: "pending", workerId: null, claimedAt: null, lockedUntil: null, attempt: literal("CASE WHEN attempt > 0 THEN attempt - 1 ELSE 0 END") }, {});
          await returnPublishingVariant(t, task, actor, "question asked");
          await returnGeneratingVariant(t, task, "question asked", false);
        }
        return row;
      });
      return { ...toQuestionDTO(row), released: release };
    },

    async getQuestion(actor, questionId, opts = {}) {
      let q = await loadQuestion(actor, questionId);
      const wait = Math.min(Math.max(Number(opts.waitSeconds) || 0, 0), 55);
      const until = Date.now() + wait * 1000;
      while (q.status === "open" && Date.now() < until) {
        if (actor.type === "agent") {
          // Waiting for a human is work: keep the lease.
          const now = clock();
          await AgentTaskModel.update(
            { lockedUntil: leaseUntil(now), heartbeatAt: now },
            { where: { id: q.taskId, status: "claimed", workerId: actor.workerId } },
          );
        }
        await new Promise((r) => setTimeout(r, Math.min(1500, Math.max(50, until - Date.now()))));
        q = (await AgentTaskQuestionModel.findByPk(questionId))!;
      }
      return toQuestionDTO(q);
    },

    async listQuestions(actor, filter = {}) {
      const scope = await scopeOf(actor);
      const where: Record<string | symbol, unknown> = {};
      if (filter.taskId != null) {
        const task = await loadTask(actor, filter.taskId);
        where.taskId = task.id;
      } else if (filter.projectId != null) {
        if (scope && !scope.includes(String(filter.projectId))) return [];
        where.projectId = String(filter.projectId);
      } else if (scope) {
        where.projectId = { [Op.in]: scope };
      }
      if (filter.status?.length) where.status = { [Op.in]: filter.status };
      const rows = await AgentTaskQuestionModel.findAll({ where, order: [["id", "ASC"]], limit: 500 });
      return rows.map(toQuestionDTO);
    },

    async answerQuestion(actor, questionId, raw) {
      assertHuman(actor);
      const row = await runTx(async (t) => {
        const q = await loadQuestion(actor, questionId);
        await q.reload({ transaction: t, lock: t.LOCK.UPDATE });
        if (q.status !== "open") throw new WorkflowError("CONFLICT", q.status === "answered" ? "The question is already answered" : "The task is closed: the question is no longer asked");
        const dto = toQuestionDTO(q);
        const labels = new Set(dto.options.map((o) => o.label));
        const selected = [...new Set((raw?.selected ?? []).map((x) => String(x)))];
        for (const label of selected) if (!labels.has(label)) throw validation(`Unknown option «${label}»`, { field: "selected" });
        if (!dto.multiSelect && selected.length > 1) throw validation("Choose one option", { field: "selected" });
        const text = typeof raw?.text === "string" && raw.text.trim() ? raw.text.trim().slice(0, 4000) : null;
        if (!selected.length && !text) throw validation("Choose an option or write an answer", { field: "selected" });
        if (!selected.length && !dto.allowOther) throw validation("Choose one of the options", { field: "selected" });
        q.set({ status: "answered", answer: { selected, text }, answeredByUserId: actor.userId, answeredAt: clock() });
        await q.save({ transaction: t });
        const task = (await AgentTaskModel.findByPk(q.taskId, { transaction: t }))!;
        await appendLog(t, task, actor, {
          kind: "answer",
          message: `Ответ: ${[selected.join(", "), text].filter(Boolean).join(" — ")}`,
          data: { ...delegateData(actor), questionId: idOf(q.id) },
        });
        return q;
      });
      return toQuestionDTO(row);
    },

    async listTaskLog(actor, taskId, opts = {}) {
      const task = await loadTask(actor, taskId);
      const where: Record<string | symbol, unknown> = { taskId: task.id };
      if (opts.afterId != null) where.id = { [Op.gt]: opts.afterId };
      const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
      const rows = await AgentTaskLogModel.findAll({ where, order: [["id", "ASC"]], limit });
      return rows.map(toTaskLogDTO);
    },

    async completeTask(actor, taskId, result) {
      assertActor(actor);
      const task = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        // Any actor, users included: a publish task ends only through markPublished/markFailed
        // (or markPublishedManually / cancelTask), which move the variant too.
        // A bare "done" would leave the variant in publishing with no open task.
        if (task.type === "publish") {
          throw validation("A publish task is finished with publish.done / publish.failed", { taskId: idOf(task.id) });
        }
        if (task.type === "unschedule" && task.variantId && jsonObject(task.payload).confirmRemoval === true) {
          // An external queue is outside this transaction. A failure/cancellation is not evidence of removal.
          const variant = await PostVariantModel.findByPk(task.variantId, { transaction: t, lock: t.LOCK.UPDATE });
          const flags = { ...jsonObject(variant?.automationFlags) };
          if (!variant || flags.pendingRemovalTaskId !== task.id) throw new WorkflowError("CONFLICT", "Снятие уже подтверждено или задание устарело.");
          const manual = actor.type === "user" && (task.status === "failed" || task.status === "cancelled");
          if (actor.type === "user") assertHuman(actor);
          if (!manual) assertHolder(actor, task);
          if (result?.removed !== true) throw validation("Подтвердите, что пост снят с площадки (result.removed=true).");
          delete flags.pendingRemovalTaskId;
          await variant.update({ automationFlags: flags }, { transaction: t });
          await journal(t, {
            variantId: variant.id, taskId, actor, action: "commented", from: variant.status, to: variant.status,
            comment: "Подтверждено снятие поста из очереди площадки.",
          });
          const values = { status: "done" as const, result, finishedAt: clock(), lockedUntil: null };
          if (manual) {
            await task.update(values, { transaction: t });
            await logStatus(t, task, actor, "done");
          } else {
            await finishTask(t, actor, task, values);
          }
          return task;
        }
        assertHolder(actor, task);
        if (videoBuildOf(task.payload)) throw validation("Сохраните итог сборки с taskId и submit=true.");
        if (task.type === "verify") {
          await completeVerify(t, actor, task, result ?? {});
          return task;
        }
        const selection = task.type === "generate" ? selectionOf(task.payload) : null;
        if (actor.type === "agent" && selection) await assertIdeasDone(t, task, selection, result ?? {});
        // «done» without a single number would look like the post was measured
        if (actor.type === "agent" && task.type === "collect_stats") {
          if (task.variantId == null) {
            const { left, accountLeft } = await scheduledProgress(idOf(task.id), task.payload, t);
            if (left.length) {
              throw validation("Report every post with openpost.stats.report (a note if there are no numbers), or fail the task", {
                taskId: idOf(task.id),
                left: left.map((p) => p.variantId),
              });
            }
            if (accountLeft) {
              throw validation("Report account metrics with openpost.stats.reportAccount (a note if there are no numbers), or fail the task", {
                taskId: idOf(task.id),
              });
            }
          } else if ((await PostStatModel.count({ where: { taskId: task.id }, transaction: t })) === 0) {
            throw validation("Report the numbers with openpost.stats.report (with this taskId), or fail the task", { taskId: idOf(task.id) });
          }
        }
        // Without the publication (taskId) the approval would never reach the other platforms.
        if (actor.type === "agent" && task.type === "generate" && task.publicationId == null && !selection && prototypeOf(task.payload)) {
          throw validation("Create the prototype publication with this taskId before completing the task", { taskId: idOf(task.id) });
        }
        const stored = task.type === "check_feedback" ? { ...normalizeFeedbackReport(result ?? {}) } : result ?? {};
        await finishTask(t, actor, task, { status: "done", result: stored, finishedAt: clock(), lockedUntil: null });
        await returnGeneratingVariant(t, task, "task completed without submit", true);
        return task;
      });
      return toTaskDTO(task);
    },

    async failTask(actor, taskId, error, opts = {}) {
      assertActor(actor);
      const message = nonEmpty(error, "error");
      const task = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        assertHolder(actor, task);
        const retry = !!opts.retry && num(task.attempt) < num(task.maxAttempts);
        await finishTask(
          t,
          actor,
          task,
          retry
            ? { status: "pending", workerId: null, claimedAt: null, lockedUntil: null, lastError: message }
            : { status: "failed", finishedAt: clock(), lockedUntil: null, lastError: message },
        );
        if (retry) await returnPublishingVariant(t, task, actor, `retry: ${message}`);
        else await failPublishingVariant(t, task, actor, message);
        await returnGeneratingVariant(t, task, retry ? `retry: ${message}` : `task failed: ${message}`, !retry);
        return task;
      });
      return toTaskDTO(task);
    },

    async releaseTask(actor, taskId) {
      assertAgent(actor);
      const task = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        assertHolder(actor, task);
        await finishTask(t, actor, task, { status: "pending", workerId: null, claimedAt: null, lockedUntil: null });
        await returnPublishingVariant(t, task, actor, "released");
        await returnGeneratingVariant(t, task, "released", false);
        return task;
      });
      return toTaskDTO(task);
    },

    async cancelTask(actor, taskId) {
      assertActor(actor);
      const task = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        assertManageable(actor, task);
        await finishTask(t, actor, task, { status: "cancelled", finishedAt: clock(), lockedUntil: null }, { manage: true });
        await returnPublishingVariant(t, task, actor, "task cancelled");
        await returnGeneratingVariant(t, task, "task cancelled", true);
        return task;
      });
      return toTaskDTO(task);
    },

    async dismissTask(actor, taskId) {
      assertHuman(actor);
      const task = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        if (task.status !== "failed") {
          throw new WorkflowError("INVALID_TRANSITION", `Task is ${task.status}`, { status: task.status });
        }
        await task.update({ status: "cancelled" }, { transaction: t });
        await logStatus(t, task, actor, "cancelled", "задание с ошибкой отклонено");
        return task;
      });
      return toTaskDTO(task);
    },

    async reassignTask(actor, taskId, workerId) {
      assertActor(actor);
      const task = await runTx(async (t) => {
        const task = await loadTask(actor, taskId, t);
        assertManageable(actor, task);
        if (workerId != null) await assertAssignable(actor, workerId, t);
        const values: Record<string, unknown> = { assignedWorkerId: workerId ?? null };
        const takeBack = task.status === "claimed" && idOrNull(task.workerId) !== (workerId ?? null);
        if (takeBack) Object.assign(values, { status: "pending", workerId: null, claimedAt: null, lockedUntil: null });
        await finishTask(t, actor, task, values, { manage: true });
        if (takeBack) {
          await returnPublishingVariant(t, task, actor, "reassigned");
          await returnGeneratingVariant(t, task, "reassigned", false);
        }
        if (task.variantId != null) {
          const variant = await PostVariantModel.findByPk(task.variantId, { transaction: t });
          if (variant) {
            await journal(t, {
              variantId: idOf(variant.id),
              action: "reassigned",
              from: variant.status,
              to: variant.status,
              actor,
              revisionId: idOrNull(variant.currentRevisionId),
              taskId: idOf(task.id),
              data: { workerId: workerId ?? null },
            });
          }
        }
        return task;
      });
      return toTaskDTO(task);
    },

    async expireLeases(now = clock()) {
      const system: Actor = { type: "system" };
      const expired = await AgentTaskModel.findAll({
        where: { status: "claimed", lockedUntil: { [Op.lt]: now } },
        order: [["id", "ASC"]],
      });
      let count = 0;
      for (const candidate of expired) {
        const done = await runTx(async (t) => {
          // The worker may already have posted, or queued the post on the platform.
          const expiredPublish = candidate.type === "publish";
          const exhausted = num(candidate.attempt) >= num(candidate.maxAttempts);
          const terminal = expiredPublish || exhausted;
          const publishWarning = "Агент потерял связь при публикации. Пост мог выйти или попасть в отложку. Перед повтором проверьте площадку.";
          const lastError = expiredPublish ? publishWarning : exhausted ? "lease expired, no attempts left" : "lease expired";
          const status = terminal ? "failed" : "pending";
          // Clear the holder of an expired publish lease so the runner stops. The claim stays in the task log.
          const ownership = terminal && !expiredPublish ? {} : { workerId: null };
          const [affected] = await AgentTaskModel.update(
            { status, lockedUntil: null, lastError, ...ownership, ...(terminal ? { finishedAt: now } : { claimedAt: null }) },
            { where: { id: candidate.id, status: "claimed", lockedUntil: { [Op.lt]: now } }, transaction: t },
          );
          if (affected !== 1) return false;
          const task = (await AgentTaskModel.findByPk(candidate.id, { transaction: t }))!;
          const logReason = expiredPublish ? publishWarning : exhausted ? "аренда истекла, попытки кончились" : "агент не выходил на связь, аренда истекла";
          await logStatus(t, task, system, status, logReason);
          if (terminal) await failPublishingVariant(t, task, system, expiredPublish ? publishWarning : "Lease expired, no attempts left");
          await returnGeneratingVariant(t, task, lastError, terminal);
          return true;
        });
        if (done) count++;
      }
      return count;
    },

    // ---- content ----

    async createPublication(actor, input: CreatePublicationInput) {
      await assertProject(actor, input?.projectId);
      const projectId = String(input.projectId);
      const name = nonEmpty(input.name, "name");
      if (!Array.isArray(input.variants) || input.variants.length === 0) throw validation("At least one variant is required");
      const accountIds = input.variants.map((v) => String(v.accountId));
      if (new Set(accountIds).size !== accountIds.length) throw validation("One variant per account");
      if (actor.type === "agent" && accountIds.length > 1) {
        throw validation("Make one platform first; add the others after a human approves it", { field: "variants" });
      }
      await assertAccounts(projectId, accountIds);
      await assertAgentMayWrite(actor, accountIds);
      const effectiveTopicId = input.topicId ?? input.postTypeId ?? null;
      await assertTopic(projectId, effectiveTopicId);
      for (const v of input.variants) await assertMedia(projectId, normalizeRevision(v.revision).mediaIds);
      let taskPayload: unknown = null;
      let origin: AgentTaskModel | null = null;
      let selection: Selection | null = null;
      if (input.taskId != null) {
        const task = await loadTask(actor, input.taskId);
        taskPayload = task.payload;
        if (idOf(task.projectId) !== projectId) throw validation("Task belongs to another project");
        // The run a post comes from: its plan's history and, later, the post's other platforms.
        if (task.type === "generate" && task.variantId == null && task.publicationId == null) {
          origin = task;
          selection = selectionOf(task.payload);
        }
        const prototype = prototypeOf(task.payload);
        if (actor.type === "agent" && prototype && accountIds.some((id) => id !== prototype.accountId)) {
          throw validation("This task is a prototype: write only its account", { prototypeAccountId: prototype.accountId });
        }
      }
      if (selection && actor.type === "agent") {
        const source = jsonArray(origin!.accountIds).map(String);
        if (accountIds.length !== 1 || !source.includes(accountIds[0])) {
          throw validation("This run writes text for its Telegram account only", { accountIds: source });
        }
        assertTextOnly(input.variants[0].revision);
        const format = input.variants[0].format;
        if (format && format !== "post") throw validation("This run writes plain posts", { field: "format" });
      }
      const formats = input.variants.map((v) =>
        selection ? ("post" as const) : chosenFormat(actor, taskPayload, String(v.accountId), v.format),
      );
      const submit = input.submit !== false;
      let formatPlan: PostFormatPlan | null = null;
      if (effectiveTopicId != null) {
        const type = await findTopic(projectId, effectiveTopicId);
        if (input.postTypeId != null || topicAccountIds(type).length > 0 || Object.keys(type.variantFormats ?? {}).length > 0) {
          const accounts = await AccountModel.findAll({ where: { projectId, id: { [Op.in]: accountIds } } });
          formatPlan = postFormatPlan(type, accounts, Object.fromEntries(accountIds.map((id, index) => [id, formats[index]])));
          for (const [index, id] of accountIds.entries()) formats[index] ??= formatPlan.formats[id][0];
        }
      }

      const publication = await runTx(async (t) => {
        if (input.taskId != null && actor.type === "agent") {
          const task = await loadTask(actor, input.taskId, t);
          assertHolder(actor, task);
          if (task.type !== "generate" || task.variantId != null || task.publicationId != null) throw validation("Task is not for a new publication");
          await checkTaskDestinations(t, task, accountIds[0]);
        }
        if (selection && actor.type === "agent") {
          // Under the task's row lock: two creations can't both take the last place.
          const state = await selectionState(idOf(origin!.id), selection, t);
          if (!state.answered) {
            throw new WorkflowError("CONFLICT", "Ask which ideas to take first: openpost.tasks.ask { kind: \"ideas\" }", {});
          }
          const made = await madeByTask(idOf(origin!.id), t);
          if (made.length >= state.limit) {
            throw new WorkflowError("CONFLICT", `This run may hold ${state.limit} post(s) and they are written`, { made });
          }
        }
        const publication = await PublicationModel.create(
          {
            projectId,
            name,
            rubricId: effectiveTopicId,
            scheduledAt: input.scheduledAt ?? null,
            formatPlan,
            planId: origin?.planId ?? null,
            originTaskId: origin?.id ?? null,
          },
          { transaction: t },
        );
        for (const [i, v] of input.variants.entries()) {
          await createVariantWithRevision(t, actor, publication, String(v.accountId), v.revision, {
            scheduledAt: v.scheduledAt ?? null,
            format: formats[i],
            submit,
            taskId: input.taskId ?? null,
          });
        }
        // An ideas run holds several posts (publications.origin_task_id), so it points at none of them.
        if (input.taskId != null && !selection) {
          await AgentTaskModel.update(
            { publicationId: publication.id },
            { where: { id: input.taskId, publicationId: null }, transaction: t },
          );
        }
        return publication;
      });
      return publicationDTO(publication);
    },

    async updatePublication(actor, publicationId, input: UpdatePublicationInput) {
      const publication = await PublicationModel.findByPk(publicationId);
      if (!publication) throw notFound("Publication");
      const projectId = idOf(publication.projectId);
      try {
        await assertProject(actor, projectId);
      } catch (e) {
        if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Publication");
        throw e;
      }
      const patch: Record<string, unknown> = {};
      if (input.name !== undefined) {
        patch.name = nonEmpty(input.name, "name").slice(0, 255);
      }
      if ("topicId" in input && input.topicId !== undefined) {
        if (input.topicId !== null) await assertTopic(projectId, String(input.topicId));
        patch.rubricId = input.topicId ?? null;
      }
      if (Object.keys(patch).length) await publication.update(patch);
      return publicationDTO(publication);
    },

    async getPublication(actor, publicationId) {
      const publication = await PublicationModel.findByPk(publicationId);
      if (!publication) throw notFound("Publication");
      try {
        await assertProject(actor, idOf(publication.projectId));
      } catch (e) {
        if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Publication");
        throw e;
      }
      const generation = await prototypeTasks(idOf(publication.id));
      const found = await prototypeState(idOf(publication.id), undefined, generation);
      const plan = await formatPlanState(publication, undefined, generation);
      const formatPlan = plan && { name: plan.name, targets: plan.targets, missing: plan.missing, canFill: plan.canFill };
      return { ...(await publicationDTO(publication)), prototype: found?.state ?? null, formatPlan };
    },

    async adaptVariant(actor, request) {
      const row = await PublicationModel.findByPk(request.publicationId, { attributes: ["projectId"] });
      if (!row) throw notFound("Publication");
      const { projectId } = row;
      await assertProject(actor, projectId);
      const result = await runTx(async t => {
        const publication = await PublicationModel.findOne({
          where: { id: request.publicationId, projectId }, transaction: t, lock: t.LOCK.UPDATE,
        });
        if (!publication) throw notFound("Publication");
        const prepared = await prepareAdaptation(t, actor, publication, request);
        if (!prepared.task) throw validation("Для этой площадки задание агенту недоступно.");
        return { ...prepared, task: toTaskDTO(prepared.task) };
      });
      return { ...result, variant: await variantDTO(result.variant) };
    },

    async fillPublicationFormats(actor, publicationId) {
      assertHuman(actor);
      const publication = await PublicationModel.findByPk(publicationId);
      if (!publication) throw notFound("Publication");
      const projectId = idOf(publication.projectId);
      await assertProject(actor, projectId);
      return runTx(async (t) => {
        const row = await PublicationModel.findByPk(publicationId, { transaction: t, lock: t.LOCK.UPDATE });
        if (!row) throw notFound("Publication");
        const plan = await formatPlanState(row, t);
        if (!plan) throw validation("This publication has no post type");
        if (!plan.canFill) throw new WorkflowError("CONFLICT", "Approve a variant before filling the remaining formats");

        // Check deferred destinations against the original run, not only today's account list.
        if (row.originTaskId && plan.missing.length) {
          const origin = await AgentTaskModel.findByPk(row.originTaskId, { transaction: t });
          if (!origin || origin.projectId !== projectId) throw notFound("Source task");
          await checkSavedAccounts(t, origin, [...new Set(plan.missing.map(item => item.accountId))]);
        }
        for (const target of plan.missing) await prepareAdaptation(t, actor, row, { publicationId, ...target }, true);
        return plan.missing.length;
      });
    },

    async continuePrototype(actor, publicationId, accountIds) {
      assertActor(actor);
      const publication = await service.getPublication(actor, publicationId);
      const ids = [...new Set((accountIds ?? []).map(String))];
      if (!ids.length) throw validation("Choose at least one platform", { field: "accountIds" });
      await assertAccounts(publication.projectId, ids);
      const task = await runTx(async (t) => {
        const row = (await PublicationModel.findByPk(publicationId, { transaction: t, lock: t.LOCK.UPDATE }))!;
        const found = await prototypeState(idOf(row.id), t);
        if (!found) throw validation("This publication has no prototype");
        if (!found.state.approved) throw new WorkflowError("CONFLICT", "The prototype is not approved yet", {});
        const wrong = ids.filter((id) => !found.state.waitingAccountIds.includes(id));
        if (wrong.length) throw validation(`Not waiting for a task: ${wrong.join(", ")}`, { field: "accountIds" });
        await checkReviewTarget(t, row.projectId, found.variant!);
        await checkSavedAccounts(t, found.origin, ids);
        // What belonged to the run that wrote the text (ideas, note, skills) stays with it.
        const { prototype: _held, selection: _ideas, runNote: _note, skills: _skills, ...payload } = jsonObject(found.origin.payload);
        const name = await accountName(found.state.accountId, t);
        const textOnly = jsonArray(found.variant!.mediaIds).length === 0 && selectionOf(found.origin.payload) !== null;
        return insertTask(t, actor, {
          projectId: idOf(row.projectId),
          type: "generate",
          title: `Следующие площадки: ${row.name}`,
          instructions: [
            `Прототип утверждён: вариант «${name}» этой публикации. Сделай выбранные площадки по нему: тот же замысел ` +
              (textOnly ? "и подача. У основы только текст: медиа под каждую площадку сделай сам" : "подача и медиа") +
              ", с учётом формата, аудитории и языка каждой площадки.",
            found.origin.instructions,
          ]
            .filter(Boolean)
            .join("\n\n"),
          planId: idOrNull(found.origin.planId),
          publicationId: idOf(row.id),
          accountIds: ids,
          payload: {
            ...payload,
            prototypeVariantId: idOf(found.variant!.id),
            prototypeRevisionId: idOrNull(found.variant!.approvedRevisionId),
          },
          assignedWorkerId: idOrNull(found.origin.assignedWorkerId),
          requestedExec: readExec(found.origin.requestedExec),
        });
      });
      return toTaskDTO(task);
    },

    async addVariant(actor, publicationId, accountId, revision, opts = {}) {
      const pubDto = await service.getPublication(actor, publicationId);
      await assertAccounts(pubDto.projectId, [accountId]);
      await assertAgentMayWrite(actor, [accountId]);
      await assertMedia(pubDto.projectId, normalizeRevision(revision, opts.submit === false && actor.type === "user").mediaIds);
      const variant = await runTx(async (t) => {
        const publication = (await PublicationModel.findByPk(publicationId, { transaction: t, lock: t.LOCK.UPDATE }))!;
        const continuation = await assertAgentMayAdd(actor, idOf(publication.id), String(accountId), t);
        const tasks = continuation ? [continuation] : await AgentTaskModel.findAll({
          where: { publicationId, type: "generate", status: { [Op.ne]: "cancelled" } },
          order: [["createdAt", "DESC"], ["id", "DESC"]],
          transaction: t,
        });
        const task = tasks.find((task) => jsonArray(task.accountIds).includes(accountId));
        const payload = task?.payload;
        const account = await AccountModel.findByPk(accountId, { attributes: ["socialNetwork"], transaction: t });
        const format = formatFor(account?.socialNetwork ?? "other", chosenFormat(actor, payload ?? {}, String(accountId), opts.format));
        await assertUnusedFormat(t, publicationId, accountId, format);
        return createVariantWithRevision(t, actor, publication, String(accountId), revision, {
          submit: opts.submit !== false,
          format,
        });
      });
      return variantDTO(variant);
    },

    async queueVideoBuild(actor, variantId, input) {
      assertHuman(actor);
      if (!isId(input.requestId)) throw validation("Нужен идентификатор запроса сборки.");
      const sourcePublication = (await loadVariant(actor, variantId)).publication;
      const task = await runTx(async t => {
        await PublicationModel.findByPk(sourcePublication.id, { transaction: t, lock: t.LOCK.UPDATE });
        const { variant: source, publication } = await loadVariant(actor, variantId, t);
        const draft = normalizeRevision(input);
        const durationSec = input.durationSec ?? null;
        const candidates = await AgentTaskModel.findAll({
          where: { publicationId: publication.id, type: "revise" },
          order: [["id", "DESC"]],
          transaction: t,
        });
        const previous = candidates.find((row) => videoBuildOf(row.payload)?.requestId === input.requestId) ?? null;
        if (previous) {
          const build = videoBuildOf(previous.payload)!;
          if (build.sourceVariantId === variantId && build.sourceRevisionId === input.expectedRevisionId
              && build.format === input.format && build.frame === input.frame && build.durationSec === durationSec
              && build.separate === input.separate && build.draft.content === draft.content
              && build.draft.title === draft.title && build.draft.note === draft.note
              && jsonArray(build.draft.mediaIds).join() === draft.mediaIds.join()) return previous;
          throw new WorkflowError("CONFLICT", "Этот запрос уже использован для другой сборки.");
        }
        if (source.currentRevisionId !== input.expectedRevisionId) {
          throw new WorkflowError("CONFLICT", "Исходная ревизия изменилась. Обновите предпросмотр.");
        }
        if (!source.accountId || source.status === "cancelled" || source.status === "rejected") throw validation("Нет исходного варианта для сборки.");
        if (!input.separate && (!(["draft", "pending_review", "changes_requested"] as VariantStatus[]).includes(source.status)
            || jsonObject(source.automationFlags).pendingRemovalTaskId)) {
          throw new WorkflowError("CONFLICT", "Сначала отзовите утверждение, подтвердите снятие с площадки или дождитесь текущей работы.");
        }
        const account = await checkReviewTarget(t, publication.projectId, source);
        if (normalizePublishMode(account.publishMode) === "human") throw validation("На этой площадке материал готовит человек.");
        const format = formatFor(account.socialNetwork, input.format);
        validateBuildOptions(format, input.frame, durationSec);
        if (input.separate || format !== normalizeFormat(source.format)) {
          await assertUnusedFormat(t, publication.id, source.accountId, format);
        }
        if (!input.separate && (await openTasksOf(t, source.id, [...GENERATION_TASKS, "unschedule"])).length) {
          throw new WorkflowError("CONFLICT", "Сначала завершите или отмените текущее задание.");
        }
        await assertMedia(publication.projectId, draft.mediaIds, t);
        const variant = input.separate
          ? await createVariantWithRevision(t, actor, publication, source.accountId, draft, { submit: false, format, requiresAssignment: true })
          : await source.update({ automationFlags: { ...jsonObject(source.automationFlags), requiresAssignment: true } }, { transaction: t });
        const build: VideoBuild = {
          requestId: input.requestId, sourceVariantId: source.id, sourceRevisionId: input.expectedRevisionId,
          targetRevisionId: variant.currentRevisionId!, format, frame: input.frame, durationSec,
          separate: input.separate, draft: { content: draft.content, title: draft.title, mediaIds: draft.mediaIds, note: draft.note },
        };
        return insertTask(t, actor, {
          projectId: publication.projectId, publicationId: publication.id, variantId: variant.id, type: "revise",
          title: `Видеосборка: ${publication.name} · ${formatLabel(account.socialNetwork, format)}`,
          instructions: [
            `Собери видео для формата ${formatLabel(account.socialNetwork, format)}. Кадр ${build.frame}.`,
            durationSec == null ? null : `Длительность ${durationSec} сек.`,
            "Возьми текст и исходные файлы из task.payload.videoBuild.draft. Прикрепи готовое видео и сохрани итог с taskId и submit=true.",
            build.draft.note,
          ].filter(Boolean).join("\n"),
          payload: { videoBuild: build, topicId: publication.rubricId },
          runAt: new Date(clock().getTime() + 15_000),
        });
      });
      return toTaskDTO(task);
    },

    async videoBuild(actor, variantId) {
      const { publication } = await loadVariant(actor, variantId);
      const tasks = await AgentTaskModel.findAll({
        where: { publicationId: publication.id, type: "revise" },
        order: [["id", "DESC"]],
      });
      const task = tasks.find((row) => {
        const build = videoBuildOf(row.payload);
        if (!build) return false;
        return row.variantId === variantId || (build.separate && build.sourceVariantId === variantId);
      }) ?? null;
      return { task: task && toTaskDTO(task), serverTime: clock().toISOString() };
    },

    async addRevision(actor, variantId, input, opts = {}) {
      assertActor(actor);
      const rev = normalizeRevision(input);
      const buildPublication = opts.submitVideoBuild && actor.type === "agent" && opts.taskId
        ? (await loadVariant(actor, variantId)).publication.id : null;
      const revision = await runTx(async (t) => {
        if (buildPublication) await PublicationModel.findByPk(buildPublication, { transaction: t, lock: t.LOCK.UPDATE });
        const { variant, publication } = await loadVariant(actor, variantId, t);
        await assertAgentMayWrite(actor, [idOrNull(variant.accountId)], t);
        if (opts.expectedRevisionId != null && opts.expectedRevisionId !== variant.currentRevisionId) {
          throw new WorkflowError("CONFLICT", "Материал или формат изменился. Обновите карточку и проверьте правки.");
        }
        await assertMedia(idOf(publication.projectId), rev.mediaIds, t);
        if (variant.status === "scheduled" && actor.type !== "user") {
          throw new WorkflowError("CONFLICT", "The post is scheduled on the platform; ask the human (only a human can take it back)", {
            variantId: idOf(variant.id),
          });
        }
        const editable: VariantStatus[] = ["draft", "generating", "pending_review", "changes_requested", "approved", "scheduled"];
        if (!editable.includes(variant.status)) throw invalidTransition(variant.status, variant.status, actorFields(actor).actorType);
        if (variant.status === "approved" || variant.status === "scheduled") assertCan(variant, "pending_review", actorFields(actor).actorType);

        let assignment: AgentTaskModel | undefined;
        if (opts.taskId != null) {
          const task = await loadTask(actor, opts.taskId, t);
          if (task.variantId != null && idOf(task.variantId) !== idOf(variant.id)) throw validation("Task is for another variant");
          if (task.variantId == null && task.publicationId != null && idOf(task.publicationId) !== idOf(publication.id)) {
            throw validation("Task is for another publication");
          }
          if (task.variantId == null && selectionOf(task.payload)) {
            if (idOrNull(publication.originTaskId) !== idOf(task.id)) throw validation("Task is for another publication");
            if (actor.type === "agent") assertTextOnly(input);
          }
          if (actor.type === "agent") {
            assertHolder(actor, task);
            await checkTaskVariant(t, task, variant);
            assignment = task;
          }
        } else {
          assignment = await checkImplicitAssignment(t, actor, variant);
        }

        const build = assignment && videoBuildOf(assignment.payload);
        if (assignment && build) {
          if (!opts.taskId || !opts.submitVideoBuild) throw validation("Для результата сборки нужны taskId и submit=true.");
          await checkBuildSource(t, assignment, variant, build);
          await validateBuildFile(t, publication.projectId, rev.mediaIds, build);
          const account = await checkReviewTarget(t, publication.projectId, variant);
          if (build.format !== variant.format && variant.accountId) {
            await assertUnusedFormat(t, publication.id, variant.accountId, build.format);
          }
          const completed = await VariantRevisionModel.create({
            variantId, number: await nextRevisionNumber(t, variantId), content: rev.content, title: rev.title ?? null,
            mediaIds: rev.mediaIds, video: rev.video ?? null, authorType: "agent", authorWorkerId: actorFields(actor).workerId,
            note: rev.note ?? null, exec: await revisionExec(t, actor, rev.exec, opts.taskId),
          }, { transaction: t });
          const formerFormat = variant.format;
          variant.format = build.format;
          variant.currentRevisionId = completed.id;
          variant.content = rev.content;
          variant.mediaIds = rev.mediaIds;
          variant.automationFlags = { ...jsonObject(variant.automationFlags), reviewTarget: reviewTarget(account, variant) };
          await finishTask(t, actor, assignment, { status: "done", finishedAt: clock(), lockedUntil: null,
            result: { variantId, revisionId: completed.id } });
          await cancelDependentWork(t, actor, variant);
          await move(t, variant, "pending_review", actor, "submitted", {
            taskId: assignment.id, data: { sourceRevisionId: build.sourceRevisionId, format: { from: formerFormat, to: build.format } },
          });
          await checkMaterial(t, variant);
          return completed;
        }

        if (opts.approve && (await openTasksOf(t, variantId, GENERATION_TASKS)).length) {
          throw new WorkflowError("CONFLICT", "Замена материала ещё не завершена. Дождитесь результата или отмените задание.");
        }
        await cancelDependentWork(t, actor, variant, actor.type === "user");

        // No edit data given and the same media (a text-only edit): keep the previous scenes/subtitles.
        let video = rev.video ?? null;
        if (input.video === undefined && variant.currentRevisionId != null) {
          const prev = await VariantRevisionModel.findByPk(variant.currentRevisionId, { attributes: ["id", "mediaIds", "video"], transaction: t });
          if (prev && jsonArray(prev.mediaIds).join(",") === rev.mediaIds.join(",")) video = prev.video ?? null;
        }

        const f = actorFields(actor);
        const revision = await VariantRevisionModel.create(
          {
            variantId: variant.id,
            number: await nextRevisionNumber(t, idOf(variant.id)),
            content: rev.content,
            title: rev.title ?? null,
            mediaIds: rev.mediaIds,
            video,
            authorType: f.actorType,
            authorUserId: f.userId,
            authorWorkerId: f.workerId,
            note: rev.note ?? null,
            exec: await revisionExec(t, actor, rev.exec, opts.taskId),
          },
          { transaction: t },
        );
        if (assignment && jsonObject(assignment.payload).adaptFromVariantId) {
          await assignment.update({ payload: { ...jsonObject(assignment.payload), adaptResultRevisionId: revision.id } }, { transaction: t });
        }
        variant.content = rev.content;
        variant.mediaIds = rev.mediaIds;
        const originalTarget = jsonObject(variant.automationFlags).reviewTarget;
        if (variant.accountId) {
          const account = actor.type === "agent" || opts.approve
            ? await checkReviewTarget(t, publication.projectId, variant)
            : (await activeAccounts(t, publication.projectId, [variant.accountId]))[0];
          // Omitting a new argument on an older client must never acknowledge a different destination.
          if ((opts.expectedTargetVersion != null || needsTargetReview(account, variant))
              && opts.expectedTargetVersion !== reviewTargetVersion(account, variant)) {
            throw new WorkflowError("CONFLICT", "Проверьте адресата в разделе готовности к отправке и сохраните версию оттуда.");
          }
          variant.automationFlags = { ...jsonObject(variant.automationFlags), reviewTarget: reviewTarget(account, variant) };
        }
        variant.currentRevisionId = idOf(revision.id);
        const data = { number: num(revision.number) };

        if (variant.status === "approved" || variant.status === "scheduled") {
          // Nothing unseen gets published: drop the approval and the scheduled publish task. A post
          // queued on the platform is frozen: it has to be taken off it first (unschedule task).
          const left = await leaveScheduled(t, actor, variant, publication, "a new revision reset the approval", originalTarget);
          const cancelled = await cancelOpenTasks(t, idOf(variant.id), "new revision reset the approval", ["publish"]);
          variant.approvedRevisionId = null;
          variant.approvedAt = null;
          variant.approvedByUserId = null;
          await move(t, variant, "pending_review", actor, "revision_added", {
            taskId: opts.taskId,
            data: {
              ...data,
              approvalReset: true,
              cancelledTaskIds: [...left.cancelledTaskIds, ...cancelled],
              ...(left.unscheduleTaskId ? { unscheduleTaskId: left.unscheduleTaskId } : {}),
            },
          });
        } else if (variant.status === "pending_review") {
          await move(t, variant, "pending_review", actor, "revision_added", { taskId: opts.taskId, data });
        } else {
          await variant.save({ transaction: t });
          await journal(t, {
            variantId: idOf(variant.id),
            action: "revision_added",
            from: variant.status,
            to: variant.status,
            actor,
            revisionId: idOf(revision.id),
            taskId: opts.taskId,
            data,
          });
        }
        if (opts.approve) await checkMaterial(t, variant);
        return revision;
      });
      return toRevisionDTO(revision);
    },

    async listRevisions(actor, variantId) {
      await loadVariant(actor, variantId);
      const rows = await VariantRevisionModel.findAll({ where: { variantId }, order: [["number", "ASC"]] });
      return rows.map(toRevisionDTO);
    },

    async listEvents(actor, variantId) {
      await loadVariant(actor, variantId);
      const rows = await ReviewEventModel.findAll({ where: { variantId }, order: [["id", "ASC"]] });
      return rows.map(toEventDTO);
    },

    async listVariants(actor, filter = {}) {
      const scope = await scopeOf(actor);
      const pubWhere: Record<string | symbol, unknown> = {};
      if (filter.projectId != null) {
        if (scope && !scope.includes(String(filter.projectId))) return { items: [], total: 0 };
        pubWhere.projectId = String(filter.projectId);
      } else if (scope) {
        pubWhere.projectId = { [Op.in]: scope };
      }
      const where: Record<string | symbol, unknown> = {};
      if (filter.status?.length) where.status = { [Op.in]: filter.status };
      if (filter.accountId != null) where.accountId = filter.accountId;
      if (filter.needsHuman != null) where.needsHuman = filter.needsHuman;
      const { limit, offset } = pageOf(filter.limit, filter.offset);
      const { rows, count } = await PostVariantModel.findAndCountAll({
        where,
        include: [{ model: PublicationModel, as: "publication", attributes: [], where: pubWhere, required: true }],
        order: [["id", "DESC"]],
        limit,
        offset,
      });
      return { items: await variantDTOs(rows), total: count };
    },

    async setVariantSchedule(actor, variantId, scheduledAt) {
      assertActor(actor);
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (["published", "cancelled", "rejected", "publishing"].includes(variant.status)) {
          throw new WorkflowError("INVALID_TRANSITION", `Cannot reschedule a ${variant.status} variant`);
        }
        const queuedBySender = variant.status === "scheduled" && !(await queuedExternally(t, variant));
        if (variant.status === "scheduled" && !queuedBySender) {
          throw new WorkflowError("INVALID_TRANSITION", "The post is queued on the platform; revoke the approval to change its time");
        }
        if (queuedBySender) assertNotSending(variant);
        variant.scheduledAt = scheduledAt ?? null;
        if (queuedBySender) variant.platformScheduledAt = maxDate(clock(), variant.scheduledAt ?? publication.scheduledAt);
        await variant.save({ transaction: t });
        const pending = await AgentTaskModel.findAll({
          where: { variantId: variant.id, type: "publish", status: "pending" },
          transaction: t,
        });
        const runAt = maxDate(clock(), variant.scheduledAt ?? publication.scheduledAt);
        for (const task of pending) await task.update({ runAt }, { transaction: t });
        return variant;
      });
      return variantDTO(variant);
    },

    async setVariantFormat(actor, variantId, format) {
      assertActor(actor);
      const { publication } = await loadVariant(actor, variantId);
      const variant = await runTx(async (t) => {
        await PublicationModel.findByPk(publication.id, { transaction: t, lock: t.LOCK.UPDATE });
        const { variant } = await loadVariant(actor, variantId, t);
        await assertAgentMayWrite(actor, [idOrNull(variant.accountId)], t);
        const account = variant.accountId == null ? null : await AccountModel.findByPk(variant.accountId, { attributes: ["socialNetwork"], transaction: t });
        const network = account?.socialNetwork ?? "other";
        const next = formatFor(network, format);
        const prev = normalizeFormat(variant.format);
        if (next === prev) return variant;
        if (!["draft", "generating", "pending_review", "changes_requested"].includes(variant.status)) {
          throw new WorkflowError("CONFLICT", `Cannot change the format of a ${variant.status} variant: revoke the approval first`, {
            variantId: idOf(variant.id),
            status: variant.status,
          });
        }
        if (variant.accountId != null) {
          await assertUnusedFormat(t, idOf(publication.id), idOf(variant.accountId), next);
        }
        // Revision ids are already the optimistic lock used by web, mobile and MCP.
        // Give even a format-only change a new immutable revision, including a change back.
        const previous = await VariantRevisionModel.findOne({
          where: { id: variant.currentRevisionId, variantId }, transaction: t,
        });
        if (!previous) throw notFound("Revision");
        const f = actorFields(actor);
        const note = `Формат: ${formatLabel(network, prev)} → ${formatLabel(network, next)}`;
        const target = await checkReviewTarget(t, publication.projectId, variant);
        const revision = await VariantRevisionModel.create({
          variantId, number: await nextRevisionNumber(t, variantId),
          content: previous.content, title: previous.title, mediaIds: previous.mediaIds, video: previous.video,
          authorType: f.actorType, authorUserId: f.userId, authorWorkerId: f.workerId, note,
        }, { transaction: t });
        await cancelDependentWork(t, actor, variant, true);
        variant.format = next;
        variant.currentRevisionId = revision.id;
        variant.automationFlags = { ...jsonObject(variant.automationFlags), reviewTarget: reviewTarget(target, variant) };
        await variant.save({ transaction: t });
        await journal(t, {
          variantId: idOf(variant.id),
          action: "revision_added",
          from: variant.status,
          to: variant.status,
          actor,
          revisionId: revision.id,
          comment: note,
          data: { number: revision.number, format: { from: prev, to: next } },
        });
        return variant;
      });
      return variantDTO(variant);
    },

    // ---- review ----

    async submitForReview(actor, variantId, opts = {}) {
      assertActor(actor);
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (variant.currentRevisionId == null) throw validation("Variant has no revision to submit");
        let task: AgentTaskModel | null = null;
        if (opts.taskId != null) {
          task = await loadTask(actor, opts.taskId, t);
          if (task.variantId != null && idOf(task.variantId) !== idOf(variant.id)) throw validation("Task is for another variant");
          if (task.variantId == null && task.publicationId != null && idOf(task.publicationId) !== idOf(publication.id)) {
            throw validation("Task is for another publication");
          }
          if (actor.type === "agent") {
            if (videoBuildOf(task.payload)) {
              if (task.status === "done" && task.workerId === actor.workerId && jsonObject(task.result).revisionId === variant.currentRevisionId) return variant;
              throw validation("Сохраните итог сборки с taskId и submit=true.");
            }
            assertHolder(actor, task);
            await checkTaskVariant(t, task, variant);
          }
        } else {
          await checkImplicitAssignment(t, actor, variant);
        }
        if (variant.status !== "pending_review") {
          await move(t, variant, "pending_review", actor, "submitted", { taskId: opts.taskId, comment: opts.comment ?? null });
        }
        // A task dedicated to this variant is answered by the submit; a multi-account generate task is closed by completeTask.
        if (task && OPEN_TASK.includes(task.status) && task.variantId != null) {
          await finishTask(t, actor, task, {
            status: "done",
            finishedAt: clock(),
            lockedUntil: null,
            result: { variantId: idOf(variant.id), revisionId: idOrNull(variant.currentRevisionId) },
          });
        }
        return variant;
      });
      return variantDTO(variant);
    },

    async approve(actor, variantId, expectedRevisionId, comment) {
      assertHuman(actor);
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        assertCan(variant, "approved", "user");
        if (variant.currentRevisionId == null || idOf(variant.currentRevisionId) !== String(expectedRevisionId)) {
          throw new WorkflowError("CONFLICT", "The variant has a newer revision than the one reviewed", {
            currentRevisionId: idOrNull(variant.currentRevisionId),
            expectedRevisionId,
          });
        }
        const account = await checkReviewTarget(t, publication.projectId, variant);
        await checkMaterial(t, variant);
        variant.automationFlags = { ...jsonObject(variant.automationFlags), reviewTarget: reviewTarget(account, variant) };
        const now = clock();
        variant.approvedRevisionId = idOf(variant.currentRevisionId);
        variant.approvedAt = now;
        variant.approvedByUserId = actor.userId;
        variant.errorReason = null;
        variant.needsHuman = false;
        await cancelOpenTasks(t, idOf(variant.id), "superseded by approval");
        if (account.publishMode === "openpost") {
          // OpenPost posts it itself: no agent publish task; approved → scheduled in the sender's queue.
          await move(t, variant, "approved", actor, "approved", { comment: comment ?? null });
          await queueForSender(t, variant, publication, actor);
          return variant;
        }
        if (account.publishMode === "human") {
          // Only a person posts here: no publish task; the human marks it published with the link.
          await move(t, variant, "approved", actor, "approved", { comment: comment ?? null, data: { publishMode: "human" } });
          return variant;
        }
        const task = await createPublishTask(t, actor, variant, publication, {
          runAt: maxDate(now, variant.scheduledAt ?? publication.scheduledAt),
        });
        await move(t, variant, "approved", actor, "approved", { comment: comment ?? null, taskId: idOf(task.id) });
        return variant;
      });
      return variantDTO(variant);
    },

    async requestChanges(actor, variantId, comment, opts = {}) {
      assertHuman(actor);
      const given = typeof comment === "string" ? comment.trim() : "";
      // Chunks to use in the rework, each with what to do with it.
      const projectOf = opts.chunks != null ? (await loadVariant(actor, variantId)).publication.projectId : null;
      const requested = projectOf != null ? await chunkRequestsInput(idOf(projectOf), opts.chunks) : undefined;
      const chunkIds = requested?.chunkIds ?? [];
      const chunkNames = chunkIds.length
        ? new Map((await ChunkModel.findAll({ where: { id: { [Op.in]: chunkIds } }, attributes: ["id", "name"] })).map((c) => [idOf(c.id), c.name]))
        : new Map<string, string>();
      /** «Используй чанки…» for the dialog's chunks plus the «chunk» edits a variant sees. */
      const chunkBlock = (edits: Array<{ chunkId: string; name: string; note: string }>) => {
        const ids = [...chunkIds];
        const notes: Record<string, string> = { ...(requested?.chunkNotes ?? {}) };
        const names = new Map(chunkNames);
        for (const e of edits) {
          if (!ids.includes(e.chunkId)) ids.push(e.chunkId);
          names.set(e.chunkId, e.name);
          const key = String(e.chunkId);
          notes[key] = notes[key] ? `${notes[key]}\n${e.note}` : e.note;
        }
        const text = ids.length
          ? "Используй чанки (они в `chunks` задания, у каждого `note` — что сделать):\n" +
            ids.map((id) => `- «${names.get(id) ?? `#${id}`}»${notes[String(id)] ? `: ${notes[String(id)]}` : ""}`).join("\n")
          : null;
        return { ids, notes, names, text };
      };
      // Without a comment or chunks there must be open video edits to send (checked again inside the transaction).
      if (!given && !chunkIds.length && !(await VideoNoteModel.count({ where: { [Op.and]: [await visibleWhere(variantId), { status: "open" }] } }))) {
        nonEmpty(comment, "comment");
      }
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        assertCan(variant, "changes_requested", "user");

        /** One variant → revise task with its open video edits (they are optional when there is a comment). */
        const sendTo = async (target: PostVariantModel, extra: { sharedFrom?: string } = {}) => {
          const notes = await openNotesBrief(idOf(target.id), t);
          if (notes.ids.length) await VideoNoteModel.update({ sentAt: clock() }, { where: { id: { [Op.in]: notes.ids }, sentAt: null }, transaction: t });
          const chunks = chunkBlock(notes.chunks);
          const chunkText = chunks.text;
          const text = given || (notes.ids.length || chunkText ? null : nonEmpty(comment, "comment"));
          await cancelOpenTasks(t, idOf(target.id), "superseded by change request");
          const intro = extra.sharedFrom ? `Общие правки видео, отправлены вместе с вариантом «${extra.sharedFrom}».` : null;
          const task = await insertTask(t, actor, {
            projectId: idOf(publication.projectId),
            type: "revise",
            title: `Доработка: ${publication.name} — ${await accountName(idOrNull(target.accountId), t)}`,
            instructions: [intro, text, chunkText, notes.text].filter(Boolean).join("\n\n"),
            publicationId: idOf(publication.id),
            variantId: idOf(target.id),
            accountIds: target.accountId == null ? [] : [idOf(target.accountId)],
            payload: {
              revisionId: idOrNull(target.currentRevisionId),
              topicId: idOrNull(publication.rubricId),
              ...(notes.ids.length ? { videoNoteIds: notes.ids } : {}),
              ...(chunks.ids.length ? { chunkIds: chunks.ids, chunkNotes: chunks.notes } : {}),
            },
          });
          const chunksData = chunks.ids.length
            ? { chunks: chunks.ids.map((id) => ({ chunkId: id, name: chunks.names.get(id) ?? null, note: chunks.notes[String(id)] ?? null })) }
            : {};
          const data = { ...(notes.ids.length ? { videoNoteIds: notes.ids, ...(extra.sharedFrom ? { sharedWith: idOf(variant.id) } : {}) } : {}), ...chunksData };
          await move(t, target, "changes_requested", actor, "changes_requested", {
            // The journal shows the chunks too (data.chunks has them by id).
            comment: [text, chunkText].filter(Boolean).join("\n\n") || `Правки на видео: ${notes.ids.length}`,
            taskId: idOf(task.id),
            data: Object.keys(data).length ? data : undefined,
          });
          return notes;
        };

        const notes = await sendTo(variant);
        // Edits shared between platforms with the same video go to those variants too (only the ones
        // waiting for review; a variant already being reworked keeps its task and sees the edits anyway).
        // Only on request («на все площадки»): by default the edits go with this variant alone.
        const peers = opts.allPlatforms && notes.peerVariantIds.length
          ? await PostVariantModel.findAll({
              where: { id: { [Op.in]: notes.peerVariantIds }, publicationId: publication.id, status: "pending_review" },
              order: [["id", "ASC"]],
              transaction: t,
              lock: t.LOCK.UPDATE,
            })
          : [];
        const fromName = await accountName(idOrNull(variant.accountId), t);
        for (const peer of peers) await sendTo(peer, { sharedFrom: fromName });
        return variant;
      });
      return variantDTO(variant);
    },

    async reject(actor, variantId, opts = {}) {
      assertHuman(actor);
      const comment = typeof opts.comment === "string" && opts.comment.trim() ? opts.comment.trim() : null;
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        assertCan(variant, "rejected", "user");
        await cancelDependentWork(t, actor, variant);
        await cancelOpenTasks(t, idOf(variant.id), "variant rejected");
        await move(t, variant, "rejected", actor, "rejected", { comment });
        if (opts.redo) {
          const task = await insertTask(t, actor, {
            projectId: idOf(publication.projectId),
            type: "generate",
            title: `Заново: ${publication.name} — ${await accountName(idOrNull(variant.accountId), t)}`,
            instructions: comment,
            publicationId: idOf(publication.id),
            variantId: idOf(variant.id),
            accountIds: variant.accountId == null ? [] : [idOf(variant.accountId)],
            payload: { redo: true, rejectedRevisionId: idOrNull(variant.currentRevisionId), topicId: idOrNull(publication.rubricId) },
          });
          await move(t, variant, "generating", actor, "redo_requested", { comment, taskId: idOf(task.id) });
        }
        return variant;
      });
      return variantDTO(variant);
    },

    async revokeApproval(actor, variantId, comment) {
      assertHuman(actor);
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (variant.status !== "approved" && variant.status !== "scheduled") throw invalidTransition(variant.status, "pending_review", "user");
        const left = await leaveScheduled(t, actor, variant, publication, "approval revoked");
        const cancelled = await cancelOpenTasks(t, idOf(variant.id), "approval revoked", ["publish"]);
        await cancelDependentWork(t, actor, variant);
        variant.approvedRevisionId = null;
        variant.approvedAt = null;
        variant.approvedByUserId = null;
        await move(t, variant, "pending_review", actor, "approval_revoked", {
          comment: comment ?? null,
          data: {
            cancelledTaskIds: [...left.cancelledTaskIds, ...cancelled],
            ...(left.unscheduleTaskId ? { unscheduleTaskId: left.unscheduleTaskId } : {}),
          },
        });
        return variant;
      });
      return variantDTO(variant);
    },

    async addComment(actor, variantId, comment) {
      assertActor(actor);
      const text = nonEmpty(comment, "comment");
      const event = await runTx(async (t) => {
        const { variant } = await loadVariant(actor, variantId, t);
        return journal(t, {
          variantId: idOf(variant.id),
          action: "commented",
          from: variant.status,
          to: variant.status,
          actor,
          revisionId: idOrNull(variant.currentRevisionId),
          comment: text,
        });
      });
      return toEventDTO(event) as ReviewEventDTO;
    },

    // ---- publish ----

    async markPublished(actor, variantId, result: PublishResultInput, opts = {}) {
      assertActor(actor);
      const externalUrl = nonEmpty(result?.externalUrl, "externalUrl");
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (result.screenshotMediaId != null) await assertMedia(idOf(publication.projectId), [result.screenshotMediaId], t);
        const actorType = actorFields(actor).actorType;
        assertCan(variant, "published", actorType);
        const now = clock();
        const resultData = { externalUrl, screenshotMediaId: result.screenshotMediaId ?? null };
        let taskId: string | null = null;
        if (actor.type === "agent") {
          if (variant.status !== "publishing" && variant.status !== "scheduled") {
            throw invalidTransition(variant.status, "published", "agent");
          }
          // publishing: the publish task; scheduled (agent-queued on the platform): the verify task.
          const task = await heldPublishTask(t, actor, variant, opts.taskId);
          taskId = idOf(task.id);
          await finishTask(t, actor, task, { status: "done", finishedAt: now, lockedUntil: null, result: resultData });
        } else {
          if (variant.status === "scheduled") assertNotSending(variant);
          const open = await openTasksOf(t, idOf(variant.id), ["publish", "verify"]);
          for (const task of open) {
            await task.update({ status: "done", finishedAt: now, lockedUntil: null, result: { ...resultData, byUserId: actorFields(actor).userId } }, { transaction: t });
            await logStatus(t, task, actor, "done", "отмечено человеком");
            taskId = idOf(task.id);
          }
        }
        const manual = variant.status !== "publishing" && variant.status !== "scheduled";
        variant.externalUrl = externalUrl;
        variant.screenshotMediaId = result.screenshotMediaId ?? null;
        variant.publishedAt = result.publishedAt ?? now;
        variant.errorReason = null;
        variant.needsHuman = false;
        await move(t, variant, "published", actor, manual ? "manual_published" : "published", { taskId, data: resultData });
        return variant;
      });
      return variantDTO(variant);
    },

    async markScheduled(actor, variantId, input: ScheduledInput, opts) {
      assertAgent(actor);
      const scheduledFor = input?.scheduledFor instanceof Date ? input.scheduledFor : null;
      if (!scheduledFor || Number.isNaN(scheduledFor.getTime())) throw validation("scheduledFor must be a date", { field: "scheduledFor" });
      if (opts?.taskId == null) throw validation("taskId is required (the publish task you hold)", { field: "taskId" });
      const externalUrl = typeof input.externalUrl === "string" && input.externalUrl.trim() ? input.externalUrl.trim() : null;
      const note = typeof input.note === "string" && input.note.trim() ? input.note.trim() : null;
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (input.screenshotMediaId != null) await assertMedia(idOf(publication.projectId), [input.screenshotMediaId], t);
        assertCan(variant, "scheduled", "agent");
        const task = await heldPublishTask(t, actor, variant, opts.taskId);
        const now = clock();
        await finishTask(t, actor, task, {
          status: "done",
          finishedAt: now,
          lockedUntil: null,
          result: { scheduledFor: scheduledFor.toISOString(), externalUrl, screenshotMediaId: input.screenshotMediaId ?? null, note },
        });
        variant.platformScheduledAt = scheduledFor;
        if (externalUrl) variant.externalUrl = externalUrl;
        if (input.screenshotMediaId != null) variant.screenshotMediaId = input.screenshotMediaId;
        // Keep a warning if the destination changed while the agent was posting.
        if (!variant.needsHuman) variant.errorReason = null;
        // Check after the platform's time (+ grace); a time already past is checked right away.
        const runAt = scheduledFor.getTime() <= now.getTime() ? now : new Date(scheduledFor.getTime() + verifyGraceMs());
        const verify = await insertTask(t, actor, {
          projectId: idOf(publication.projectId),
          type: "verify",
          title: `Проверка: ${publication.name} — ${await accountName(idOrNull(variant.accountId), t)}`,
          instructions:
            `Проверьте, что пост вышел на площадке (был запланирован на ${scheduledFor.toISOString()}` +
            `${externalUrl ? `, ${externalUrl}` : ""}). Вышел — openpost.publish.done со ссылкой на пост (и скриншотом); ` +
            "не вышел — openpost.publish.failed с причиной.",
          publicationId: idOf(publication.id),
          variantId: idOf(variant.id),
          accountIds: variant.accountId == null ? [] : [idOf(variant.accountId)],
          payload: {
            scheduledFor: scheduledFor.toISOString(),
            externalUrl,
            revisionId: idOrNull(variant.approvedRevisionId),
            publishTaskId: idOf(task.id),
            originalTarget: jsonObject(variant.automationFlags).reviewTarget ?? null,
          },
          runAt,
          assignedWorkerId: idOrNull(task.assignedWorkerId),
        });
        await move(t, variant, "scheduled", actor, "scheduled", {
          taskId: idOf(task.id),
          comment: note,
          data: {
            scheduledFor: scheduledFor.toISOString(),
            externalUrl,
            screenshotMediaId: input.screenshotMediaId ?? null,
            verifyTaskId: idOf(verify.id),
            verifyAt: runAt.toISOString(),
          },
        });
        return variant;
      });
      return variantDTO(variant);
    },

    async markFailed(actor, variantId, reason, opts = {}) {
      assertActor(actor);
      const text = nonEmpty(reason, "reason");
      const variant = await runTx(async (t) => {
        const { variant } = await loadVariant(actor, variantId, t);
        assertCan(variant, "failed", actorFields(actor).actorType);
        const now = clock();
        let taskId: string | null = null;
        if (actor.type === "agent") {
          const task = await heldPublishTask(t, actor, variant, opts.taskId);
          taskId = idOf(task.id);
          await finishTask(t, actor, task, { status: "failed", finishedAt: now, lockedUntil: null, lastError: text });
        } else {
          for (const task of await openTasksOf(t, idOf(variant.id), ["publish", "verify"])) {
            await task.update({ status: "failed", finishedAt: now, lockedUntil: null, lastError: text }, { transaction: t });
            await logStatus(t, task, actor, "failed", text);
            taskId = idOf(task.id);
          }
        }
        variant.errorReason = text;
        variant.needsHuman = opts.needsHuman ?? true;
        await move(t, variant, "failed", actor, "publish_failed", { comment: text, taskId, data: { needsHuman: variant.needsHuman } });
        return variant;
      });
      return variantDTO(variant);
    },

    async retryPublish(actor, variantId, opts = {}) {
      assertActor(actor);
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        assertCan(variant, "publishing", actorFields(actor).actorType);
        // needsHuman = the post may already be out, or only a person can fix it: a human checks first.
        if (actor.type === "agent" && variant.status !== "failed") throw invalidTransition(variant.status, "publishing", "agent");
        if (actor.type === "agent" && variant.needsHuman) {
          throw forbidden("This failure is marked needsHuman: a human has to check the platform before it is retried");
        }
        if ((await publishModeOf(idOrNull(variant.accountId), t)) === "human") {
          throw validation("Only a person posts to this account: publish it yourself and mark it published with the link", {
            field: "publishMode",
          });
        }
        if (!variant.approvedRevisionId || variant.approvedRevisionId !== variant.currentRevisionId) {
          throw new WorkflowError("CONFLICT", "Текущая версия не утверждена.");
        }
        await checkReviewTarget(t, publication.projectId, variant);
        await checkMaterial(t, variant);
        if (opts.workerId != null) await assertAssignable(actor, opts.workerId, t);
        await cancelOpenTasks(t, idOf(variant.id), "superseded by retry", ["publish"]);
        if ((await publishModeOf(idOrNull(variant.accountId), t)) === "openpost") {
          // OpenPost's sender retries now. failed → scheduled is not an edge of VARIANT_TRANSITIONS, so
          // the retry goes failed → publishing (user) with no agent task: the sender also picks up
          // `publishing` variants of openpost accounts that have no open publish task (./sender.ts).
          const previousError = variant.errorReason;
          variant.errorReason = null;
          variant.needsHuman = false;
          variant.platformScheduledAt = clock();
          setSendMarker(variant, null);
          await move(t, variant, "publishing", actor, "publish_started", {
            data: { retry: true, previousError, sender: "openpost", scheduledFor: variant.platformScheduledAt.toISOString() },
          });
          return variant;
        }
        const task = await createPublishTask(t, actor, variant, publication, {
          runAt: clock(),
          assignedWorkerId: opts.workerId ?? null,
          retry: true,
        });
        const previousError = variant.errorReason;
        variant.errorReason = null;
        variant.needsHuman = false;
        await move(t, variant, "publishing", actor, "publish_started", {
          taskId: idOf(task.id),
          data: { retry: true, previousError, assignedWorkerId: opts.workerId ?? null },
        });
        return variant;
      });
      return variantDTO(variant);
    },

    async markPublishedManually(actor, variantId, result) {
      assertActor(actor);
      if (actor.type === "user" && actor.via === "assistant") {
        throw forbidden("Only a human can do this: the assistant cannot mark a post published manually");
      }
      const externalUrl = nonEmpty(result?.externalUrl, "externalUrl");
      const actorType = actorFields(actor).actorType;
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (variant.status !== "approved" && variant.status !== "failed" && variant.status !== "scheduled") {
          throw invalidTransition(variant.status, "published", actorType);
        }
        if (variant.status === "scheduled") assertNotSending(variant);
        if (result.screenshotMediaId != null) await assertMedia(idOf(publication.projectId), [result.screenshotMediaId], t);
        const now = clock();
        const cancelled = await cancelOpenTasks(t, idOf(variant.id), "published manually", ["publish", "verify"]);
        setSendMarker(variant, null);
        variant.externalUrl = externalUrl;
        variant.screenshotMediaId = result.screenshotMediaId ?? null;
        variant.publishedAt = result.publishedAt ?? now;
        variant.errorReason = null;
        variant.needsHuman = false;
        await move(t, variant, "published", actor, "manual_published", {
          data: { externalUrl, screenshotMediaId: variant.screenshotMediaId, cancelledTaskIds: cancelled },
        });
        return variant;
      });
      return variantDTO(variant);
    },

    async cancelVariant(actor, variantId, comment) {
      assertActor(actor);
      const variant = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        assertCan(variant, "cancelled", actorFields(actor).actorType);
        const left = await leaveScheduled(t, actor, variant, publication, "variant cancelled");
        await cancelDependentWork(t, actor, variant);
        const cancelled = await cancelOpenTasks(t, idOf(variant.id), "variant cancelled");
        await move(t, variant, "cancelled", actor, "cancelled", {
          comment: comment ?? null,
          data: {
            cancelledTaskIds: [...left.cancelledTaskIds, ...cancelled],
            ...(left.unscheduleTaskId ? { unscheduleTaskId: left.unscheduleTaskId } : {}),
          },
        });
        return variant;
      });
      return variantDTO(variant);
    },
  };

  return service;
}
