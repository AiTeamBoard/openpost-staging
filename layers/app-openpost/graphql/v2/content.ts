import { effortTitle, execLabel, harnessTitle, modelTitle, readExec, type ExecProfile } from "../../services/exec.js";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentTaskLogModel } from "../../models/AgentTaskLog.js";
import { AgentTaskQuestionModel } from "../../models/AgentTaskQuestion.js";
import { madeByTask } from "../../services/contentIdeas.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { RubricModel } from "../../models/Rubric.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";
import {
  CONTENT_FORMATS,
  SOCIAL_NETWORKS,
  TASK_STATUSES,
  TASK_TYPES,
  VARIANT_FORMATS,
  VARIANT_STATUSES,
  type ReviewAction,
  type VariantFormat,
} from "../../models/enums.js";
import { adaptPublication, buildAdaptPlan } from "../../services/adaptPlan.js";
import { CONVERSIONS, REFRAMES, type Conversion, type Reframe } from "../../services/adapt.js";
import { isVariantFormat } from "../../services/formats.js";
import { mediaUrl, toMediaDTO } from "../../services/media/MediaServiceImpl.js";
import { findTopic, postTypeSnapshot } from "../../services/topics.js";
import { notFound, TASK_SOURCES, TASK_SORT_FIELDS, TASK_SORT_DIRECTIONS, type CreateTaskInput, type PublicationDTO, type RevisionDTO, type TaskContext, type TaskDTO, type UserActor, type VariantDTO } from "../../services/workflow/contracts.js";
import { iso, toEventDTO, toRevisionDTO, toTaskDTO, idOf, idOrNull } from "../../services/workflow/dto.js";
import { variantDTOsFor } from "../../services/workflow/WorkflowServiceImpl.js";
import { taskSource } from "../../services/workflow/taskFilters.js";
import { isId } from "../../models/ids.js";
import {
  authed,
  date,
  defined,
  id,
  ids,
  invalid,
  listOf,
  oneOf,
  optId,
  services,
  str,
  type Resolver,
  type V2Context,
} from "./context.js";
import { accountDTO, topicDTO } from "./mappers.js";

const wf = () => services().workflow;

/** null/undefined/"" → null (the platform default); else one of VARIANT_FORMATS (the network check is in the service). */
function formatArg(value: unknown): VariantFormat | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isVariantFormat(value)) throw invalid(`format must be one of: ${VARIANT_FORMATS.join(", ")}`, { field: "format" });
  return value;
}

/** Per-request memo for lookups repeated by field resolvers (a publication shared by its variants). */
function memo<T>(context: V2Context, key: string, load: () => Promise<T>): Promise<T> {
  const ctx = context as V2Context & { __openpostV2Memo?: Map<string, Promise<unknown>> };
  const cache = (ctx.__openpostV2Memo ??= new Map());
  if (!cache.has(key)) cache.set(key, load());
  return cache.get(key) as Promise<T>;
}

const publicationRow = (context: V2Context, publicationId: string) =>
  memo(context, `pub:${publicationId}`, () => PublicationModel.findByPk(publicationId));

function publicationInfo(row: PublicationModel) {
  return {
    id: idOf(row.id),
    projectId: idOf(row.projectId),
    name: row.name,
    topicId: idOrNull(row.rubricId),
    scheduledAt: iso(row.scheduledAt),
  };
}

/** One variant through the service (access-checked via its publication). */
async function variantById(actor: UserActor, variantId: string): Promise<VariantDTO> {
  const row = await PostVariantModel.findByPk(variantId, { attributes: ["id", "publicationId"] });
  if (!row) throw notFound("Variant");
  let publication: PublicationDTO;
  try {
    publication = await wf().getPublication(actor, idOf(row.publicationId));
  } catch {
    throw notFound("Variant");
  }
  const variant = publication.variants.find((v) => v.id === variantId);
  if (!variant) throw notFound("Variant");
  return variant;
}

/** VariantDTOs for rows read directly (calendar), same shape as the service's. */
const variantDTOsOf = (rows: PostVariantModel[]): Promise<VariantDTO[]> => variantDTOsFor(rows);

function revisionInput(args: Record<string, unknown>) {
  const content = str(args.content, "content");
  if (content == null) throw invalid("content is required", { field: "content" });
  return {
    content,
    title: str(args.title, "title", { max: 255, nullable: true }) ?? null,
    mediaIds: ids(args.mediaIds, "mediaIds") ?? [],
    note: str(args.note, "note", { nullable: true }) ?? null,
  };
}

function page(args: { limit?: unknown; offset?: unknown }, def = 50, max = 500) {
  const limit = Math.max(1, Math.min(Number(args.limit ?? def) || def, max));
  const offset = Math.max(0, Number(args.offset ?? 0) || 0);
  return { limit, offset };
}

