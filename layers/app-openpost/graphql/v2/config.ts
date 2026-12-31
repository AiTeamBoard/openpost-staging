import { variantFormatsOf } from "../../services/formats.js";
import { AGENT_MCP_PATH } from "../../chatgpt/agentRouter.js";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { RubricModel } from "../../models/Rubric.js";
import { isAccountFrequency, isScheduleTime, statsScheduleOf } from "../../services/statsSchedule.js";
import {
  ACCOUNT_CATEGORIES,
  ACCOUNT_PUBLISH_MODES,
  CONTENT_FORMATS,
  MEDIA_KINDS,
  SOCIAL_NETWORKS,
  WORKER_STATUSES,
  type AccountCategory,
  type SocialNetwork,
} from "../../models/enums.js";
import {
  assertAccountsInProject,
  createPostType,
  findPostType,
  planAccountIds,
  postTypeDTO,
  updatePostType,
  type PostTypeDTO,
} from "../../services/postTypes.js";
import { PostTypeModel } from "../../models/PostType.js";
import { AudienceModel } from "../../models/Audience.js";
import { chunkIdsInput } from "../../services/chunks.js";
import { assertPlanIdeas, planIdeaFields } from "../../services/contentIdeas.js";
import {
  accountAudienceInput,
  audienceDTO,
  createAudience,
  deleteAudience,
  updateAudience,
  type AudienceDTO,
} from "../../services/audiences.js";
import { updateAccountSettings } from "../../services/workflow/accountChanges.js";
import { FEEDBACK_SCHEDULE_FIELDS, accountSettingsInput } from "../../services/accountSettings.js";
import { MEDIA_MIME_TYPES, maxBytesFor } from "../../services/media/MediaServiceImpl.js";
import { formatsOf, safeFieldsOf } from "../../services/formats.js";
import { variantReadiness } from "../../services/readiness.js";
import {
  assertNothingInFlight,
  assertPublishMode,
  checkAccountSender,
  clearAccountSender,
  senderConfigured,
  setTelegramBot,
  setTelegramStoriesConnection,
  storiesConfigured,
} from "../../services/senderSettings.js";
import { cronFromSchedule, scheduleFromCron, type PlanSchedule } from "../../services/scheduler/PlanSchedulerImpl.js";
import { WORKER_SCOPES, WorkflowError, forbidden, notFound, type UserActor } from "../../services/workflow/contracts.js";
import { iso, toTaskDTO } from "../../services/workflow/dto.js";
import {
  authed,
  defined,
  id,
  ids,
  invalid,
  listOf,
  oneOf,
  optId,
  services,
  str,
  validTimezone,
  type Resolver,
} from "./context.js";
import { accountDTO, planDTO, projectDTO, topicDTO, workerDTO, type PlanDTO, type ProjectDTO } from "./mappers.js";
import { EFFORTS, EFFORT_TITLES, HARNESSES } from "../../services/exec.js";

// ---- shared loaders ------------------------------------------------------------------------

async function assertProject(actor: UserActor, projectId: string): Promise<void> {
  await services().access.assertProject(actor, projectId);
}

export async function loadProject(actor: UserActor, projectId: string): Promise<ProjectModel> {
  await assertProject(actor, projectId);
  const row = await ProjectModel.findByPk(projectId);
  if (!row) throw notFound("Project");
  return row;
}

/** Loads a project-scoped row and checks the actor may see its project (else NOT_FOUND). */
async function loadScoped<T extends { projectId: string }>(
  actor: UserActor,
  what: string,
  find: () => Promise<T | null>,
): Promise<T> {
  const row = await find();
  if (!row) throw notFound(what);
  try {
    await assertProject(actor, String(row.projectId));
  } catch (e) {
    if (e instanceof WorkflowError) throw notFound(what);
    throw e;
  }
  return row;
}

const loadAccount = (actor: UserActor, accountId: string) => loadScoped(actor, "Account", () => AccountModel.findByPk(accountId));
const loadTopic = (actor: UserActor, topicId: string) => loadScoped(actor, "Topic", () => RubricModel.findByPk(topicId));
const loadPostType = (actor: UserActor, postTypeId: string) => loadScoped(actor, "Post type", () => PostTypeModel.findByPk(postTypeId));
const loadAudience = (actor: UserActor, audienceId: string) => loadScoped(actor, "Audience", () => AudienceModel.findByPk(audienceId));
const loadPlan = (actor: UserActor, planId: string) => loadScoped(actor, "Content plan", () => ContentPlanModel.findByPk(planId));

