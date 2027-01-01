/**
 * OpenPost v2 contracts — the seam between the service layer and its adapters.
 *
 *   GraphQL (UI, user session)  ─┐
 *                                ├─► WorkflowService ─► models (sequelize)
 *   MCP (agent, opw_ key)       ─┘        │
 *                                         ├─► MediaStorage (local disk now, S3 later)
 *                                         └─► PlanScheduler (cron → generate tasks)
 *
 * Owned by the integrator. Agents implement these interfaces; they don't change them —
 * a needed change goes into the agent's report.
 *
 * Rules that every implementation keeps:
 *  - Approval is the person's: `approve`/`reject`/`revokeApproval`
 *    require `actor.type === "user"`; an agent actor gets ForbiddenError, whatever its key. So do the
 *    other review verdicts and answers (`requestChanges`, `answerQuestion`). Management (cancel, retry,
 *    reassign, schedule) is open to agents, except where it would undo a human's decision or check.
 *    Marking an approved post already live is also available to workers, but not to the in-app assistant.
 *    The one exception is the owner's own choice: an agent they marked «действует от моего имени» speaks as
 *    them through a delegate user actor (services/delegate.ts), journalled with the agent's id.
 *  - Each variant (= post for one platform) is approved separately. No bulk approve.
 *  - Any new revision of a variant resets its approval (approved → pending_review).
 *  - Every status change writes a ReviewEvent (journal) in the same DB transaction.
 */

import type { AdaptRequest, AdaptResult } from "../adaptPlan.js";
import type {
  AccountPublishMode,
  ActorType,
  ContentFormat,
  ReviewAction,
  TaskStatus,
  TaskType,
  VariantFormat,
  VariantStatus,
} from "../../models/enums.js";
import type { Readable } from "node:stream";
import type { RevisionVideo } from "../../models/VariantRevision.js";
import type { VideoNoteDTO } from "../video/notes.js";
import type { TaskLogKind, TaskLogLevel } from "../../models/AgentTaskLog.js";
import type { QuestionAnswer, QuestionOption, QuestionStatus } from "../../models/AgentTaskQuestion.js";
import type { ProgressInput, ReportingInstructions, TaskProgress } from "./progress.js";
import type { ExecProfile } from "../exec.js";
import type { TaskChunk } from "../chunks.js";
import type { PlanHistory, Selection } from "../contentIdeas.js";

// ---- actors ------------------------------------------------------------------------------

export interface UserActor {
  type: "user";
  userId: number;
  /** adminizer admin: sees all projects. */
  isAdmin: boolean;
  /**
   * "assistant" — the human's AI assistant acts for them (mcp/access.ts `callerOfAssistant`). It reaches what the
   * human reaches, but it is not "a human" for the review verdicts: `assertHuman` refuses it, so approval stays
   * a person's click whatever tools the MCP gains later.
   *
   * "delegate" — an agent the owner let act in their name (services/delegate.ts): it is the person for the
   * verdicts, limited to the agent's projects, never an administrator.
   */
  via?: "assistant" | "delegate";
  /** Set with `via: "delegate"`: the agent that acts, and its project limit (empty = all of the owner's). */
  delegate?: Delegate;
}

export interface Delegate {
  workerId: string;
  allowedProjectIds: string[];
}

export interface AgentActor {
  type: "agent";
  workerId: string;
  /** Owner of the key (UserAP id). Agent sees the owner's projects. */
  ownerId: number | null;
  /** Empty = all of the owner's projects. */
  allowedProjectIds: string[];
  /** "consult" = a conversation runner's key: reads and answers conversations only (mcp/scopes.ts). Absent = full. */
  scope?: WorkerScope | null;
  /** The owner let this agent act in their name (verdicts, browser sign-in). Absent = no. */
  actsForOwner?: boolean;
}

export const WORKER_SCOPES = ["consult"] as const;
export type WorkerScope = (typeof WORKER_SCOPES)[number];

export interface SystemActor {
  type: "system";
}

export type Actor = UserActor | AgentActor | SystemActor;
export type { ActorType };

// ---- errors (adapters map them: GraphQL error codes, MCP error results) -------------------

export class WorkflowError extends Error {
  constructor(
    public code: "NOT_FOUND" | "FORBIDDEN" | "INVALID_TRANSITION" | "VALIDATION" | "CONFLICT" | "LEASE_LOST",
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkflowError";
  }
}
export const notFound = (what: string) => new WorkflowError("NOT_FOUND", `${what} not found`);
export const forbidden = (msg = "Forbidden") => new WorkflowError("FORBIDDEN", msg);

// ---- variant state machine ---------------------------------------------------------------