const REVIEW_NOTIFICATION_KINDS = ["submitted", "publish_failed", "published", "manual_published"] as const satisfies readonly ReviewAction[];
/** From the task work log: task_failed — a task ended as failed; task_error — the agent reported it could not do something. */
const TASK_NOTIFICATION_KINDS = ["task_failed", "task_error", "task_question"] as const;
const NOTIFICATION_KINDS = [...REVIEW_NOTIFICATION_KINDS, ...TASK_NOTIFICATION_KINDS] as const;
/** Publish/verify failures already come as publish_failed (on the post). */
const PUBLISH_TASKS = ["publish", "verify"];

// ---- queries -------------------------------------------------------------------------------

export const contentQueries: Record<string, Resolver> = {
  tasks: authed(async (actor, args) => {
    const f = (args.filter ?? {}) as Record<string, unknown>;
    const from = date(f.from, "from") ?? undefined;
    const before = date(f.before, "before") ?? undefined;
    if (from && before && from >= before) throw invalid("Укажите конец диапазона позже начала", { field: "before" });
    for (const field of ["historyDays", "publishedDays"] as const) {
      const days = f[field] as number | null | undefined;
      if (days != null && (days < 1 || days > 3650)) throw invalid(`${field} must be between 1 and 3650`, { field });
    }
    return wf().listTasks(actor, {
      projectId: optId(f.projectId, "projectId") ?? undefined,
      status: listOf(f.status, TASK_STATUSES, "status"),
      type: listOf(f.type, TASK_TYPES, "type"),
      workerId: optId(f.workerId, "workerId") ?? undefined,
      effectiveWorkerId: optId(f.effectiveWorkerId, "effectiveWorkerId") ?? undefined,
      source: oneOf(f.source, TASK_SOURCES, "source"),
      socialNetwork: oneOf(f.socialNetwork, SOCIAL_NETWORKS, "socialNetwork"),
      needsAttention: f.needsAttention === true,
      hideCompletedSystemTasks: f.hideCompletedSystemTasks === true,
      historyDays: (f.historyDays as number | null) ?? undefined,
      publishedDays: (f.publishedDays as number | null) ?? undefined,
      from,
      before,
      sortBy: oneOf(f.sortBy, TASK_SORT_FIELDS, "sortBy"),
      sortDirection: oneOf(f.sortDirection, TASK_SORT_DIRECTIONS, "sortDirection"),
      limit: (f.limit as number | undefined) ?? undefined,
      offset: (f.offset as number | undefined) ?? undefined,
    });
  }),

  task: authed((actor, args) => wf().getTask(actor, id(args.id))),
  taskQuestions: authed((actor, args) =>
    wf().listQuestions(actor, {
      projectId: optId(args.projectId, "projectId") ?? undefined,
      status: listOf(args.status, ["open", "answered", "cancelled"] as const, "status") ?? ["open"],
    }),
  ),

  reviewQueue: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const f = (args.filter ?? {}) as Record<string, unknown>;
    const { limit, offset } = page(f, 100);
    const { items, total } = await wf().listVariants(actor, {
      projectId,
      status: ["pending_review"],
      accountId: optId(f.accountId, "accountId") ?? undefined,
      limit,
      offset,
    });
    const topicId = optId(f.topicId, "topicId");
    // Longest waiting first (as `waitingSince` shows it: the last time it went to review), never-sent last;
    // a publication goes where its longest-waiting variant is.
    const sentAt = new Map<string, number>();
    const events = await ReviewEventModel.findAll({
      where: { variantId: { [Op.in]: items.map((v) => v.id) }, toStatus: "pending_review" },
      attributes: ["variantId", "createdAt"],
    });
    for (const e of events) {
      const key = String(e.variantId);
      const at = new Date(e.createdAt).getTime();
      if (!(sentAt.get(key)! >= at)) sentAt.set(key, at);
    }
    const waited = (v: VariantDTO) => sentAt.get(String(v.id)) ?? Number.MAX_SAFE_INTEGER;
    const sorted = [...items].reverse().sort((a, b) => waited(a) - waited(b));
    const order: string[] = [];
    const byPub = new Map<string, VariantDTO[]>();
    for (const v of sorted) {
      if (!byPub.has(v.publicationId)) {
        byPub.set(v.publicationId, []);
        order.push(v.publicationId);
      }
      byPub.get(v.publicationId)!.push(v);
    }
    const groups = [];
    for (const publicationId of order) {
      const publication = await wf().getPublication(actor, publicationId);
      if (topicId != null && publication.topicId !== topicId) continue;
      groups.push({ publication, variants: byPub.get(publicationId)! });
    }
    return { groups, total };
  }),

  publication: authed((actor, args) => wf().getPublication(actor, id(args.id))),

  adaptPlan: authed(async (actor, args) => {
    const publicationId = id(args.publicationId, "publicationId");
    await wf().getPublication(actor, publicationId);
    return buildAdaptPlan({ publicationId, accountId: id(args.accountId, "accountId"), format: formatArg(args.format) ?? null, sourceVariantId: optId(args.variantId, "variantId") });
  }),

  publications: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const { limit, offset } = page(args, 50, 200);
    const { rows, count } = await PublicationModel.findAndCountAll({
      where: { projectId },
      attributes: ["id"],
      order: [["id", "DESC"]],
      limit,
      offset,
    });
    const items = [];
    for (const row of rows) items.push(await wf().getPublication(actor, idOf(row.id)));
    return { items, total: count };
  }),

  variant: authed((actor, args) => variantById(actor, id(args.id))),

  variants: authed(async (actor, args) => {
    const f = (args.filter ?? {}) as Record<string, unknown>;
    const needsHuman = f.needsHuman;
    return wf().listVariants(actor, {
      projectId: optId(f.projectId, "projectId") ?? undefined,
      status: listOf(f.status, VARIANT_STATUSES, "status"),
      accountId: optId(f.accountId, "accountId") ?? undefined,
      needsHuman: typeof needsHuman === "boolean" ? needsHuman : undefined,
      limit: (f.limit as number | undefined) ?? undefined,
      offset: (f.offset as number | undefined) ?? undefined,
    });
  }),

  videoBuild: authed((actor, args) => wf().videoBuild(actor, id(args.variantId, "variantId"))),

  calendar: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const from = date(args.from, "from");
    const to = date(args.to, "to");
    if (!from || !to) throw invalid("from and to are required", { field: "from" });
    if (to.getTime() <= from.getTime()) throw invalid("to must be after from", { field: "to" });
    if (to.getTime() - from.getTime() > 400 * 24 * 3600 * 1000) throw invalid("Range is limited to 400 days", { field: "to" });
    const range = { [Op.gte]: from, [Op.lt]: to };
    const where: Record<string | symbol, unknown> = {
      [Op.or]: [
        { scheduledAt: range },
        { publishedAt: range },
        { scheduledAt: null, "$publication.scheduled_at$": range },
        // Queued on the platform / in OpenPost's sender: shown at the time it goes out.
        { status: "scheduled", platformScheduledAt: range },
      ],
    };
    const status = listOf(args.status, VARIANT_STATUSES, "status");
    if (status?.length) where.status = { [Op.in]: status };
    const accountId = optId(args.accountId, "accountId");
    if (accountId != null) where.accountId = accountId;
    const rows = await PostVariantModel.findAll({
      where,
      include: [{ model: PublicationModel, as: "publication", attributes: [], where: { projectId }, required: true }],
      order: [["id", "ASC"]],
      limit: 2000,
    });
    return variantDTOsOf(rows);
  }),

  notifications: authed(async (actor, args) => {
    const limit = Math.max(1, Math.min(Number(args.limit ?? 30) || 30, 200));
    const since = date(args.since, "since");
    const kinds = listOf(args.kinds, NOTIFICATION_KINDS, "kinds") ?? [...NOTIFICATION_KINDS];
    let scope = await services().access.projectIdsFor(actor);
    const projectId = optId(args.projectId, "projectId");
    if (projectId != null) {
      if (scope && !scope.includes(projectId)) return [];
      scope = [projectId];
    }
    if (scope && !scope.length) return [];
    const reviewKinds = kinds.filter((k) => (REVIEW_NOTIFICATION_KINDS as readonly string[]).includes(k));
    const taskKinds = kinds.filter((k) => (TASK_NOTIFICATION_KINDS as readonly string[]).includes(k));
    const taskItems = taskKinds.length ? await taskNotifications(taskKinds, scope, since, limit) : [];
    const where: Record<string, unknown> = { action: { [Op.in]: reviewKinds.length ? reviewKinds : ["-"] } };
    if (since) where.createdAt = { [Op.gt]: since };
    const rows = await ReviewEventModel.findAll({
      where,
      include: [
        {
          model: PostVariantModel,
          as: "variant",
          attributes: ["id", "accountId", "publicationId"],
          required: true,
          include: [
            {
              model: PublicationModel,
              as: "publication",
              attributes: ["id", "name", "projectId"],
              required: true,
              ...(scope ? { where: { projectId: { [Op.in]: scope } } } : {}),
            },
            { model: AccountModel, as: "account", attributes: ["id", "name", "socialNetwork"], required: false },
          ],
        },
      ],
      order: [["id", "DESC"]],
      limit,
    });
    const reviewItems = rows.map((e) => {
      const variant = e.variant!;
      const publication = variant.publication!;
      return {
        id: idOf(e.id),
        key: `review:${idOf(e.id)}`,
        taskId: null,
        taskTitle: null,
        kind: e.action,
        createdAt: iso(e.createdAt)!,
        projectId: idOf(publication.projectId),
        publicationId: idOf(publication.id),
        publicationName: publication.name,
        variantId: idOf(variant.id),
        accountId: idOrNull(variant.accountId),
        accountName: variant.account?.name ?? null,
        socialNetwork: variant.account?.socialNetwork ?? null,
        comment: e.comment ?? null,
        actorType: e.actorType,
      };
    });
    return [...reviewItems, ...taskItems].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)).slice(0, limit);
  }),
};