async function timezoneOf(projectId: string): Promise<string> {
  const project = await ProjectModel.findByPk(projectId, { attributes: ["id", "timezone"] });
  if (!project) throw notFound("Project");
  return project.timezone || "UTC";
}

// ---- projects ------------------------------------------------------------------------------

/** Telegram chat id: numeric (may be negative for groups) or @channel. */
function chatIdsInput(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return value === null ? [] : undefined;
  if (!Array.isArray(value)) throw invalid("notifyTelegramChatIds must be a list", { field: "notifyTelegramChatIds" });
  const ids = [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
  for (const v of ids) {
    if (!/^(-?\d{1,20}|@[A-Za-z0-9_]{4,64})$/.test(v)) throw invalid(`Invalid Telegram chat id: ${v}`, { field: "notifyTelegramChatIds" });
  }
  if (ids.length > 20) throw invalid("Too many chat ids", { field: "notifyTelegramChatIds" });
  return ids;
}

/** settings.stats from the input; the day already collected (lastRun) stays. */
function statsScheduleInput(value: unknown, settings: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  const { enabled, time, includeAccounts, accountFrequency } = value as {
    enabled?: unknown;
    time?: unknown;
    includeAccounts?: unknown;
    accountFrequency?: unknown;
  };
  const current = statsScheduleOf(settings);
  if (time != null && !isScheduleTime(time)) throw invalid("Time must be HH:MM", { field: "statsSchedule" });
  if (accountFrequency != null && !isAccountFrequency(accountFrequency)) {
    throw invalid("accountFrequency must be daily or weekly", { field: "statsSchedule" });
  }
  return {
    ...current,
    enabled: Boolean(enabled),
    time: time ?? current.time,
    includeAccounts: includeAccounts === undefined ? current.includeAccounts : Boolean(includeAccounts),
    accountFrequency: accountFrequency ?? current.accountFrequency,
  };
}

function projectFields(input: Record<string, unknown> = {}) {
  const timezone = str(input.timezone, "timezone", { max: 128 });
  if (timezone != null && !validTimezone(timezone)) throw invalid(`Invalid timezone: ${timezone}`, { field: "timezone" });
  const name = str(input.name, "name", { max: 255 });
  if (name !== undefined && name !== null && !name.trim()) throw invalid("name is required", { field: "name" });
  return defined({
    name: name?.trim(),
    description: str(input.description, "description", { nullable: true }),
    agentPrompt: str(input.agentPrompt, "agentPrompt", { nullable: true }),
    timezone: timezone ?? undefined,
  });
}

const OPEN_TASK_STATUSES = ["pending", "claimed"];
const DAY_MS = 24 * 60 * 60 * 1000;

async function projectCounters(projectId: string) {
  const since = new Date(Date.now() - 7 * DAY_MS);
  const include = [{ model: PublicationModel, as: "publication", attributes: [], where: { projectId }, required: true }];
  const [tasksOpen, pendingReview, needsHelp, publishedLast7d] = await Promise.all([
    AgentTaskModel.count({ where: { projectId, status: { [Op.in]: OPEN_TASK_STATUSES } } }),
    PostVariantModel.count({ where: { status: "pending_review" }, include }),
    PostVariantModel.count({ where: { status: "failed" }, include }),
    PostVariantModel.count({ where: { status: "published", publishedAt: { [Op.gte]: since } }, include }),
  ]);
  return { tasksOpen, pendingReview, needsHelp, publishedLast7d };
}

// ---- accounts ------------------------------------------------------------------------------

const LISTING_NETWORKS: SocialNetwork[] = ["yandex_maps", "twogis", "google_business", "zoon"];
const BLOG_NETWORKS: SocialNetwork[] = ["dzen", "vc", "pikabu", "teletype", "website", "medium", "devto", "sostav", "tenchat", "workspace", "tbank", "tumblr"];
/** Chats and corporate feeds: someone else's or a team's space. */
const COMMUNITY_NETWORKS: SocialNetwork[] = ["discord", "bitrix24"];
/** Product directories, stores and catalogs: one card, updated on changes. */
const CATALOG_NETWORKS: SocialNetwork[] = [
  "producthunt", "sourceforge", "alternativeto", "selfhst", "dockerhub", "github", "a2is", "soware", "toolfox",
  "crmindex", "crunchbase", "saashub", "google_play", "app_store",
];

export function defaultCategory(network: SocialNetwork): AccountCategory {
  if (LISTING_NETWORKS.includes(network) || CATALOG_NETWORKS.includes(network)) return "listing";
  if (BLOG_NETWORKS.includes(network)) return "blog";
  if (COMMUNITY_NETWORKS.includes(network)) return "community";
  return "social";
}

function accountFields(input: Record<string, unknown> = {}) {
  const name = str(input.name, "name", { max: 255 });
  if (name !== undefined && name !== null && !name.trim()) throw invalid("name is required", { field: "name" });
  const isActive = input.isActive;
  if (isActive !== undefined && isActive !== null && typeof isActive !== "boolean") throw invalid("isActive must be a boolean");
  return defined({
    name: name?.trim(),
    socialNetwork: oneOf(input.socialNetwork, SOCIAL_NETWORKS, "socialNetwork"),
    category: oneOf(input.category, ACCOUNT_CATEGORIES, "category"),
    url: str(input.url, "url", { nullable: true }),
    postingDescription: str(input.postingDescription, "postingDescription", { nullable: true }),
    cadence: str(input.cadence, "cadence", { max: 255, nullable: true }),
    isActive: isActive === null ? undefined : (isActive as boolean | undefined),
    publishMode: oneOf(input.publishMode, ACCOUNT_PUBLISH_MODES, "publishMode"),
    ...accountSettingsInput(input),
  });
}

/** Account with its credentials, project-checked (the credentials never leave this module). */
async function loadAccountWithCredentials(actor: UserActor, accountId: string): Promise<AccountModel> {
  return loadScoped(actor, "Account", () => AccountModel.findByPk(accountId));
}

// ---- topics --------------------------------------------------------------------------------

function topicFields(input: Record<string, unknown> = {}) {
  const name = str(input.name, "name", { max: 255 });
  if (name !== undefined && name !== null && !name.trim()) throw invalid("name is required", { field: "name" });
  return defined({
    name: name?.trim(),
    color: str(input.color, "color", { max: 24, nullable: true }),
    prompt: str(input.prompt, "prompt", { nullable: true }),
    expectedOutput: str(input.expectedOutput, "expectedOutput", { nullable: true }),
    formats: listOf(input.formats, CONTENT_FORMATS, "formats"),
  });
}

// ---- content plans -------------------------------------------------------------------------

/** cron or schedule → cron (undefined when neither is given). */
export function cronOf(input: { cron?: unknown; schedule?: unknown }): string | undefined {
  const hasCron = input.cron !== undefined && input.cron !== null;
  const hasSchedule = input.schedule !== undefined && input.schedule !== null;
  if (hasCron && hasSchedule) throw invalid("Give either cron or schedule, not both", { field: "cron" });
  if (hasSchedule) return cronFromSchedule(input.schedule as PlanSchedule);
  if (hasCron) {
    const cron = str(input.cron, "cron", { max: 128 })!.trim();
    if (!cron) throw invalid("cron is required", { field: "cron" });
    return cron;
  }
  return undefined;
}

function previewOrThrow(cron: string, timezone: string, count = 3): string[] {
  try {
    return services().scheduler.preview(cron, timezone, count);
  } catch (e) {
    if (e instanceof WorkflowError) throw e;
    throw invalid(`Invalid cron: ${(e as Error).message}`, { field: "cron" });
  }
}

function planFields(input: Record<string, unknown> = {}) {
  const name = str(input.name, "name", { max: 255 });
  if (name !== undefined && name !== null && !name.trim()) throw invalid("name is required", { field: "name" });
  const brief = str(input.brief, "brief");
  if (brief !== undefined && brief !== null && !brief.trim()) throw invalid("brief is required", { field: "brief" });
  const isActive = input.isActive;
  if (isActive !== undefined && isActive !== null && typeof isActive !== "boolean") throw invalid("isActive must be a boolean");
  return defined({
    name: name?.trim(),
    brief: brief ?? undefined,
    cron: cronOf(input),
    isActive: isActive === null ? undefined : (isActive as boolean | undefined),
    topicId: optId(input.topicId, "topicId"),
    postTypeId: optId(input.postTypeId, "postTypeId"),
    excludedAccountIds: ids(input.excludedAccountIds, "excludedAccountIds"),
    accountIds: ids(input.accountIds, "accountIds"),
    prototypeAccountId: optId(input.prototypeAccountId, "prototypeAccountId"),
    chunkIds: ids(input.chunkIds, "chunkIds"),
    variantFormats: input.variantFormats == null ? undefined : variantFormatsOf(input.variantFormats),
    formats: listOf(input.formats, CONTENT_FORMATS, "formats"),
    ...planIdeaFields(input),
  });
}

async function assertPlanReferences(
  projectId: string,
  fields: { accountIds?: string[]; topicId?: string | null; postTypeId?: string | null; prototypeAccountId?: string | null; chunkIds?: string[] },
) {
  const { accountIds, topicId, postTypeId, prototypeAccountId, chunkIds } = fields;
  await assertAccountsInProject(projectId, accountIds);
  await chunkIdsInput(projectId, chunkIds);
  if (prototypeAccountId != null) await assertAccountsInProject(projectId, [prototypeAccountId], "prototypeAccountId");
  if (postTypeId != null) await findPostType(projectId, postTypeId);
  if (topicId != null) {
    const topic = await RubricModel.findOne({ where: { id: topicId, projectId }, attributes: ["id"] });
    if (!topic) throw invalid(`Topic ${topicId} is not in this project`, { field: "topicId" });
  }
}

// ---- workers -------------------------------------------------------------------------------

async function loadWorker(actor: UserActor, workerId: string): Promise<AgentWorkerModel> {
  const row = await AgentWorkerModel.findByPk(workerId);
  if (!row || (!actor.isAdmin && Number(row.ownerId) !== actor.userId)) throw notFound("Worker");
  return row;
}

export const MCP_URL = "/mcp";

/** A conversations-only key talks standard MCP (the conversation runner, devtools/consultRunner.ts); the rest — /mcp. */
function issued(row: AgentWorkerModel, key: string) {
  const mcpUrl = row.scope === "consult" ? AGENT_MCP_PATH : MCP_URL;
  return { worker: workerDTO(row), key, header: `Authorization: Bearer ${key}`, mcpUrl };
}

/** Keys and what they may do are the person's own: an agent's session could otherwise outlive its permission. */
function ownSession(actor: UserActor): void {
  if (actor.delegate) throw forbidden("This is an agent's sign-in: agent keys are managed only by you, signed in with your password");
}

// ---- resolvers -----------------------------------------------------------------------------

export const configQueries: Record<string, Resolver> = {
  projects: authed(async (actor) => {
    const scope = await services().access.projectIdsFor(actor);
    const where = scope === null ? {} : { id: { [Op.in]: scope } };
    const rows = await ProjectModel.findAll({ where, order: [["id", "ASC"]] });
    return rows.map(projectDTO);
  }),

  project: authed(async (actor, args) => projectDTO(await loadProject(actor, id(args.id)))),

  accounts: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const category = oneOf(args.category, ACCOUNT_CATEGORIES, "category");
    const rows = await AccountModel.findAll({
      where: { projectId, ...(category ? { category } : {}) },
      attributes: { exclude: ["credentials"] },
      order: [["id", "ASC"]],
    });
    return rows.map(accountDTO);
  }),

  accountGroups: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const rows = await AccountModel.findAll({ where: { projectId }, attributes: { exclude: ["credentials"] }, order: [["id", "ASC"]] });
    const accounts = rows.map(accountDTO);
    return ACCOUNT_CATEGORIES.map((category) => ({ category, accounts: accounts.filter((a) => a.category === category) }));
  }),

  account: authed(async (actor, args) => accountDTO(await loadAccount(actor, id(args.id)))),

  topics: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const rows = await RubricModel.findAll({ where: { projectId }, order: [["id", "ASC"]] });
    return rows.map(topicDTO);
  }),

  audiences: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const rows = await AudienceModel.findAll({ where: { projectId }, order: [["id", "ASC"]] });
    return rows.map(audienceDTO);
  }),

  postTypes: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const rows = await PostTypeModel.findAll({ where: { projectId }, order: [["id", "ASC"]] });
    return rows.map(postTypeDTO);
  }),

  contentPlans: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const rows = await ContentPlanModel.findAll({ where: { projectId }, order: [["id", "ASC"]] });
    return rows.map(planDTO);
  }),

  contentPlan: authed(async (actor, args) => planDTO(await loadPlan(actor, id(args.id)))),

  previewCron: authed(async (actor, args) => {
    const project = await loadProject(actor, id(args.projectId, "projectId"));
    const cron = cronOf(args);
    if (!cron) throw invalid("Give cron or schedule", { field: "cron" });
    const count = Math.max(1, Math.min(Number(args.count ?? 3) || 3, 20));
    return { cron, schedule: scheduleFromCron(cron), nextRuns: previewOrThrow(cron, project.timezone || "UTC", count) };
  }),

  media: authed(async (actor, args) => {
    const kind = oneOf(args.kind, MEDIA_KINDS, "kind");
    return services().media.list(actor, {
      projectId: id(args.projectId, "projectId"),
      kind,
      limit: args.limit ?? undefined,
      offset: args.offset ?? undefined,
    });
  }),

  mediaItem: authed(async (actor, args) => services().media.get(actor, id(args.id))),

  mediaUploadInfo: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    return {
      url: `/api/media/upload?projectId=${projectId}`,
      method: "POST",
      maxImageBytes: maxBytesFor("image"),
      maxVideoBytes: maxBytesFor("video"),
      allowedMimeTypes: Object.keys(MEDIA_MIME_TYPES),
    };
  }),

  checkSender: authed(async (actor, args) => checkAccountSender(await loadAccountWithCredentials(actor, id(args.accountId, "accountId")))),

  publishReadiness: authed(async (actor, args) => {
    const variantId = id(args.variantId, "variantId");
    const variant = await PostVariantModel.findByPk(variantId, { attributes: ["id", "publicationId"] });
    if (!variant) throw notFound("Variant");
    await loadScoped(actor, "Variant", () => PublicationModel.findByPk(variant.publicationId));
    return variantReadiness(variantId);
  }),

  execCatalog: authed(async () => ({ harnesses: HARNESSES, efforts: EFFORTS.map((id) => ({ id, title: EFFORT_TITLES[id] })) })),

  workers: authed(async (actor) => {
    const rows = await AgentWorkerModel.findAll({
      where: actor.isAdmin ? {} : { ownerId: actor.userId },
      attributes: { exclude: ["keyHash"] },
      order: [["id", "ASC"]],
    });
    return rows.map((r) => workerDTO(r));
  }),
};