/**
 * Allowed transitions and who may trigger them. `system` covers scheduler/lease expiry.
 * The service enforces this table; tests assert it.
 */
export const VARIANT_TRANSITIONS: Record<VariantStatus, Partial<Record<VariantStatus, ActorType[]>>> = {
  draft: { pending_review: ["user", "agent"], generating: ["user", "agent", "system"], cancelled: ["user", "agent"] },
  generating: {
    pending_review: ["agent", "user"],
    draft: ["user", "system"],
    changes_requested: ["system"], // task ended without a submit (generation_returned)
    rejected: ["system"], // redo task ended without a submit
    cancelled: ["user", "agent"],
  },
  pending_review: {
    approved: ["user"],
    changes_requested: ["user"],
    rejected: ["user"],
    pending_review: ["user", "agent"], // new revision while pending
    cancelled: ["user", "agent"],
  },
  changes_requested: { generating: ["system", "user"], pending_review: ["agent", "user"], rejected: ["user"], cancelled: ["user", "agent"] },
  approved: {
    publishing: ["system", "agent"],
    scheduled: ["system"], // OpenPost's own sender queued it (publishMode=openpost)
    pending_review: ["user", "agent", "system"], // approval revoked, stale destination or new revision
    published: ["user", "agent", "system"], // marked published manually
    cancelled: ["user", "agent"],
  },
  rejected: { generating: ["user"] /* «Сделать заново» */ },
  publishing: {
    published: ["agent", "user", "system"],
    failed: ["agent", "system"],
    approved: ["system"] /* lease returned */,
    scheduled: ["agent"] /* agent queued it on the platform's delayed posting */,
  },
  /**
   * Queued on the platform (agent) or in OpenPost's sender (system) for `platformScheduledAt`.
   * After that time a `verify` task (agent) or the sender (system) confirms it went out.
   * Content is frozen: a human revoke/cancel creates an `unschedule` task for agent-queued posts.
   */
  scheduled: {
    published: ["agent", "user", "system"],
    failed: ["agent", "system"],
    pending_review: ["user", "system"], // human revoke → unschedule, or local queue stopped after an account change
    cancelled: ["user", "agent"], // → unschedule
  },
  published: {},
  failed: { publishing: ["user", "agent", "system"] /* retry */, published: ["user", "agent", "system"] /* manual */, cancelled: ["user", "agent"] },
  cancelled: {},
};

export function canTransition(from: VariantStatus, to: VariantStatus, actor: ActorType): boolean {
  return VARIANT_TRANSITIONS[from]?.[to]?.includes(actor) ?? false;
}

/** Publication-level status is derived from its variants (not stored as truth). */
export type PublicationRollup =
  | "draft"
  | "in_progress" // something generating/pending/changes
  | "approved" // all live variants approved, nothing published yet
  | "partially_published"
  | "published"
  | "needs_help" // any failed
  | "rejected";

// ---- DTOs --------------------------------------------------------------------------------

export interface RevisionInput {
  content: string;
  title?: string | null;
  mediaIds?: string[];
  /** Agent's note: what changed and why. */
  note?: string | null;
  /** Video edit data (scenes, subtitles) shown on the review timeline. Unvalidated input. */
  video?: unknown;
  /** What wrote it: { harness, model, effort }. Unvalidated input; omitted = the exec of the task (taskId). */
  exec?: unknown;
}

export interface VideoBuildInput extends RevisionInput {
  requestId: string;
  expectedRevisionId: string;
  format: VariantFormat;
  separate: boolean;
  frame: string;
  durationSec?: number | null;
}

export interface VariantDTO {
  id: string;
  publicationId: string;
  accountId: string | null;
  status: VariantStatus;
  content: string;
  mediaIds: string[];
  scheduledAt: string | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
  approvedRevisionId: string | null;
  approvedAt: string | null;
  approvedByUserId: number | null;
  externalUrl: string | null;
  screenshotMediaId: string | null;
  publishedAt: string | null;
  /** When the post is queued to go out on the platform (status `scheduled`). */
  platformScheduledAt: string | null;
  /** Who publishes this variant: the account's publish mode. */
  publishMode: AccountPublishMode;
  /** post | short | video | story | video_note — what it is on the platform (services/formats.ts). */
  format: VariantFormat;
  errorReason: string | null;
  needsHuman: boolean;
  /** Open task on this variant (revise/publish), if any. */
  openTaskId: string | null;
  /** The latest publishing run (publish, verify, unschedule or manual task) in any status; null: none, e.g. OpenPost sends it itself. */
  lastRunTaskId: string | null;
}