/** Bell items from the task work log: failed tasks and the agent's error reports. */
async function taskNotifications(kinds: string[], scope: string[] | null, since: Date | null | undefined, limit: number) {
  const or: Record<string, unknown>[] = [];
  if (kinds.includes("task_failed")) or.push({ kind: "status", stage: "failed", level: "error" });
  if (kinds.includes("task_error")) or.push({ kind: { [Op.in]: ["progress", "plan"] }, level: "error" });
  if (kinds.includes("task_question")) or.push({ kind: "question" });
  const where: Record<string | symbol, unknown> = { [Op.or]: or };
  if (scope) where.projectId = { [Op.in]: scope };
  if (since) where.createdAt = { [Op.gt]: since };
  const logs = await AgentTaskLogModel.findAll({ where, order: [["id", "DESC"]], limit: limit * 2 });
  const tasks = logs.length ? await AgentTaskModel.findAll({ where: { id: { [Op.in]: [...new Set(logs.map((l) => idOf(l.taskId)))] } } }) : [];
  const taskOf = new Map(tasks.map((t) => [idOf(t.id), t]));
  const variantIds = [...new Set(tasks.map((t) => idOrNull(t.variantId)).filter((x): x is string => x != null))];
  const variants = variantIds.length
    ? await PostVariantModel.findAll({
        where: { id: { [Op.in]: variantIds } },
        attributes: ["id", "accountId", "publicationId"],
        include: [
          { model: PublicationModel, as: "publication", attributes: ["id", "name"], required: false },
          { model: AccountModel, as: "account", attributes: ["id", "name", "socialNetwork"], required: false },
        ],
      })
    : [];
  const variantOf = new Map(variants.map((v) => [idOf(v.id), v]));
  const pubIds = [...new Set(tasks.map((t) => idOrNull(t.publicationId)).filter((x): x is string => x != null))];
  const pubs = pubIds.length ? await PublicationModel.findAll({ where: { id: { [Op.in]: pubIds } }, attributes: ["id", "name"] }) : [];
  const pubOf = new Map(pubs.map((p) => [idOf(p.id), p]));
  const items = [];
  for (const log of logs) {
    const task = taskOf.get(idOf(log.taskId));
    if (!task) continue;
    const failed = log.kind === "status";
    const question = log.kind === "question";
    if (failed && PUBLISH_TASKS.includes(task.type)) continue;
    const variant = task.variantId != null ? variantOf.get(idOf(task.variantId)) : undefined;
    const publication = variant?.publication ?? (task.publicationId != null ? pubOf.get(idOf(task.publicationId)) : undefined);
    items.push({
      id: idOf(log.id),
      key: `task:${idOf(log.id)}`,
      taskId: idOf(task.id),
      taskTitle: task.title,
      kind: question ? "task_question" : failed ? "task_failed" : "task_error",
      createdAt: iso(log.createdAt)!,
      projectId: idOf(task.projectId),
      publicationId: publication ? idOf(publication.id) : null,
      publicationName: publication?.name ?? null,
      variantId: variant ? idOf(variant.id) : null,
      accountId: variant ? idOrNull(variant.accountId) : null,
      accountName: variant?.account?.name ?? null,
      socialNetwork: variant?.account?.socialNetwork ?? null,
      comment: question ? log.message.replace(/^Вопрос: /, "") : log.message,
      actorType: log.actorType,
    });
  }
  return items;
}