export const configMutations: Record<string, Resolver> = {
  createProject: authed(async (actor, args) => {
    const fields = projectFields(args.input);
    if (!fields.name) throw invalid("name is required", { field: "name" });
    const chatIds = chatIdsInput(args.input?.notifyTelegramChatIds);
    const stats = statsScheduleInput(args.input?.statsSchedule, {});
    const settings = { ...(chatIds?.length ? { notify: { telegramChatIds: chatIds } } : {}), ...(stats ? { stats } : {}) };
    const row = await ProjectModel.create({ timezone: "UTC", settings, ...fields, ownerId: actor.userId } as never);
    return projectDTO(row);
  }),

  updateProject: authed(async (actor, args) => {
    const project = await loadProject(actor, id(args.id));
    const fields = projectFields(args.input);
    const timezoneChanged = fields.timezone !== undefined && fields.timezone !== project.timezone;
    const chatIds = chatIdsInput(args.input?.notifyTelegramChatIds);
    const stats = statsScheduleInput(args.input?.statsSchedule, project.settings);
    const settings = chatIds === undefined && !stats
      ? undefined
      : {
          ...((project.settings as Record<string, unknown>) ?? {}),
          ...(chatIds === undefined ? {} : { notify: { ...(((project.settings as Record<string, any>)?.notify) ?? {}), telegramChatIds: chatIds } }),
          ...(stats ? { stats } : {}),
        };
    await project.update(settings ? { ...fields, settings } : fields);
    if (timezoneChanged) {
      // Plan crons run in the project's timezone: their next run moves with it.
      const plans = await ContentPlanModel.findAll({ where: { projectId: project.id }, attributes: ["id"] });
      for (const plan of plans) await services().scheduler.reschedule(String(plan.id));
      // Feedback checks of accounts without their own timezone run in the project's.
      const accounts = await AccountModel.findAll({
        where: { projectId: project.id, timezone: null, feedbackCheck: { [Op.ne]: "off" } },
        attributes: ["id"],
      });
      for (const account of accounts) await services().scheduler.rescheduleFeedback(String(account.id));
    }
    return projectDTO(project);
  }),

  deleteProject: authed(async (actor, args) => {
    const project = await loadProject(actor, id(args.id));
    await project.destroy();
    return true;
  }),

  createAccount: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const fields = { ...accountFields(args.input), ...(await accountAudienceInput(projectId, (args.input ?? {}).audienceId)) };
    if (!fields.name) throw invalid("name is required", { field: "name" });
    if (!fields.socialNetwork) throw invalid("socialNetwork is required", { field: "socialNetwork" });
    assertPublishMode(fields.socialNetwork, fields.publishMode);
    const row = await AccountModel.create({
      isActive: true,
      category: defaultCategory(fields.socialNetwork),
      ...fields,
      projectId,
      credentials: {},
    } as never);
    if (row.feedbackCheck !== "off") {
      await services().scheduler.rescheduleFeedback(String(row.id));
      await row.reload();
    }
    return accountDTO(row);
  }),

  updateAccount: authed(async (actor, args) => {
    const row = await loadAccount(actor, id(args.id));
    const fields = { ...accountFields(args.input), ...(await accountAudienceInput(String(row.projectId), (args.input ?? {}).audienceId)) };
    if (fields.publishMode !== undefined || fields.socialNetwork !== undefined) {
      assertPublishMode(fields.socialNetwork ?? row.socialNetwork, fields.publishMode ?? row.publishMode);
    }
    if (fields.publishMode !== undefined && fields.publishMode !== row.publishMode) {
      await assertNothingInFlight(String(row.id), "switching who publishes", "publishMode");
    }
    const feedbackChanged = FEEDBACK_SCHEDULE_FIELDS.some((key) => key in fields && (fields as Record<string, unknown>)[key] !== row[key]);
    await updateAccountSettings(row, fields);
    if (feedbackChanged) {
      await services().scheduler.rescheduleFeedback(String(row.id));
      await row.reload();
    }
    return accountDTO(row);
  }),

  deleteAccount: authed(async (actor, args) => {
    const row = await loadAccount(actor, id(args.id));
    await row.destroy();
    return true;
  }),

  setTelegramSender: authed(async (actor, args) => {
    const row = await loadAccountWithCredentials(actor, id(args.accountId, "accountId"));
    const botToken = str(args.botToken, "botToken", { max: 255 })?.trim() ?? "";
    const chatId = str(args.chatId, "chatId", { max: 128 })?.trim() ?? "";
    return setTelegramBot(row, botToken, chatId);
  }),

  setTelegramStories: authed(async (actor, args) => {
    const row = await loadAccountWithCredentials(actor, id(args.accountId, "accountId"));
    return setTelegramStoriesConnection(row, {
      businessConnectionId: str(args.businessConnectionId, "businessConnectionId", { max: 128, nullable: true }),
      clear: args.clear === true,
    });
  }),

  clearSender: authed(async (actor, args) => {
    const row = await loadAccountWithCredentials(actor, id(args.accountId, "accountId"));
    await clearAccountSender(row);
    return accountDTO(row);
  }),

  createTopic: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    const fields = topicFields(args.input);
    if (!fields.name) throw invalid("name is required", { field: "name" });
    const row = await RubricModel.create({ formats: [], ...fields, projectId } as never);
    return topicDTO(row);
  }),

  updateTopic: authed(async (actor, args) => {
    const row = await loadTopic(actor, id(args.id));
    await row.update(topicFields(args.input));
    return topicDTO(row);
  }),

  deleteTopic: authed(async (actor, args) => {
    const row = await loadTopic(actor, id(args.id));
    await row.destroy();
    return true;
  }),

  createAudience: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    return audienceDTO(await createAudience(projectId, (args.input ?? {}) as Record<string, unknown>));
  }),

  updateAudience: authed(async (actor, args) => {
    const row = await loadAudience(actor, id(args.id));
    return audienceDTO(await updateAudience(row, (args.input ?? {}) as Record<string, unknown>));
  }),

  deleteAudience: authed(async (actor, args) => {
    await deleteAudience(await loadAudience(actor, id(args.id)));
    return true;
  }),

  createPostType: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await assertProject(actor, projectId);
    return postTypeDTO(await createPostType(projectId, (args.input ?? {}) as Record<string, unknown>));
  }),

  updatePostType: authed(async (actor, args) => {
    const row = await loadPostType(actor, id(args.id));
    return postTypeDTO(await updatePostType(row, (args.input ?? {}) as Record<string, unknown>));
  }),

  deletePostType: authed(async (actor, args) => {
    const row = await loadPostType(actor, id(args.id));
    // Plans bound to the type keep publishing where they did.
    const plans = await ContentPlanModel.findAll({ where: { postTypeId: row.id } });
    for (const plan of plans) await plan.update({ accountIds: await planAccountIds(plan), postTypeId: null, excludedAccountIds: [] });
    await row.destroy();
    return true;
  }),

  createContentPlan: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    const project = await loadProject(actor, projectId);
    const fields = planFields(args.input);
    if (!fields.name) throw invalid("name is required", { field: "name" });
    if (!fields.brief) throw invalid("brief is required", { field: "brief" });
    if (!fields.cron) throw invalid("cron or schedule is required", { field: "cron" });
    previewOrThrow(fields.cron, project.timezone || "UTC", 1);
    await assertPlanReferences(projectId, fields);
    await assertPlanIdeas({ ...fields, projectId }, fields);
    const row = await ContentPlanModel.create({ accountIds: [], formats: [], isActive: true, ...fields, projectId } as never);
    await services().scheduler.reschedule(String(row.id));
    await row.reload();
    return planDTO(row);
  }),

  updateContentPlan: authed(async (actor, args) => {
    const row = await loadPlan(actor, id(args.id));
    const projectId = String(row.projectId);
    const fields = planFields(args.input);
    if (fields.cron) previewOrThrow(fields.cron, await timezoneOf(projectId), 1);
    await assertPlanReferences(projectId, fields);
    await assertPlanIdeas({ ...planDTO(row), ...fields, projectId }, fields);
    await row.update(fields);
    await services().scheduler.reschedule(String(row.id));
    await row.reload();
    return planDTO(row);
  }),

  deleteContentPlan: authed(async (actor, args) => {
    const row = await loadPlan(actor, id(args.id));
    await row.destroy();
    return true;
  }),

  runPlanNow: authed(async (actor, args) => {
    const input = (args.input ?? {}) as Record<string, unknown>;
    const settings = planIdeaFields(input);
    return services().scheduler.runNow(actor, id(args.id), {
      ideas: settings.ideas,
      picks: settings.picks,
      askIdeas: settings.askIdeas,
      note: str(input.note, "note", { max: 4000, nullable: true }) ?? null,
      exec: settings.exec,
      workerId: optId(input.workerId, "workerId") ?? null,
    });
  }),

  deleteMedia: authed(async (actor, args) => {
    await services().media.remove(actor, id(args.id));
    return true;
  }),

  issueWorkerKey: authed(async (actor, args) => {
    ownSession(actor);
    const name = str(args.name, "name", { max: 255 });
    const { workerId, key } = await services().workerKeys.issue(actor, {
      name: name ?? "",
      allowedProjectIds: ids(args.allowedProjectIds, "allowedProjectIds") ?? [],
      scope: oneOf(args.scope ?? undefined, WORKER_SCOPES, "scope") ?? null,
    });
    return issued(await loadWorker(actor, workerId), key);
  }),

  rotateWorkerKey: authed(async (actor, args) => {
    ownSession(actor);
    const workerId = id(args.id);
    await loadWorker(actor, workerId);
    const { key } = await services().workerKeys.rotate(actor, workerId);
    return issued(await loadWorker(actor, workerId), key);
  }),

  setWorkerActsForOwner: authed(async (actor, args) => {
    ownSession(actor);
    const workerId = id(args.id);
    const row = await loadWorker(actor, workerId);
    const allowed = Boolean(args.allowed);
    // Not even an administrator lets an agent speak as somebody else.
    if (allowed && Number(row.ownerId) !== actor.userId) throw forbidden("Only the agent's owner can let it act in their name");
    if (allowed && row.scope) throw invalid("A conversations-only key cannot act for you", { field: "allowed" });
    if (allowed && row.status === "revoked") throw invalid("A revoked agent cannot act for you", { field: "allowed" });
    await row.update({ actsForOwner: allowed });
    return workerDTO(await loadWorker(actor, workerId));
  }),

  setWorkerStatus: authed(async (actor, args) => {
    ownSession(actor);
    const workerId = id(args.id);
    const status = oneOf(args.status, WORKER_STATUSES, "status");
    if (!status) throw invalid("status is required", { field: "status" });
    await loadWorker(actor, workerId);
    await services().workerKeys.setStatus(actor, workerId, status);
    return workerDTO(await loadWorker(actor, workerId));
  }),
};