export interface RevisionDTO {
  id: string;
  variantId: string;
  number: number;
  content: string;
  title: string | null;
  mediaIds: string[];
  authorType: ActorType;
  authorUserId: number | null;
  authorWorkerId: string | null;
  note: string | null;
  /** Video edit data from the agent: scenes and subtitles on the timeline. */
  video: RevisionVideo | null;
  /** What wrote it (harness · model · effort); null = not recorded (humans, older revisions). */
  exec: ExecProfile | null;
  createdAt: string;
}

export interface ReviewEventDTO {
  id: string;
  variantId: string;
  revisionId: string | null;
  action: ReviewAction;
  fromStatus: VariantStatus | null;
  toStatus: VariantStatus | null;
  comment: string | null;
  actorType: ActorType;
  userId: number | null;
  workerId: string | null;
  taskId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface PublicationDTO {
  id: string;
  projectId: string;
  name: string;
  topicId: string | null;
  scheduledAt: string | null;
  rollup: PublicationRollup;
  variants: VariantDTO[];
  /** Set by getPublication when the publication started from a prototype. */
  prototype?: PrototypeState | null;
  formatPlan?: {
    name: string;
    targets: PublicationFormatTarget[];
    missing: PublicationFormatTarget[];
    canFill: boolean;
  } | null;
}

export interface PublicationFormatTarget {
  accountId: string;
  format: VariantFormat;
}

export interface PrototypeState {
  accountId: string;
  approved: boolean;
  /** Platforms not made and not queued yet: a human picks from them after the approval. */
  waitingAccountIds: string[];
  /** Platforms an open task is making. */
  queuedAccountIds: string[];
}

export interface TaskDTO {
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
  payload: Record<string, unknown>;
  runAt: string;
  workerId: string | null;
  assignedWorkerId: string | null;
  claimedAt: string | null;
  lockedUntil: string | null;
  attempt: number;
  maxAttempts: number;
  result: Record<string, unknown> | null;
  lastError: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** The agent's stage plan and where it is now; null until it reports (reset on every claim). */
  progress: TaskProgress | null;
  /** Last sign of life from the holder (claim, heartbeat or progress). */
  lastActivityAt: string | null;
  /** What the runner reported it works on in the current attempt; null until `tasks.plan` with exec. */
  exec: ExecProfile | null;
  /** What a human asked the run to use; null = the runner decides. */
  requestedExec: ExecProfile | null;
}

/** A question the agent asked a human on a task. */
export interface TaskQuestionDTO {
  id: string;
  taskId: string;
  projectId: string;
  workerId: string | null;
  /** `ideas` = the choice of a content plan run's ideas; null = an ordinary question. */
  kind: string | null;
  header: string | null;
  question: string;
  options: QuestionOption[];
  multiSelect: boolean;
  /** The human may write their own answer (or a note to a chosen option). */
  allowOther: boolean;
  /** open (waiting for a human) | answered | cancelled (the task closed unanswered). */
  status: QuestionStatus;
  answer: QuestionAnswer | null;
  answeredByUserId: number | null;
  answeredAt: string | null;
  createdAt: string;
  /** Only in the reply to `askQuestion`: the asker's hold on the task was let go. */
  released?: boolean;
}

export interface AskQuestionInput {
  question: string;
  header?: string | null;
  /** `recommended`: ticked in advance (kind ideas). */
  options?: Array<{ label: string; description?: string | null; recommended?: boolean }>;
  multiSelect?: boolean;
  allowOther?: boolean;
  /** `ideas`: which ideas of a content plan run to write (context `selection`). */
  kind?: "ideas" | null;
  /**
   * Default true: asking lets go of the task (back to the queue, nobody else gets it until the human
   * answers; the answer comes in `questions` on the next claim). false: the agent keeps the task and
   * waits with `getQuestion { waitSeconds }`.
   */
  release?: boolean;
}

/** One line of the task's work log (agent_task_logs). */
export interface TaskLogEntryDTO {
  id: string;
  taskId: string;
  attempt: number;
  /** status (OpenPost: created, claimed, done…) | plan | progress (the agent). */
  kind: TaskLogKind;
  level: TaskLogLevel;
  stage: string | null;
  message: string;
  percent: number | null;
  data: Record<string, unknown> | null;
  actorType: ActorType;
  userId: number | null;
  workerId: string | null;
  createdAt: string;
}

/** What `claimTask` hands the agent: the task plus everything needed to do it. */
export interface TaskContext {
  task: TaskDTO;
  project: { id: string; name: string; description: string | null; agentPrompt: string | null; timezone: string };
  topic: { id: string; name: string; prompt: string | null; expectedOutput: string | null; formats: string[] } | null;
  /** The post type the platforms were chosen by (e.g. «Анонс»): its kind applies to every variant. */
  postType: { id: string; name: string; description: string | null } | null;
  accounts: Array<{
    id: string;
    name: string;
    socialNetwork: string;
    category: string;
    url: string | null;
    postingDescription: string | null;
    /** Who the account speaks to (e.g. «Англоговорящие рестораторы»): write for them. null = no audience set. */
    audience: { id: string; name: string; description: string | null } | null;
    /** Write the account's posts in this language — its audience's (`ru`, `en`, `es`…); null = the project's usual one. */
    language: string | null;
    /** The audience's timezone: the account's own, else the project's. */
    timezone: string;
    /** Best posting time "HH:MM" in `timezone`; set each variant's scheduledAt to it (null = any time). */
    postTime: string | null;
    /** agent | openpost | human. `human` accounts are written and posted only by a person: skip them. */
    publishMode: AccountPublishMode;
    /** Formats the platform has (post, short, video, story, video_note); the first is the default. */
    formats: VariantFormat[];
    /** The format the human chose for this task: use it. null = the agent's choice. */
    format: VariantFormat | null;
  }>;
  /** revise/publish: the variant, its current revision and the reviewer's last comment. */
  variant: VariantDTO | null;
  currentRevision: RevisionDTO | null;
  lastFeedback: string | null;
  /** Video review: the variant's open timecoded notes (answer each with openpost.video.notes.resolve). */
  videoNotes: VideoNoteDTO[];
  /** You must report progress: how, with which tools, and a suggested stage plan. */
  reporting: ReportingInstructions;
  /** Questions asked on this task (any attempt) with the human's answers. */
  questions: TaskQuestionDTO[];
  /** Chunks («Чанки», services/chunks.ts) pinned to this task: ready pieces to use — see `chunkRules`. */
  chunks: TaskChunk[];
  /** How to use `chunks`; null when there are none. */
  chunkRules: string | null;
  /** Skills of the runner the plan wants used. */
  skills: string[];
  /** The human's wish for this run (manual start). */
  runNote: string | null;
  /** Set for a run that offers ideas first: what to do, and what it has made so far. */
  selection:
    | (Selection & {
        howTo: string;
        answered: boolean;
        /** How many publications the run may hold now. */
        limit: number;
        made: Array<{ publicationId: string; name: string }>;
      })
    | null;
  /** New posts of a content plan: what the plan made before and what a human decided. */
  history: PlanHistory | null;
}

export interface CreateTaskInput {
  projectId: string;
  type: TaskType;
  title: string;
  instructions?: string | null;
  accountIds?: string[];
  topicId?: string | null;
  formats?: ContentFormat[];
  publicationId?: string | null;
  variantId?: string | null;
  runAt?: Date;
  assignedWorkerId?: string | null;
  planId?: string | null;
  payload?: Record<string, unknown>;
  /** generate: which of `accountIds` is made first (default: the first one); see services/prototype.ts. */
  prototypeAccountId?: string | null;
  /** Account id → the format the human wants there; stored in payload.variantFormats. */
  variantFormats?: unknown;
  /** Chunks to attach on top of the ones matched by their bindings (payload.chunkIds); see services/chunks.ts. */
  chunkIds?: string[] | null;
  /** chunkId → what to do with it in this task (payload.chunkNotes); keys must be in chunkIds. */
  chunkNotes?: Record<string, string> | null;
  /** What to make it with: { harness, model, effort }. Unvalidated input. */
  requestedExec?: unknown;
  /** A content plan run that offers ideas before writing (services/contentIdeas.ts); new posts only. */
  selection?: Selection | null;
}

export interface CreatePublicationInput {
  projectId: string;
  name: string;
  topicId?: string | null;
  scheduledAt?: Date | null;
  postTypeId?: string | null;
  /** The generate task this answers (closed by completeTask, not here). */
  taskId?: string | null;
  /** One variant per platform, each starting with revision #1. */
  variants: Array<{ accountId: string; scheduledAt?: Date | null; format?: VariantFormat | null; revision: RevisionInput }>;
  /** true → variants go straight to pending_review (agent default); false → draft. */
  submit?: boolean;
}

export interface UpdatePublicationInput {
  name?: string;
  topicId?: string | null;
}

export interface PublishResultInput {
  externalUrl: string;
  screenshotMediaId?: string | null;
  publishedAt?: Date;
}

export interface ScheduledInput {
  /** When the platform will publish it. */
  scheduledFor: Date;
  /** Link to the scheduled post / platform's queue entry, if there is one. */
  externalUrl?: string | null;
  screenshotMediaId?: string | null;
  note?: string | null;
}

export const TASK_SOURCES = ["plan", "auto", "human"] as const;
export const TASK_SORT_FIELDS = ["runAt", "title", "status"] as const;
export const TASK_SORT_DIRECTIONS = ["asc", "desc"] as const;

export interface TaskFilter {
  projectId?: string;
  status?: TaskStatus[];
  type?: TaskType[];
  workerId?: string;
  effectiveWorkerId?: string;
  source?: (typeof TASK_SOURCES)[number];
  socialNetwork?: string;
  needsAttention?: boolean;
  hideCompletedSystemTasks?: boolean;
  historyDays?: number;
  publishedDays?: number;
  from?: Date;
  before?: Date;
  sortBy?: (typeof TASK_SORT_FIELDS)[number];
  sortDirection?: (typeof TASK_SORT_DIRECTIONS)[number];
  limit?: number;
  offset?: number;
}

export interface VariantFilter {
  projectId?: string;
  status?: VariantStatus[];
  accountId?: string;
  needsHuman?: boolean;
  limit?: number;
  offset?: number;
}

/**
 * What the agent reports when it completes a `check_feedback` task (task.result). The service
 * normalizes it: unknown keys are dropped, `newCount`/`needsReplyCount` are derived from `items`
 * when missing.
 */
export interface FeedbackReport {
  /** One or two sentences for the human, e.g. «2 новых отзыва, один негативный». */
  summary: string;
  newCount: number;
  needsReplyCount: number;
  items: FeedbackItem[];
}

export interface FeedbackItem {
  /** comment | review | message | mention */
  kind: string;
  url: string | null;
  author: string | null;
  /** The text, or a short excerpt of it. */
  text: string;
  /** 1..5 for reviews with a rating. */
  rating: number | null;
  /** ISO time it was posted, when known. */
  postedAt: string | null;
  /** positive | neutral | negative | question */
  tone: string | null;
  needsReply: boolean;
  /** The agent's suggested reply (not posted: replies are a human's call for now). */
  suggestedReply: string | null;
}

// ---- WorkflowService (agent A) -----------------------------------------------------------

/**
 * Single entry point for state changes. Every method checks the actor's project access
 * (user: owner or admin; agent: owner's projects ∩ allowedProjectIds) and the transition table.
 */
export interface WorkflowService {
  // tasks
  createTask(actor: Actor, input: CreateTaskInput): Promise<TaskDTO>;
  listTasks(actor: Actor, filter: TaskFilter): Promise<{ items: TaskDTO[]; total: number }>;
  getTask(actor: Actor, taskId: string): Promise<TaskContext>;
  /** Agent takes the next due pending task it may see (optionally of given types/project). Lease = TASK_LEASE_SECONDS. */
  claimTask(actor: AgentActor, opts?: { types?: TaskType[]; projectId?: string }): Promise<TaskContext | null>;
  heartbeat(actor: AgentActor, taskId: string): Promise<{ lockedUntil: string }>;
  /** The holder plans stages / reports a step. Appends to the log and extends the lease like heartbeat. */
  reportProgress(actor: AgentActor, taskId: string, input: ProgressInput): Promise<{ lockedUntil: string; progress: TaskProgress }>;
  /** The holder asks a human a question (shown in the UI and the bell). */
  askQuestion(actor: AgentActor, taskId: string, input: AskQuestionInput): Promise<TaskQuestionDTO>;
  /**
   * A question with its answer. `waitSeconds` > 0: wait up to that long for the answer (long poll);
   * the holder's lease is extended meanwhile.
   */
  getQuestion(actor: Actor, questionId: string, opts?: { waitSeconds?: number }): Promise<TaskQuestionDTO>;
  listQuestions(actor: Actor, filter: { taskId?: string; projectId?: string; status?: QuestionStatus[] }): Promise<TaskQuestionDTO[]>;
  /** Human only: choose options and / or write an answer. */
  answerQuestion(actor: UserActor, questionId: string, answer: { selected?: string[]; text?: string | null }): Promise<TaskQuestionDTO>;
  /** The task's work log, oldest first; `afterId` for polling new lines. */
  listTaskLog(actor: Actor, taskId: string, opts?: { afterId?: string; limit?: number }): Promise<TaskLogEntryDTO[]>;
  completeTask(actor: Actor, taskId: string, result?: Record<string, unknown>): Promise<TaskDTO>;
  /** retry=true → back to pending (attempt++ until maxAttempts, then failed). */
  failTask(actor: Actor, taskId: string, error: string, opts?: { retry?: boolean }): Promise<TaskDTO>;
  releaseTask(actor: AgentActor, taskId: string): Promise<TaskDTO>;
  cancelTask(actor: Actor, taskId: string): Promise<TaskDTO>;
  dismissTask(actor: Actor, taskId: string): Promise<TaskDTO>;
  reassignTask(actor: Actor, taskId: string, workerId: string | null): Promise<TaskDTO>;
  /** Fails expired publish tasks for human review. Requeues other expired tasks while attempts remain. */
  expireLeases(now?: Date): Promise<number>;

