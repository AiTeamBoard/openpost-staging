import type { IMcpTool } from "@nodeknit/app-mcp";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { ProjectModel } from "../../models/Project.js";
import { ACCOUNT_CATEGORIES, ACCOUNT_PUBLISH_MODES, FEEDBACK_CHECKS, SOCIAL_NETWORKS, normalizePublishMode, ownByDefault } from "../../models/enums.js";
import { updateAccountSettings } from "../../services/workflow/accountChanges.js";
import { FEEDBACK_SCHEDULE_FIELDS, accountSettingsInput } from "../../services/accountSettings.js";
import { accountAudienceInput, rejectAccountLanguage } from "../../services/audiences.js";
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
import { toIdArray } from "../../services/workerKeys.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { bool, defineTool, defined, idItemSchema, idSchema, invalid, iso, oneOf, paging, pagingSchema, service, str, type Params, uuid } from "../util.js";

/**
 * Accounts = the project's platforms (a VK group, a Dzen blog, a 2GIS card…). We keep only the link
 * and what to post there; the agent keeps the logins. `credentials` (a v1 column) is never read
 * nor returned here.
 */

const GROUP = "openpost.accounts";
const GROUP_DESCRIPTION =
  "Accounts: the project's platforms (listing card, social network, blog, community) — link, what is posted, cadence. " +
  "OpenPost stores no logins: you sign in to the platform yourself. The one exception is the Telegram bot OpenPost posts with (openpost.accounts.sender.*).";