// ---- mutations -----------------------------------------------------------------------------

export const contentMutations: Record<string, Resolver> = {
  createTask: authed(async (actor, args) => {
    const input = (args.input ?? {}) as Record<string, unknown>;
    const instructions = str(input.instructions, "instructions", { nullable: true }) ?? null;
    let title = str(input.title, "title", { max: 255, nullable: true })?.trim() || "";
    if (!title && instructions?.trim()) {
      const line = instructions.trim().split("\n")[0];
      title = line.length > 80 ? `${line.slice(0, 79)}…` : line;
    }
    if (!title) throw invalid("title or instructions is required", { field: "title" });
    const publishAt = date(input.publishAt, "publishAt");
    const references = input.references;
    if (references != null && (!Array.isArray(references) || references.some((r) => typeof r !== "string"))) {
      throw invalid("references must be a list of strings", { field: "references" });
    }
    const referenceMediaIds = ids(input.referenceMediaIds, "referenceMediaIds");
    const payload: Record<string, unknown> = defined({
      publishAt: publishAt ? publishAt.toISOString() : undefined,
      references: (references as string[] | null | undefined)?.length ? references : undefined,
      referenceMediaIds: referenceMediaIds?.length ? referenceMediaIds : undefined,
    });
    const projectId = id(input.projectId, "projectId");
    const postTypeId = optId(input.postTypeId, "postTypeId");
    const inputTopicId = optId(input.topicId, "topicId");
    const effectiveTopicId = inputTopicId ?? postTypeId ?? null;
    if (postTypeId != null) {
      await services().access.assertProject(actor, projectId);
      payload.postType = postTypeSnapshot(await findTopic(projectId, postTypeId, "postTypeId"));
    }
    const task: CreateTaskInput = {
      projectId,
      type: oneOf(input.type, TASK_TYPES, "type") ?? "generate",
      title,
      instructions,
      accountIds: ids(input.accountIds, "accountIds") ?? [],
      topicId: effectiveTopicId,
      chunkIds: ids(input.chunkIds, "chunkIds") ?? null,
      chunkNotes: (input.chunkNotes as Record<string, string> | null | undefined) ?? null,
      prototypeAccountId: optId(input.prototypeAccountId, "prototypeAccountId") ?? null,
      variantFormats: input.variantFormats ?? null,
      formats: listOf(input.formats, CONTENT_FORMATS, "formats"),
      runAt: date(input.runAt, "runAt") ?? undefined,
      assignedWorkerId: optId(input.assignedWorkerId, "assignedWorkerId") ?? null,
      publicationId: optId(input.publicationId, "publicationId") ?? null,
      variantId: optId(input.variantId, "variantId") ?? null,
      requestedExec: input.exec,
      payload,
    };
    return wf().createTask(actor, task);
  }),

  continuePrototype: authed((actor, args) =>
    wf().continuePrototype(actor, id(args.publicationId, "publicationId"), ids(args.accountIds, "accountIds") ?? []),
  ),

  cancelTask: authed((actor, args) => wf().cancelTask(actor, id(args.id))),
  dismissTask: authed((actor, args) => wf().dismissTask(actor, id(args.id))),
  answerTaskQuestion: authed((actor, args) => {
    if (actor.type !== "user") throw notFound("Question");
    const selected = Array.isArray(args.selected) ? (args.selected as unknown[]).map(String) : [];
    return wf().answerQuestion(actor, id(args.id), { selected, text: typeof args.text === "string" ? args.text : null });
  }),
  reassignTask: authed((actor, args) => wf().reassignTask(actor, id(args.id), optId(args.workerId, "workerId") ?? null)),
  completeTask: authed((actor, args) => {
    const result = args.result;
    if (result != null && (typeof result !== "object" || Array.isArray(result))) throw invalid("result must be an object", { field: "result" });
    return wf().completeTask(actor, id(args.id), (result as Record<string, unknown> | null) ?? undefined);
  }),

  approveVariant: authed((actor, args) =>
    wf().approve(actor, id(args.variantId, "variantId"), id(args.expectedRevisionId, "expectedRevisionId"), str(args.comment, "comment", { nullable: true }) ?? undefined),
  ),
  requestChanges: authed((actor, args) =>
    // Empty comment: allowed when the variant has open video notes (the service checks).
    wf().requestChanges(actor, id(args.variantId, "variantId"), str(args.comment, "comment", { nullable: true })?.trim() ?? "", {
      chunks: args.chunks ?? undefined,
      allPlatforms: args.allPlatforms === true,
    }),
  ),
  // «Отправить правки» from the task list: several variants at once, each its own revise task.
  sendEdits: authed(async (actor, args) => {
    const ids = Array.isArray(args.variantIds) ? (args.variantIds as unknown[]).map((v) => id(v, "variantId")) : [];
    if (!ids.length) throw invalid("variantIds is required", { field: "variantIds" });
    const out = [];
    for (const variantId of [...new Set(ids)]) {
      // A variant a previous send already moved (shared edits with allPlatforms) is skipped, not an error.
      const current = await PostVariantModel.findByPk(variantId, { attributes: ["id", "status"] });
      if (current && current.status !== "pending_review") continue;
      out.push(await wf().requestChanges(actor, variantId, str(args.comment, "comment", { nullable: true })?.trim() ?? "", { allPlatforms: args.allPlatforms === true }));
    }
    return out;
  }),
  rejectVariant: authed((actor, args) =>
    wf().reject(actor, id(args.variantId, "variantId"), {
      comment: str(args.comment, "comment", { nullable: true }) ?? undefined,
      redo: args.redo === true,
    }),
  ),
  revokeApproval: authed((actor, args) =>
    wf().revokeApproval(actor, id(args.variantId, "variantId"), str(args.comment, "comment", { nullable: true }) ?? undefined),
  ),
  submitVariant: authed((actor, args) =>
    wf().submitForReview(actor, id(args.variantId, "variantId"), { comment: str(args.comment, "comment", { nullable: true }) ?? undefined }),
  ),

  saveVariantRevision: authed(async (actor, args) => {
    const variantId = id(args.variantId, "variantId");
    const expectedRevisionId = optId(args.expectedRevisionId, "expectedRevisionId") ?? undefined;
    if (args.approve === true && !expectedRevisionId) {
      throw invalid("Для сохранения с утверждением нужна проверенная версия. Обновите редактор или сохраните и утвердите отдельно.", { field: "expectedRevisionId" });
    }
    const expectedTargetVersion = str(args.expectedTargetVersion, "expectedTargetVersion", { nullable: true, max: 128 });
    const revision = await wf().addRevision(actor, variantId, revisionInput(args), { expectedRevisionId, expectedTargetVersion, approve: args.approve === true });
    let variant: VariantDTO;
    if (args.approve === true) {
      // «Сохранить и утвердить»: a draft / changes_requested variant goes through pending_review first.
      const row = await PostVariantModel.findByPk(variantId, { attributes: ["id", "status"] });
      if (row && row.status !== "pending_review") await wf().submitForReview(actor, variantId);
      variant = await wf().approve(actor, variantId, revision.id);
    } else {
      variant = await variantById(actor, variantId);
    }
    return { revision, variant };
  }),

  queueVideoBuild: authed((actor, args) => {
    const input = args.input as Record<string, unknown>;
    const format = formatArg(input.format);
    if (!format) throw invalid("Выберите формат сборки.", { field: "format" });
    return wf().queueVideoBuild(actor, id(args.variantId, "variantId"), {
      ...revisionInput(input), format,
      requestId: id(input.requestId, "requestId"),
      expectedRevisionId: id(input.expectedRevisionId, "expectedRevisionId"),
      separate: input.separate === true,
      frame: str(input.frame, "frame") ?? "",
      durationSec: input.durationSec as number | null | undefined,
    });
  }),

  addVariantComment: authed((actor, args) => {
    const comment = str(args.comment, "comment")?.trim();
    if (!comment) throw invalid("comment is required", { field: "comment" });
    return wf().addComment(actor, id(args.variantId, "variantId"), comment);
  }),

  updatePublication: authed((actor, args) => {
    const input = (args.input ?? {}) as Record<string, unknown>;
    const patch: { name?: string; topicId?: string | null } = {};
    if (input.name !== undefined) {
      const name = str(input.name, "name", { max: 255 })?.trim();
      if (!name) throw invalid("name is required", { field: "name" });
      patch.name = name;
    }
    if (Object.prototype.hasOwnProperty.call(input, "topicId") && input.topicId !== undefined) {
      patch.topicId = input.topicId === null || input.topicId === "" ? null : id(input.topicId, "topicId");
    }
    return wf().updatePublication(actor, id(args.id, "id"), patch);
  }),

  createPublication: authed((actor, args) => {
    const input = (args.input ?? {}) as Record<string, unknown>;
    const name = str(input.name, "name", { max: 255 })?.trim();
    if (!name) throw invalid("name is required", { field: "name" });
    if (!Array.isArray(input.variants) || !input.variants.length) throw invalid("variants are required", { field: "variants" });
    return wf().createPublication(actor, {
      projectId: id(input.projectId, "projectId"),
      name,
      topicId: optId(input.topicId, "topicId") ?? optId(input.postTypeId, "postTypeId") ?? null,
      postTypeId: optId(input.postTypeId, "postTypeId") ?? null,
      scheduledAt: date(input.scheduledAt, "scheduledAt") ?? null,
      submit: input.submit === true,
      variants: (input.variants as Array<Record<string, unknown>>).map((v) => ({
        accountId: id(v.accountId, "accountId"),
        scheduledAt: date(v.scheduledAt, "scheduledAt") ?? null,
        format: formatArg(v.format),
        revision: revisionInput(v),
      })),
    });
  }),

  fillPublicationFormats: authed((actor, args) => wf().fillPublicationFormats(actor, id(args.publicationId, "publicationId"))),

  addVariant: authed((actor, args) =>
    wf().addVariant(actor, id(args.publicationId, "publicationId"), id(args.accountId, "accountId"), revisionInput(args), {
      submit: args.submit === true,
      format: formatArg(args.format),
    }),
  ),

  adaptVariant: authed(async (actor, args) => {
    const keys = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const frame = typeof args.frame === "string" && args.frame ? args.frame : null;
    if (frame && !(frame in REFRAMES)) throw invalid("frame must be one of: " + Object.keys(REFRAMES).join(", "), { field: "frame" });
    const convert = typeof args.convert === "string" && args.convert ? args.convert : null;
    if (convert && !(convert in CONVERSIONS)) throw invalid("convert must be one of: " + Object.keys(CONVERSIONS).join(", "), { field: "convert" });
    try {
      const done = await adaptPublication(wf(), actor, {
        publicationId: id(args.publicationId, "publicationId"),
        accountId: id(args.accountId, "accountId"),
        format: formatArg(args.format) ?? null,
        sourceVariantId: optId(args.variantId, "variantId"),
        expectedPlanVersion: str(args.expectedPlanVersion, "expectedPlanVersion", { nullable: true, max: 128 }),
        translate: typeof args.translate === "boolean" ? args.translate : null,
        frame: frame as Reframe | null,
        convert: convert as Conversion | null,
        note: typeof args.note === "string" && args.note.trim() ? args.note.trim() : null,
        include: keys(args.include),
        exclude: keys(args.exclude),
      });
      return { variant: done.variant, taskId: done.task.id, carried: done.carried };
    } catch (error) {
      if (error instanceof Error && error.message === "NOTHING_TO_ADAPT") throw invalid("Nothing to adapt: choose a language, a frame, a media change, a note or leave some edits / chunks on");
      throw error;
    }
  }),

  setVariantFormat: authed((actor, args) => {
    const format = formatArg(args.format);
    if (!format) throw invalid("format is required", { field: "format" });
    return wf().setVariantFormat(actor, id(args.variantId, "variantId"), format);
  }),

  setVariantSchedule: authed((actor, args) =>
    wf().setVariantSchedule(actor, id(args.variantId, "variantId"), date(args.scheduledAt, "scheduledAt") ?? null),
  ),

  retryPublish: authed((actor, args) =>
    wf().retryPublish(actor, id(args.variantId, "variantId"), { workerId: optId(args.workerId, "workerId") ?? null }),
  ),

  markPublishedManually: authed((actor, args) => {
    const externalUrl = str(args.externalUrl, "externalUrl")?.trim();
    if (!externalUrl) throw invalid("externalUrl is required", { field: "externalUrl" });
    return wf().markPublishedManually(actor, id(args.variantId, "variantId"), {
      externalUrl,
      screenshotMediaId: optId(args.screenshotMediaId, "screenshotMediaId") ?? null,
      publishedAt: date(args.publishedAt, "publishedAt") ?? undefined,
    });
  }),

  cancelVariant: authed((actor, args) =>
    wf().cancelVariant(actor, id(args.variantId, "variantId"), str(args.comment, "comment", { nullable: true }) ?? undefined),
  ),
};