  // content
  createPublication(actor: Actor, input: CreatePublicationInput): Promise<PublicationDTO>;
  updatePublication(actor: Actor, publicationId: string, input: UpdatePublicationInput): Promise<PublicationDTO>;
  getPublication(actor: Actor, publicationId: string): Promise<PublicationDTO>;
  adaptVariant(actor: Actor, request: AdaptRequest): Promise<AdaptResult>;
  queueVideoBuild(actor: UserActor, variantId: string, input: VideoBuildInput): Promise<TaskDTO>;
  videoBuild(actor: Actor, variantId: string): Promise<{ task: TaskDTO | null; serverTime: string }>;
  fillPublicationFormats(actor: Actor, publicationId: string): Promise<number>;
  /** After the prototype is approved: a task for some of the waiting platforms. */
  continuePrototype(actor: Actor, publicationId: string, accountIds: string[]): Promise<TaskDTO>;
  addVariant(
    actor: Actor,
    publicationId: string,
    accountId: string,
    revision: RevisionInput,
    opts?: { submit?: boolean; format?: VariantFormat | null },
  ): Promise<VariantDTO>;
  /** New immutable revision. Resets approval. Agent: variant must be generating/changes_requested/pending_review/draft. */
  addRevision(actor: Actor, variantId: string, input: RevisionInput, opts?: { taskId?: string; expectedRevisionId?: string; expectedTargetVersion?: string | null; approve?: boolean; submitVideoBuild?: boolean }): Promise<RevisionDTO>;
  listRevisions(actor: Actor, variantId: string): Promise<RevisionDTO[]>;
  listEvents(actor: Actor, variantId: string): Promise<ReviewEventDTO[]>;
  listVariants(actor: Actor, filter: VariantFilter): Promise<{ items: VariantDTO[]; total: number }>;
  setVariantSchedule(actor: Actor, variantId: string, scheduledAt: Date | null): Promise<VariantDTO>;
  /**
   * Changes what the variant is on its platform (post → short…). Not after approval: an approved /
   * scheduled / published variant must be taken back first (CONFLICT).
   */
  setVariantFormat(actor: Actor, variantId: string, format: VariantFormat): Promise<VariantDTO>;