async function accountsInOrder(projectId: string, accountIds: string[]) {
  if (!accountIds.length) return [];
  const rows = await AccountModel.findAll({
    where: { id: { [Op.in]: accountIds }, projectId },
    attributes: { exclude: ["credentials"] },
  });
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  return accountIds.flatMap((a) => (byId.has(a) ? [accountDTO(byId.get(a)!)] : []));
}

// ---- type field resolvers ------------------------------------------------------------------

export const configTypes: Record<string, Record<string, Resolver>> = {
  Project: {
    counters: authed((_actor, _args, p: ProjectDTO) => projectCounters(p.id)),
    networks: authed(async (_actor, _args, p: ProjectDTO) => {
      const rows = await AccountModel.findAll({ where: { projectId: p.id }, attributes: ["socialNetwork"], order: [["id", "ASC"]] });
      return [...new Set(rows.map((r) => r.socialNetwork))];
    }),
    nextPlanRunAt: authed(async (_actor, _args, p: ProjectDTO) => {
      const next = await ContentPlanModel.min("nextRunAt", { where: { projectId: p.id, isActive: true } });
      return next ? iso(next as Date) : null;
    }),
  },

  Account: {
    lastPublishedAt: authed(async (_actor, _args, a: { id: string }) => {
      const last = await PostVariantModel.max("publishedAt", { where: { accountId: a.id, status: "published" } });
      return last ? iso(last as Date) : null;
    }),
    failedCount: authed((_actor, _args, a: { id: string }) => PostVariantModel.count({ where: { accountId: a.id, status: "failed" } })),
    senderConfigured: authed(async (_actor, _args, a: { id: string }) => {
      const row = await AccountModel.findByPk(a.id, { attributes: ["id", "socialNetwork", "credentials"] });
      return row ? senderConfigured(row) : false;
    }),
    storiesConfigured: authed(async (_actor, _args, a: { id: string }) => {
      const row = await AccountModel.findByPk(a.id, { attributes: ["id", "socialNetwork", "credentials"] });
      return !!row && storiesConfigured(row);
    }),
    formats: (a: { socialNetwork: string }) => formatsOf(a.socialNetwork),
    safeFields: (a: { socialNetwork: string }) => Object.entries(safeFieldsOf(a.socialNetwork)).map(([format, f]) => ({ format, ...f })),
    audience: authed(async (_actor, _args, a: { projectId: string; audienceId: string | null }) => {
      if (a.audienceId == null) return null;
      const row = await AudienceModel.findOne({ where: { id: a.audienceId, projectId: a.projectId } });
      return row ? audienceDTO(row) : null;
    }),
  },

  Audience: {
    accounts: authed(async (_actor, _args, au: AudienceDTO) => {
      const rows = await AccountModel.findAll({
        where: { projectId: au.projectId, audienceId: au.id },
        attributes: { exclude: ["credentials"] },
        order: [["id", "ASC"]],
      });
      return rows.map(accountDTO);
    }),
  },

  ContentPlan: {
    schedule: (p: PlanDTO) => scheduleFromCron(p.cron),
    topic: authed(async (_actor, _args, p: PlanDTO) => {
      if (p.topicId == null) return null;
      const row = await RubricModel.findOne({ where: { id: p.topicId, projectId: p.projectId } });
      return row ? topicDTO(row) : null;
    }),
    postType: authed(async (_actor, _args, p: PlanDTO) => {
      if (p.postTypeId == null) return null;
      const row = await PostTypeModel.findOne({ where: { id: p.postTypeId, projectId: p.projectId } });
      return row ? postTypeDTO(row) : null;
    }),
    accounts: authed(async (_actor, _args, p: PlanDTO) => {
      return accountsInOrder(p.projectId, await planAccountIds(p));
    }),
    nextRuns: authed(async (_actor, _args, p: PlanDTO) => {
      try {
        return services().scheduler.preview(p.cron, await timezoneOf(p.projectId), 3);
      } catch {
        return [];
      }
    }),
    runs: authed(async (_actor, args, p: PlanDTO) => {
      const limit = Math.max(1, Math.min(Number(args.limit ?? 20) || 20, 200));
      const rows = await AgentTaskModel.findAll({ where: { planId: p.id }, order: [["id", "DESC"]], limit });
      return rows.map(toTaskDTO);
    }),
  },

  PostType: {
    accounts: authed((_actor, _args, t: PostTypeDTO) => accountsInOrder(t.projectId, t.accountIds)),
  },

  PlanRunResult: {
    task: authed(async (_actor, _args, r: { taskId: string }) => {
      const row = await AgentTaskModel.findByPk(r.taskId);
      return row ? toTaskDTO(row) : null;
    }),
  },

  Worker: {
    openTaskCount: authed((_actor, _args, w: { id: string }) =>
      AgentTaskModel.count({ where: { workerId: w.id, status: "claimed" } }),
    ),
  },
};