// ---- type field resolvers ------------------------------------------------------------------

async function accountOf(accountId: string | null) {
  if (accountId == null) return null;
  const row = await AccountModel.findByPk(accountId, { attributes: { exclude: ["credentials"] } });
  return row ? accountDTO(row) : null;
}

async function mediaOf(mediaIds: string[], projectId?: string) {
  if (!mediaIds.length) return [];
  const rows = await MediaFileModel.findAll({
    where: { id: { [Op.in]: mediaIds }, ...(projectId != null ? { projectId } : {}) },
  });
  const byId = new Map(rows.map((r) => [idOf(r.id), r]));
  return mediaIds.map((m) => byId.get(m)).filter((r): r is MediaFileModel => !!r).map(toMediaDTO);
}

export const contentTypes: Record<string, Record<string, Resolver>> = {
  Task: {
    source: taskSource,
    thumbnailUrl: authed(async (_actor, _args, task: TaskDTO, context) => {
      const variant = task.variantId != null
        ? await memo(context, `thumb:variant:${task.variantId}`, () =>
            PostVariantModel.findByPk(task.variantId!, { attributes: ["mediaIds"] }))
        : task.publicationId != null
          ? await memo(context, `thumb:pub:${task.publicationId}`, () =>
              PostVariantModel.findOne({ where: { publicationId: task.publicationId }, attributes: ["mediaIds"], order: [["id", "ASC"]] }))
          : null;
      const refs = task.payload?.referenceMediaIds;
      const ids = [...new Set([...(variant?.mediaIds ?? []), ...(Array.isArray(refs) ? refs : [])].filter(isId))];
      const media = await memo(context, `thumb:media:${task.projectId}:${ids.join(",")}`, () => mediaOf(ids, task.projectId));
      for (const item of media) {
        if (item.status !== "ready") continue;
        if (item.kind === "image") return item.previewUrl ?? item.url;
        if (item.kind === "video" && item.previewUrl) return item.previewUrl;
      }
      return null;
    }),
    openQuestionCount: authed((_actor, _args, t: TaskDTO) => AgentTaskQuestionModel.count({ where: { taskId: t.id, status: "open" } })),
    madePublications: authed(async (actor, _args, t: TaskDTO) => {
      if (t.type !== "generate") return [];
      return Promise.all((await madeByTask(t.id)).map((made) => wf().getPublication(actor, made.publicationId)));
    }),
    variant: authed(async (actor, _args, t: TaskDTO, context) => {
      try {
        let publicationId = t.publicationId;
        if (t.variantId != null) {
          if (publicationId == null) {
            const row = await memo(context, `varpub:${t.variantId}`, () => PostVariantModel.findByPk(t.variantId!, { attributes: ["id", "publicationId"] }));
            publicationId = row ? idOf(row.publicationId) : null;
          }
        }
        if (publicationId == null) return null;
        const pub = await memo(context, `pubdto:${publicationId}`, () => wf().getPublication(actor, publicationId!));
        return (t.variantId != null ? pub.variants.find((v) => v.id === t.variantId) : undefined) ?? pub.variants[0] ?? null;
      } catch {
        return null;
      }
    }),
    workerName: authed(async (_actor, _args, t: TaskDTO, context) => {
      const workerId = t.workerId ?? t.assignedWorkerId;
      if (workerId == null) return null;
      const row = await memo(context, `worker:${workerId}`, () => AgentWorkerModel.findByPk(workerId, { attributes: ["id", "name"] }));
      return row?.name ?? null;
    }),
  },

  TaskQuestion: {
    task: authed(async (_actor, _args, q: { taskId: string }) => {
      const row = await AgentTaskModel.findByPk(q.taskId);
      return row ? toTaskDTO(row) : null;
    }),
  },

  TaskContext: {
    accounts: authed(async (_actor, _args, c: TaskContext) => {
      const accountIds = c.accounts.map((a) => a.id);
      if (!accountIds.length) return [];
      const rows = await AccountModel.findAll({
        where: { id: { [Op.in]: accountIds }, projectId: c.project.id },
        attributes: { exclude: ["credentials"] },
        order: [["id", "ASC"]],
      });
      return rows.map(accountDTO);
    }),
    publication: authed(async (actor, _args, c: TaskContext) => {
      const publicationId = c.task.publicationId ?? c.variant?.publicationId ?? idOrNull(c.task.result?.publicationId);
      return publicationId == null ? null : wf().getPublication(actor, publicationId);
    }),
    log: authed((actor, args, c: TaskContext) => wf().listTaskLog(actor, c.task.id, { limit: typeof args.limit === "number" ? args.limit : 500 })),
    events: authed(async (_actor, _args, c: TaskContext) => {
      const rows = await ReviewEventModel.findAll({ where: { taskId: c.task.id }, order: [["id", "ASC"]] });
      return rows.map(toEventDTO);
    }),
  },

  Publication: {
    topic: authed(async (_actor, _args, p: PublicationDTO) => {
      if (p.topicId == null) return null;
      const row = await RubricModel.findOne({ where: { id: p.topicId, projectId: p.projectId } });
      return row ? topicDTO(row) : null;
    }),
  },

  Variant: {
    publication: authed(async (_actor, _args, v: VariantDTO, context) => {
      const row = await publicationRow(context, v.publicationId);
      if (!row) throw notFound("Publication");
      return publicationInfo(row);
    }),
    effectiveScheduledAt: authed(async (_actor, _args, v: VariantDTO, context) => {
      if (v.scheduledAt) return v.scheduledAt;
      const row = await publicationRow(context, v.publicationId);
      return row ? iso(row.scheduledAt) : null;
    }),
    account: authed((_actor, _args, v: VariantDTO, context) =>
      v.accountId == null ? null : memo(context, `account:${v.accountId}`, () => accountOf(v.accountId)),
    ),
    media: authed(async (_actor, _args, v: VariantDTO, context) => {
      const row = await publicationRow(context, v.publicationId);
      return mediaOf(v.mediaIds, row ? idOf(row.projectId) : undefined);
    }),
    currentRevision: authed(async (_actor, _args, v: VariantDTO) => {
      if (v.currentRevisionId == null) return null;
      const row = await VariantRevisionModel.findByPk(v.currentRevisionId);
      return row ? toRevisionDTO(row) : null;
    }),
    screenshotUrl: (v: VariantDTO) => (v.screenshotMediaId == null ? null : mediaUrl(v.screenshotMediaId)),
    waitingSince: authed(async (_actor, _args, v: VariantDTO) => {
      if (v.status !== "pending_review") return null;
      const row = await ReviewEventModel.findOne({
        where: { variantId: v.id, toStatus: "pending_review" },
        order: [["id", "DESC"]],
      });
      return row ? iso(row.createdAt) : null;
    }),
    revisions: authed((actor, _args, v: VariantDTO) => wf().listRevisions(actor, v.id)),
    events: authed((actor, _args, v: VariantDTO) => wf().listEvents(actor, v.id)),
  },

  Revision: {
    media: authed((_actor, _args, r: RevisionDTO) => mediaOf(r.mediaIds)),
    authorWorkerName: authed(async (_actor, _args, r: RevisionDTO, context) => {
      if (r.authorWorkerId == null) return null;
      const row = await memo(context, `worker:${r.authorWorkerId}`, () => AgentWorkerModel.findByPk(r.authorWorkerId!, { attributes: ["id", "name"] }));
      return row?.name ?? null;
    }),
  },

  TaskLogEntry: {
    exec: (e: { data: Record<string, unknown> | null }) => readExec(e.data?.exec),
  },

  ExecProfile: {
    harnessTitle: (e: ExecProfile) => harnessTitle(e.harness),
    modelTitle: (e: ExecProfile) => modelTitle(e.harness, e.model),
    effortTitle: (e: ExecProfile) => effortTitle(e.effort),
    label: (e: ExecProfile) => execLabel(e),
  },

  WorkerCapability: {
    harnessTitle: (c: { harness: string }) => harnessTitle(c.harness) ?? c.harness,
  },
};