/** Explicit whitelist: `credentials` is never part of it. */
export function accountDTO(row: AccountModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    socialNetwork: row.socialNetwork,
    category: row.category,
    url: row.url ?? null,
    postingDescription: row.postingDescription ?? null,
    cadence: row.cadence ?? null,
    isActive: Boolean(row.isActive),
    /** false: someone else's community or feed — only the reach of our posts there counts, never its subscribers. */
    isOwn: row.isOwn !== false,
    /**
     * `openpost`: OpenPost posts here itself (Telegram bot); `human`: only a person writes and posts here.
     * You never get publish tasks for either.
     */
    publishMode: normalizePublishMode(row.publishMode),
    /** The audience (openpost.audiences) the account speaks to; null = none chosen. */
    audienceId: row.audienceId == null ? null : String(row.audienceId),
    /** The audience's language — read-only here; change the audience or its language. */
    language: row.language ?? null,
    timezone: row.timezone ?? null,
    postTime: row.postTime ?? null,
    feedbackCheck: row.feedbackCheck || "off",
    feedbackNextAt: iso(row.feedbackNextAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

const SAFE_ATTRIBUTES = { exclude: ["credentials"] };

/** With credentials, for the sender tools only: never pass this row to accountDTO's caller as is. */
async function loadSenderAccount(actor: Actor, id: string): Promise<AccountModel> {
  await loadAccount(actor, id);
  return (await AccountModel.findByPk(id))!;
}

const senderState = (row: AccountModel) => ({
  accountId: String(row.id),
  publishMode: normalizePublishMode(row.publishMode),
  senderConfigured: senderConfigured(row),
  storiesConfigured: storiesConfigured(row),
});

const accountOnlySchema = {
  type: "object" as const,
  properties: { id: idSchema("Account") },
  required: ["id"],
  additionalProperties: false,
};

async function loadAccount(actor: Actor, id: string): Promise<AccountModel> {
  const row = await AccountModel.findByPk(id, { attributes: SAFE_ATTRIBUTES });
  if (!row) throw notFound("Account");
  await assertProject(actor, String(row.projectId));
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "Display name, e.g. `VK: main group`." },
  socialNetwork: { type: "string", enum: [...SOCIAL_NETWORKS], description: "Platform." },
  category: {
    type: "string",
    enum: [...ACCOUNT_CATEGORIES],
    description:
      "`listing` — business card (Yandex Maps, 2GIS, Google Business): address, hours, photos; posted once, updated on changes. " +
      "`social` — social network: posts, stories, short videos; regularly. `blog` — long reads; driven by content plans. " +
      "`community` — forums and other people's channels (Hacker News, Reddit, someone's Telegram): replies, pitches to authors, paid posts; case by case.",
  },
  url: { type: ["string", "null"], description: "Link to the page/channel/card. You open it to publish." },
  postingDescription: { type: ["string", "null"], description: "What is posted on this platform and how (format, length, rules)." },
  cadence: { type: ["string", "null"], maxLength: 255, description: "Free text, e.g. `daily`, `once, update on changes`, `per content plan`." },
  isActive: { type: "boolean", description: "Inactive accounts get no new content." },
  isOwn: {
    type: "boolean",
    description:
      "true — our own channel, group or page. false — someone else's community or feed we only post into: its subscribers " +
      "are not counted, only the reach and reactions of our posts. Default: false for `community`, true otherwise.",
  },
  publishMode: {
    type: "string",
    enum: [...ACCOUNT_PUBLISH_MODES],
    description:
      "Who publishes: `agent` (default) — you; `openpost` — OpenPost's bot (Telegram only, connect it with openpost.accounts.sender.set); " +
      "`human` — only a person writes and posts there (use it for platforms that ban generated text; do not switch it off unless asked). " +
      "Cannot change while posts are scheduled or being published.",
  },
  audienceId: {
    ...idItemSchema,
    type: ["string", "null"],
    description: "Audience (openpost.audiences) of the same project; the account posts in its language. null = none.",
  },
  timezone: { type: ["string", "null"], description: "IANA timezone of the audience, e.g. `Europe/Madrid`. null = the project's." },
  postTime: { type: ["string", "null"], description: "Best posting time `HH:MM` in the account's timezone. null = any time." },
  feedbackCheck: {
    type: "string",
    enum: [...FEEDBACK_CHECKS],
    description: "How often you get a `check_feedback` task for this account: off, daily, twice_weekly (Mon, Thu), weekly (Mon), biweekly.",
  },
};

function fieldsOf(p: Params) {
  rejectAccountLanguage(p);
  return defined({
    name: str(p, "name", { max: 255 }) ?? undefined,
    socialNetwork: oneOf(p, "socialNetwork", SOCIAL_NETWORKS),
    category: oneOf(p, "category", ACCOUNT_CATEGORIES),
    url: str(p, "url", { nullable: true }),
    postingDescription: str(p, "postingDescription", { nullable: true }),
    cadence: str(p, "cadence", { nullable: true, max: 255 }),
    isActive: bool(p, "isActive"),
    isOwn: bool(p, "isOwn"),
    publishMode: oneOf(p, "publishMode", ACCOUNT_PUBLISH_MODES),
    ...accountSettingsInput(p),
  });
}

export const accountsTools: IMcpTool[] = [
  defineTool({
    name: "openpost.accounts.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List accounts (platforms) of one project, or of every project you can access.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's accounts. Omit for all accessible projects." },
        category: { type: "string", enum: [...ACCOUNT_CATEGORIES], description: "Only this category." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const category = oneOf(p, "category", ACCOUNT_CATEGORIES);
      const where = { ...(await projectScope(actor, uuid(p, "projectId"))), ...(category ? { category } : {}) };
      const { rows, count } = await AccountModel.findAndCountAll({
        where,
        attributes: SAFE_ATTRIBUTES,
        order: [["id", "ASC"]],
        limit,
        offset,
      });
      return { items: rows.map(accountDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.accounts.create",
    group: GROUP,
    description: "Add a platform to a project. Do not send logins or passwords: they are not stored.",
    inputSchema: {
      type: "object",
      properties: { projectId: idSchema("Project"), ...fieldsSchema },
      required: ["projectId", "name", "socialNetwork"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = uuid(p, "projectId", { required: true });
      await assertProject(actor, projectId);
      if (!(await ProjectModel.findByPk(projectId, { attributes: ["id"] }))) throw notFound("Project");
      const fields = { ...fieldsOf(p), ...(await accountAudienceInput(projectId, p.audienceId)) };
      if (!fields.name) throw invalid("name is required");
      if (!fields.socialNetwork) throw invalid("socialNetwork is required");
      assertPublishMode(fields.socialNetwork, fields.publishMode);
      const category = fields.category ?? "social";
      const row = await AccountModel.create({ isOwn: ownByDefault(category), ...fields, category, projectId, credentials: {} } as never);
      if (row.feedbackCheck !== "off") {
        await service("scheduler").rescheduleFeedback(String(row.id));
        await row.reload({ attributes: SAFE_ATTRIBUTES });
      }
      return accountDTO(row);
    },
  }),

  defineTool({
    name: "openpost.accounts.update",
    group: GROUP,
    description: "Update an account. Only the fields given change; the project cannot be changed.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Account"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadAccount(actor, uuid(p, "id", { required: true }));
      const fields = { ...fieldsOf(p), ...(await accountAudienceInput(String(row.projectId), p.audienceId)) };
      if (!Object.keys(fields).length) throw invalid("Nothing to update: give at least one field");
      if (fields.publishMode !== undefined || fields.socialNetwork !== undefined) {
        assertPublishMode(fields.socialNetwork ?? row.socialNetwork, fields.publishMode ?? row.publishMode);
      }
      if (fields.publishMode !== undefined && fields.publishMode !== row.publishMode) {
        await assertNothingInFlight(String(row.id), "switching who publishes", "publishMode");
      }
      const feedbackChanged = FEEDBACK_SCHEDULE_FIELDS.some((key) => key in fields && (fields as Record<string, unknown>)[key] !== row[key]);
      await updateAccountSettings(row, fields);
      if (feedbackChanged) {
        await service("scheduler").rescheduleFeedback(String(row.id));
        await row.reload({ attributes: SAFE_ATTRIBUTES });
      }
      return accountDTO(row);
    },
  }),

  defineTool({
    name: "openpost.accounts.delete",
    group: GROUP,
    description:
      "Delete an account (platform) of a project. Irreversible. It is also removed from the project's content plans; " +
      "existing post variants for it lose their account link.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Account") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadAccount(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      const projectId = String(row.projectId);
      await row.destroy();
      // Plans keep account ids in a JSON column (no FK): drop the dangling id.
      const plans = await ContentPlanModel.findAll({ where: { projectId } });
      for (const plan of plans) {
        const ids = toIdArray(plan.accountIds);
        if (ids.includes(id)) await plan.update({ accountIds: ids.filter((other) => other !== id) });
      }
      return { deleted: true, id };
    },
  }),

  defineTool({
    name: "openpost.accounts.sender.check",
    group: GROUP,
    description:
      "State of OpenPost's own sender for an account: `senderConfigured`, `storiesConfigured`, `publishMode`, and a live check " +
      "of the bot (`ok`, `label` = bot and channel, or `error`). The token is never returned.",
    inputSchema: accountOnlySchema,
    async handler(p, actor) {
      const row = await loadSenderAccount(actor, uuid(p, "id", { required: true }));
      return { ...senderState(row), ...(await checkAccountSender(row)) };
    },
  }),

  defineTool({
    name: "openpost.accounts.sender.set",
    group: GROUP,
    description:
      "Connect a Telegram account to OpenPost's bot: `botToken` (from @BotFather; the bot must be an admin of the channel) and " +
      "`chatId` (@channel or -100…). Saved only if the check passes (`ok`); the token is write-only. Then set the account's " +
      "publishMode to `openpost` (openpost.accounts.update). Only human-approved posts are ever sent.",
    inputSchema: {
      type: "object",
      properties: {
        id: idSchema("Account"),
        botToken: { type: "string", maxLength: 255 },
        chatId: { type: "string", maxLength: 128, description: "@channelusername or numeric id (-100…)." },
      },
      required: ["id", "botToken", "chatId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadSenderAccount(actor, uuid(p, "id", { required: true }));
      const result = await setTelegramBot(row, str(p, "botToken", { required: true, max: 255 }), str(p, "chatId", { required: true, max: 128 }));
      return { ...senderState(row), ...result };
    },
  }),

  defineTool({
    name: "openpost.accounts.sender.stories",
    group: GROUP,
    description:
      "Enable Telegram stories through the bot (Telegram Business connection). Omit `businessConnectionId` to use the bot's " +
      "latest connection; `clear: true` disconnects stories.",
    inputSchema: {
      type: "object",
      properties: {
        id: idSchema("Account"),
        businessConnectionId: { type: ["string", "null"], maxLength: 128 },
        clear: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadSenderAccount(actor, uuid(p, "id", { required: true }));
      const result = await setTelegramStoriesConnection(row, {
        businessConnectionId: str(p, "businessConnectionId", { nullable: true, max: 128 }),
        clear: bool(p, "clear") === true,
      });
      return { ...senderState(row), ...result };
    },
  }),

  defineTool({
    name: "openpost.accounts.sender.clear",
    group: GROUP,
    description:
      "Disconnect OpenPost's bot from an account (removes the token, channel and stories connection). A publishMode of " +
      "`openpost` stays: switch it too, or approved posts will fail to send.",
    inputSchema: accountOnlySchema,
    async handler(p, actor) {
      const row = await loadSenderAccount(actor, uuid(p, "id", { required: true }));
      await clearAccountSender(row);
      return senderState(row);
    },
  }),
];
