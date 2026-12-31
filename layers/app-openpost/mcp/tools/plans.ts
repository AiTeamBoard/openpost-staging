import { variantFormatsOf } from "../../services/formats.js";
import type { IMcpTool } from "@nodeknit/app-mcp";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import { CONTENT_FORMATS } from "../../models/enums.js";
import { findTopic } from "../../services/topics.js";
import { chunkIdsInput } from "../../services/chunks.js";
import { MAX_IDEAS, MAX_PICKS, assertPlanIdeas, planHistory, planIdeaFields } from "../../services/contentIdeas.js";
import { readExec } from "../../services/exec.js";
import { execSchema } from "./workers.js";
import { toIdArray } from "../../services/workerKeys.js";
import { WorkflowError, notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { bool, defineTool, defined, enumList, idSchema, idList, invalid, iso, paging, pagingSchema, service, str, stringArray, type Params, uuid, idItemSchema } from "../util.js";

/**
 * Content plans: a cron (in the project's timezone) + a brief + platforms. On each tick the
 * scheduler creates a `generate` task with a snapshot of the plan (services/scheduler).
 */

const GROUP = "openpost.plans";
const GROUP_DESCRIPTION =
  "Content plans: recurring briefs. A cron in the project's timezone creates a `generate` task with the brief, " +
  "topic, target accounts and the plan's chunks (openpost.chunks). runNow creates one immediately. " +
  "With ideas > 1 a run offers that many ideas, a human ticks which to take, and the agent writes those as " +
  "plain text for the plan's Telegram account; other platforms are reformatted from an approved text.";

export function planDTO(row: ContentPlanModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    isActive: Boolean(row.isActive),
    cron: row.cron,
    brief: row.brief,
    topicId: row.topicId === null || row.topicId === undefined ? null : String(row.topicId),
    postTypeId: row.postTypeId === null || row.postTypeId === undefined ? null : String(row.postTypeId),
    excludedAccountIds: toIdArray(row.excludedAccountIds),
    variantFormats: variantFormatsOf(row.variantFormats),
    prototypeAccountId: row.prototypeAccountId == null ? null : String(row.prototypeAccountId),
    accountIds: toIdArray(row.accountIds),
    chunkIds: toIdArray(row.chunkIds),
    formats: stringArray(row.formats),
    ideas: Number(row.ideas ?? 1),
    picks: Number(row.picks ?? 1),
    askIdeas: Boolean(row.askIdeas),
    skills: stringArray(row.skills),
    exec: readExec(row.exec),
    lastRunAt: iso(row.lastRunAt),
    nextRunAt: iso(row.nextRunAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function loadPlan(actor: Actor, id: string): Promise<ContentPlanModel> {
  const row = await ContentPlanModel.findByPk(id);
  if (!row) throw notFound("Plan");
  await assertProject(actor, String(row.projectId));
  return row;
}

/** Next fire times; a bad cron → VALIDATION (whatever the scheduler threw). */
function previewCron(cron: string, timezone: string): string[] {
  try {
    return service("scheduler").preview(cron, timezone, 3);
  } catch (error) {
    if (error instanceof WorkflowError) throw error;
    throw invalid(`cron '${cron}' is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** accountIds, topicId and postTypeId must belong to the plan's project. */
async function assertReferences(
  projectId: string,
  accountIds: string[] | undefined,
  topicId: string | null | undefined,
  postTypeId?: string | null,
  prototypeAccountId?: string | null,
) {
  if (prototypeAccountId) {
    const found = await AccountModel.findOne({ where: { id: prototypeAccountId, projectId }, attributes: ["id"] });
    if (!found) throw invalid(`prototypeAccountId not in project ${projectId}: ${prototypeAccountId}`);
  }
  if (postTypeId) await findTopic(projectId, postTypeId, "postTypeId");
  if (accountIds?.length) {
    const rows = await AccountModel.findAll({
      where: { id: { [Op.in]: accountIds }, projectId },
      attributes: ["id"],
    });
    const found = new Set(rows.map((row) => String(row.id)));
    const foreign = accountIds.filter((id) => !found.has(id));
    if (foreign.length) throw invalid(`accountIds not in project ${projectId}: ${foreign.join(", ")}`);
  }
  if (topicId) {
    const topic = await RubricModel.findOne({ where: { id: topicId, projectId }, attributes: ["id"] });
    if (!topic) throw invalid(`topicId ${topicId} is not a topic of project ${projectId}`);
  }
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "Plan name, e.g. `Blog: expert article`, `VK: weekly announcements`." },
  cron: {
    type: "string",
    description: "5-field cron (minute hour day-of-month month day-of-week), evaluated in the project's timezone. `0 10 * * 1` = Mondays 10:00.",
    example: "0 10 * * 1",
  },
  brief: { type: "string", description: "The task for each run: what to make, about what, which media are needed." },
  topicId: { ...idItemSchema, type: ["string", "null"], description: "Topic (openpost.topics) of the same project, or null." },
  postTypeId: {
    ...idItemSchema,
    type: ["string", "null"],
    description: "Post type (openpost.postTypes) of the same project: the plan then posts to the type's accounts minus " +
      "excludedAccountIds and follows later edits of the type; accountIds is ignored. null unbinds.",
  },
  excludedAccountIds: {
    type: "array",
    items: idItemSchema,
    description: "With postTypeId: the type's accounts this plan skips.",
  },
  accountIds: {
    type: "array",
    items: idItemSchema,
    description: "Accounts (platforms) of the same project to make posts for (when no postTypeId). Replaces the whole list on update.",
  },
  prototypeAccountId: {
    ...idItemSchema,
    type: ["string", "null"],
    description: "The account made first on each run (the prototype; null = the first one). The others wait until a human approves it and picks them.",
  },
  variantFormats: {
    type: "object",
    description: "Account id → format wanted there (post, short, video, story, video_note). Replaces the whole map on update.",
  },
  chunkIds: {
    type: "array",
    items: idItemSchema,
    description: "Chunks (openpost.chunks) every run attaches, on top of the auto chunks that match by their bindings. Replaces the whole list on update.",
  },
  formats: {
    type: "array",
    items: { type: "string", enum: [...CONTENT_FORMATS] },
    description: "Expected content formats.",
  },
  isActive: { type: "boolean", description: "Inactive plans do not run on schedule (runNow still works)." },
  ideas: {
    type: "integer",
    minimum: 1,
    maximum: MAX_IDEAS,
    description: "How many ideas a run proposes. 1 with picks 1 = the run writes the posts straight away. Needs a Telegram account.",
  },
  picks: { type: "integer", minimum: 1, maximum: MAX_PICKS, description: "How many of the ideas become posts (≤ ideas)." },
  askIdeas: { type: "boolean", description: "Ask the human which ideas to take before writing (default true)." },
  skills: {
    type: "array",
    maxItems: 10,
    items: { type: "string", maxLength: 64 },
    description: "Skills of the runner every run must use (e.g. a feed collector). Replaces the whole list on update.",
  },
  exec: { ...execSchema, description: "What every run should be made with (harness · model · effort); null = the runner decides." },
};

function fieldsOf(p: Params) {
  return defined({
    name: str(p, "name", { max: 255 }) ?? undefined,
    cron: str(p, "cron", { max: 128 }) ?? undefined,
    brief: str(p, "brief") ?? undefined,
    topicId: uuid(p, "topicId", { nullable: true }),
    postTypeId: uuid(p, "postTypeId", { nullable: true }),
    excludedAccountIds: idList(p, "excludedAccountIds"),
    prototypeAccountId: uuid(p, "prototypeAccountId", { nullable: true }),
    variantFormats: p.variantFormats == null ? undefined : variantFormatsOf(p.variantFormats),
    accountIds: idList(p, "accountIds"),
    chunkIds: idList(p, "chunkIds"),
    formats: enumList(p, "formats", CONTENT_FORMATS),
    isActive: bool(p, "isActive"),
    ...planIdeaFields(p),
  });
}

async function timezoneOf(projectId: string): Promise<string> {
  const project = await ProjectModel.findByPk(projectId, { attributes: ["id", "timezone"] });
  if (!project) throw notFound("Project");
  return project.timezone || "UTC";
}

export const plansTools: IMcpTool[] = [
  defineTool({
    name: "openpost.plans.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List content plans of one project, or of every project you can access (with lastRunAt/nextRunAt).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's plans. Omit for all accessible projects." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const where = await projectScope(actor, uuid(p, "projectId"));
      const { rows, count } = await ContentPlanModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: rows.map(planDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.plans.create",
    group: GROUP,
    description: "Create a content plan. Returns the plan and its next 3 run times. A bad cron is rejected.",
    inputSchema: {
      type: "object",
      properties: { projectId: idSchema("Project"), ...fieldsSchema },
      required: ["projectId", "name", "cron", "brief"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = uuid(p, "projectId", { required: true });
      await assertProject(actor, projectId);
      const rawFields = fieldsOf(p);
      const fields = rawFields.postTypeId
        ? { ...rawFields, topicId: rawFields.topicId ?? rawFields.postTypeId, postTypeId: null }
        : rawFields;
      if (!fields.name) throw invalid("name is required");
      if (!fields.cron) throw invalid("cron is required");
      if (!fields.brief) throw invalid("brief is required");
      const nextRuns = previewCron(fields.cron, await timezoneOf(projectId));
      await assertReferences(projectId, fields.accountIds, fields.topicId, fields.postTypeId, fields.prototypeAccountId);
      await chunkIdsInput(projectId, fields.chunkIds);
      await assertPlanIdeas({ ...fields, projectId }, fields);

      const row = await ContentPlanModel.create({ accountIds: [], formats: [], isActive: true, ...fields, projectId } as never);
      await service("scheduler").reschedule(String(row.id));
      await row.reload();
      return { ...planDTO(row), nextRuns };
    },
  }),

  defineTool({
    name: "openpost.plans.update",
    group: GROUP,
    description: "Update a content plan. Only the fields given change; arrays replace the whole list. Returns the next 3 run times.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Plan"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPlan(actor, uuid(p, "id", { required: true }));
      const projectId = String(row.projectId);
      const rawFields = fieldsOf(p);
      const fields = rawFields.postTypeId !== undefined
        ? { ...rawFields, topicId: rawFields.topicId !== undefined ? rawFields.topicId : rawFields.postTypeId, postTypeId: null }
        : rawFields;
      if (!Object.keys(fields).length) throw invalid("Nothing to update: give at least one field");
      const nextRuns = previewCron(fields.cron ?? row.cron, await timezoneOf(projectId));
      await assertReferences(projectId, fields.accountIds, fields.topicId, fields.postTypeId, fields.prototypeAccountId);
      await chunkIdsInput(projectId, fields.chunkIds);
      await assertPlanIdeas({ ...planDTO(row), ...fields, projectId }, fields);

      await row.update(fields);
      await service("scheduler").reschedule(String(row.id));
      await row.reload();
      return { ...planDTO(row), nextRuns };
    },
  }),

  defineTool({
    name: "openpost.plans.delete",
    group: GROUP,
    description: "Delete a content plan. Tasks it already created stay.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Plan") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPlan(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      await row.destroy();
      return { deleted: true, id };
    },
  }),

  defineTool({
    name: "openpost.plans.runNow",
    group: GROUP,
    description:
      "Run a plan now: creates its `generate` task immediately (the schedule is unchanged). Returns the task id. " +
      "`ideas`, `picks`, `askIdeas`, `note`, `exec`, `workerId` change this run only. CONFLICT (details.taskId) while " +
      "an ideas run of the plan is still open.",
    inputSchema: {
      type: "object",
      properties: {
        id: idSchema("Plan"),
        ideas: fieldsSchema.ideas,
        picks: fieldsSchema.picks,
        askIdeas: fieldsSchema.askIdeas,
        note: { type: "string", maxLength: 4000, description: "The human's wish for this run." },
        exec: { ...execSchema, description: "What this run should be made with; over the plan's." },
        workerId: { ...idSchema("Worker"), description: "Only this worker may take the run." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPlan(actor, uuid(p, "id", { required: true }));
      const settings = planIdeaFields(p);
      return service("scheduler").runNow(actor, String(row.id), {
        ideas: settings.ideas,
        picks: settings.picks,
        askIdeas: settings.askIdeas,
        note: str(p, "note", { max: 4000, nullable: true }),
        exec: settings.exec,
        workerId: uuid(p, "workerId", { nullable: true }),
      });
    },
  }),

  defineTool({
    name: "openpost.plans.history",
    group: GROUP,
    description:
      "What a plan has made and what a human decided: posts (taken, rejected with the comment, rewritten — firstText), " +
      "older titles, and the idea rounds (chosen, passed over, the human's words). An ideas run gets the same in " +
      "its context.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Plan") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPlan(actor, uuid(p, "id", { required: true }));
      return planHistory(String(row.projectId), String(row.id));
    },
  }),
];