  // review
  /** draft/generating/changes_requested → pending_review. Closes the revise task if taskId given. */
  submitForReview(actor: Actor, variantId: string, opts?: { taskId?: string; comment?: string }): Promise<VariantDTO>;
  /** Human only. Approves the CURRENT revision (expectedRevisionId guards against approving something unseen). Creates the publish task at max(now, scheduledAt). */
  approve(actor: UserActor, variantId: string, expectedRevisionId: string, comment?: string): Promise<VariantDTO>;
  /**
   * Human only. Creates a revise task for this variant only. The comment is required unless the
   * variant has open video notes: they go into the task (instructions + payload.videoNoteIds).
   */
  /** `chunks`: chunks to use in the rework (services/chunks.ts ChunkRequest). `allPlatforms`: shared edits also go to the other platforms with the same video (default: this variant only). */
  requestChanges(actor: UserActor, variantId: string, comment: string, opts?: { chunks?: unknown; allPlatforms?: boolean }): Promise<VariantDTO>;
  /** Human only. redo=true → new generate task for this platform. */
  reject(actor: UserActor, variantId: string, opts?: { comment?: string; redo?: boolean }): Promise<VariantDTO>;
  /** Human only, before publish: approved → pending_review, cancels the open publish task. */
  revokeApproval(actor: UserActor, variantId: string, comment?: string): Promise<VariantDTO>;
  /** Agent feedback/questions to the reviewer without changing status (journal only). */
  addComment(actor: Actor, variantId: string, comment: string): Promise<ReviewEventDTO>;

  // publish
  /** Agent (holding the publish task) or human. publishing → published. */
  markPublished(actor: Actor, variantId: string, result: PublishResultInput, opts?: { taskId?: string }): Promise<VariantDTO>;
  /**
   * Agent holding the publish task: publishing → scheduled (queued with the platform's own delayed
   * posting). Closes the publish task and creates a `verify` task at scheduledFor + VERIFY_GRACE_MINUTES.
   * The verify task is finished with markPublished / markFailed (scheduled → published / failed).
   */
  markScheduled(actor: AgentActor, variantId: string, input: ScheduledInput, opts: { taskId: string }): Promise<VariantDTO>;
  /** publishing/scheduled → failed; needsHuman flags "Требует помощи". */
  markFailed(actor: Actor, variantId: string, reason: string, opts?: { needsHuman?: boolean; taskId?: string }): Promise<VariantDTO>;
  /** Human: failed → publishing with a new publish task. */
  retryPublish(actor: Actor, variantId: string, opts?: { workerId?: string | null }): Promise<VariantDTO>;
  /** Human, agent worker or admin key (not the assistant): approved/failed/scheduled → published with link (+ optional screenshot). */
  markPublishedManually(actor: Actor, variantId: string, result: PublishResultInput): Promise<VariantDTO>;
  cancelVariant(actor: Actor, variantId: string, comment?: string): Promise<VariantDTO>;
}

// ---- access helper (agent A provides; D/E/F reuse) ---------------------------------------

export interface ProjectAccess {
  /** Project ids the actor may touch; `null` = all (admin/system). */
  projectIdsFor(actor: Actor): Promise<string[] | null>;
  /** Throws WorkflowError FORBIDDEN/NOT_FOUND. */
  assertProject(actor: Actor, projectId: string): Promise<void>;
}

// ---- MediaStorage (agent B) --------------------------------------------------------------

export interface StoredFile {
  storagePath: string; // relative to MEDIA_ROOT
  size: number;
}

/** Byte storage only; MediaFile rows are managed by MediaService. Local disk now, S3 later. */
export interface MediaStorage {
  /** Streams to disk, enforcing maxBytes (throws VALIDATION when exceeded, removing the partial file). */
  put(storagePath: string, body: Readable, opts: { maxBytes: number }): Promise<StoredFile>;
  get(storagePath: string, range?: { start: number; end?: number }): Promise<{ stream: Readable; size: number }>;
  stat(storagePath: string): Promise<{ size: number } | null>;
  remove(storagePath: string): Promise<void>;
  /**
   * Absolute path of a stored file on this machine, for tools that need a real file (ffmpeg).
   * Local disk only; a remote storage leaves it out and video processing is skipped.
   */
  localPath?(storagePath: string): string;
}

export interface UploadSlot {
  mediaId: string;
  /** `PUT` here with the bytes, same Authorization header. */
  uploadUrl: string; // /api/agent/v1/uploads/<mediaId>
  method: "PUT";
  maxBytes: number;
  expiresAt: string;
}

export interface MediaDTO {
  id: string;
  projectId: string;
  variantId: string | null;
  name: string;
  kind: string;
  source: string;
  mimeType: string;
  size: number;
  status: string;
  url: string; // /media/<id>
  previewUrl: string | null;
  generationPrompt: string | null;
  /** video/audio: what ffmpeg found (null until processed, or for images). */
  av: MediaAvSummary | null;
  createdAt: string;
}

export interface MediaAvSummary {
  status: "running" | "done" | "failed";
  error: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasVideo: boolean | null;
  hasAudio: boolean | null;
  videoCodec: string | null;
  audioCodec: string | null;
  /**
   * Light copy for playback (GET /media/<id>/preview): same timeline, smaller. null = play the
   * original (it is light already, or the copy is not ready / failed — see proxyBuilding).
   */
  proxy: { url: string; width: number; height: number; size: number } | null;
  /** The light copy is being made right now. */
  proxyBuilding: boolean;
  /** Filmstrip sprite at GET /media/<id>/storyboard: tile i = frame at i × intervalSec. */
  storyboard: { intervalSec: number; count: number; cols: number; rows: number; tileW: number; tileH: number } | null;
}

export interface MediaService {
  createUploadSlot(actor: Actor, input: { projectId: string; name: string; mimeType: string; size?: number; generationPrompt?: string | null }): Promise<UploadSlot>;
  /** Called by the PUT route. pending → ready. */
  receiveUpload(actor: Actor, mediaId: string, body: Readable, contentType?: string): Promise<MediaDTO>;
  /** UI upload in one step (multipart/stream). */
  upload(actor: Actor, input: { projectId: string; name: string; mimeType: string; body: Readable; generationPrompt?: string | null }): Promise<MediaDTO>;
  get(actor: Actor, mediaId: string): Promise<MediaDTO>;
  list(actor: Actor, filter: { projectId: string; kind?: string; limit?: number; offset?: number }): Promise<{ items: MediaDTO[]; total: number }>;
  remove(actor: Actor, mediaId: string): Promise<void>;
}

// ---- PlanScheduler (agent C) -------------------------------------------------------------

export interface PlanRunResult {
  planId: string;
  taskId: string;
  ranAt: string;
}

/** A manual run may differ from the plan this once. */
export interface PlanRunOptions {
  ideas?: number | null;
  picks?: number | null;
  askIdeas?: boolean | null;
  /** The human's wish for this run. */
  note?: string | null;
  /** { harness, model, effort } over the plan's. */
  exec?: unknown;
  /** Only this worker may take it. */
  workerId?: string | null;
}

export interface PlanScheduler {
  start(): void;
  stop(): void;
  /**
   * One pass: due plans → generate tasks (accounts with publishMode=human get a `manual` reminder
   * instead), due accounts → `check_feedback` tasks; also calls WorkflowService.expireLeases.
   * Returns created task count.
   */
  tick(now?: Date): Promise<number>;
  runNow(actor: Actor, planId: string, options?: PlanRunOptions): Promise<PlanRunResult>;
  /** Next N fire times (ISO) for a cron in a timezone; throws VALIDATION on bad cron. */
  preview(cron: string, timezone: string, count?: number, from?: Date): string[];
  /** Recompute nextRunAt after create/update of a plan. */
  reschedule(planId: string): Promise<void>;
  /** Recompute an account's feedbackNextAt after its feedbackCheck/timezone (or its project's timezone) changed. */
  rescheduleFeedback(accountId: string): Promise<void>;
}

// ---- worker keys (agent D) ---------------------------------------------------------------

export interface WorkerKeys {
  /** Returns the plaintext key ONCE. */
  issue(
    actor: UserActor | AgentActor,
    input: { name: string; allowedProjectIds?: string[]; scope?: WorkerScope | null },
  ): Promise<{ workerId: string; key: string }>;
  rotate(actor: UserActor, workerId: string): Promise<{ key: string }>;
  setStatus(actor: UserActor, workerId: string, status: "active" | "paused" | "revoked"): Promise<void>;
  /** For the MCP caller resolver: active worker by key, touches lastSeenAt. */
  resolve(key: string): Promise<AgentActor | null>;
}

// ---- OpenPost's own sender (publishMode=openpost) ----------------------------------------

/** Account secrets for API publishing, stored in `accounts.credentials` (never exposed). */
export interface TelegramCredentials {
  botToken: string;
  /** Numeric chat id (-100…) or @channelusername. */
  chatId: string;
  /** Telegram Business connection of the bot (stories go out from that account, Bot API postStory). */
  businessConnectionId?: string;
}

export interface PlatformPostInput {
  /** post | short | video | story | video_note; default post. */
  format?: VariantFormat;
  text: string;
  title: string | null;
  /** Local files, in order. */
  media: Array<{ path: string; mimeType: string; kind: string; name: string }>;
}

export interface PlatformPostResult {
  externalUrl: string | null;
  publishedAt: Date;
  /** Platform message id(s), kept in the journal. */
  platformIds?: string[];
}

/** One platform API (Telegram for now). */
export interface PlatformSender {
  network: string;
  /** Validates credentials against the platform (e.g. getMe + getChat); returns a human label. */
  check(credentials: Record<string, unknown>): Promise<{ ok: true; label: string } | { ok: false; error: string }>;
  send(credentials: Record<string, unknown>, post: PlatformPostInput): Promise<PlatformPostResult>;
  /** Formats this sender can post (others: the agent or a human). Absent = post only. */
  formats?: readonly VariantFormat[];
  /** Can the stored credentials post this format right now (bot rights, business connection)? */
  readiness?(credentials: Record<string, unknown>, format: VariantFormat): Promise<SenderReadiness>;
}

export interface SenderReadiness {
  ok: boolean;
  /** e.g. «@my_bot → Кофейня (канал)» */
  label: string | null;
  checks: Array<{ ok: boolean; level: "error" | "warning" | "info"; text: string }>;
}

/**
 * Sends approved variants of `publishMode=openpost` accounts when due: approved → scheduled
 * (queued, visible in the calendar) → published/failed at max(approval, scheduledAt).
 */
export interface Publisher {
  start(): void;
  stop(): void;
  tick(now?: Date): Promise<number>;
}

// ---- env ---------------------------------------------------------------------------------

export const ENV_DEFAULTS = {
  TASK_LEASE_SECONDS: 15 * 60,
  /** verify task runs this long after the platform-scheduled time. */
  VERIFY_GRACE_MINUTES: 10,
  /** OpenPost's own sender (publishMode=openpost): tick, seconds. */
  PUBLISHER_TICK_SECONDS: 30,
  REVIEW_REMIND_HOURS: 24,
  MEDIA_ROOT: "data/media",
  MEDIA_MAX_IMAGE_MB: 20,
  MEDIA_MAX_VIDEO_MB: 500,
  PLAN_TICK_SECONDS: 60,
  /** "HH:MM" in the account's timezone when `check_feedback` tasks are created. */
  FEEDBACK_CHECK_TIME: "09:00",
} as const;
