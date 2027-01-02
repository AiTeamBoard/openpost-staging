import type { IMcpTool } from "@nodeknit/app-mcp";
import { ACCOUNT_STAT_COUNTS, listAccountStats, reportAccountStats, type AccountStatCount } from "../../services/accountStats.js";
import { STAT_COUNTS, STAT_LIMITS, STAT_SOURCES, listPostStats, reportPostStats, type StatCount } from "../../services/stats.js";
import { defineTool, idSchema, int, pagingSchema, str, uuid } from "../util.js";

/** Statistics of published posts and project accounts. services/stats.ts, services/accountStats.ts. */

const GROUP = "openpost.stats";
const GROUP_DESCRIPTION =
  "Statistics of published posts and project accounts (channels): views, reach, reactions, comments, shares, " +
  "saves, clicks, watch time, and account subscribers/total views/extra counters. Every report is kept as a measurement; " +
  "numbers are totals at that moment. A number the platform does not show is left out — never write 0 for «unknown».";

const COUNT_HELP: Record<StatCount, string> = {
  views: "Views / impressions of the post.",
  viewers: "Unique people reached.",
  likes: "Likes and reactions.",
  comments: "Comments and replies.",
  shares: "Reposts, shares, forwards.",
  saves: "Saves, bookmarks.",
  clicks: "Link clicks.",
  follows: "New subscribers from this post.",
};

const ACCOUNT_COUNT_HELP: Record<AccountStatCount, string> = {
  subscribers: "Subscribers, followers, or members of our channel. Leave empty for an account with isOwn=false.",
  postsCount: "Total publications on the channel, if shown.",
  viewsTotal: "Cumulative channel views (e.g. YouTube), if shown.",
  reachPeriod: "Account reach over a period from cabinet analytics, if shown.",
};

function reportTool(): IMcpTool {
  return defineTool({
    name: "openpost.stats.report",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Record the statistics of a published post. With `taskId` (your claimed collect_stats task) the task is completed " +
      "once all its posts (and account report, if `payload.collectAccount` is true) are submitted. " +
      "A scheduled task lists several posts (payload.posts): report each with `taskId` and its `variantId`; the answer's " +
      "`postsLeft` says how many remain (and `accountLeft` if reportAccount is still needed). Without a task give `variantId`. " +
      "Only what the platform shows; if it shows no numbers, say why in `note`. " +
      "The same post with the same `measuredAt` overwrites that measurement.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: idSchema("collect_stats task"),
        variantId: idSchema("Variant (the published post)"),
        measuredAt: { type: "string", format: "date-time", description: "When the numbers were seen. Default: now." },
        source: {
          type: "string",
          enum: [...STAT_SOURCES],
          description: "cabinet — the platform's statistics (default); public — the open page; api.",
        },
        url: { type: "string", maxLength: 2048, description: "The page you read, if it differs from the post's link." },
        ...Object.fromEntries(STAT_COUNTS.map((k) => [k, { type: "integer", minimum: 0, description: COUNT_HELP[k] }])),
        avgWatchSec: { type: "number", minimum: 0, description: "Average watch time of a video, seconds." },
        extra: {
          type: "object",
          additionalProperties: { type: ["number", "string"] },
          description: "Other numbers by name, e.g. { \"reachFollowers\": 12, \"fromRecommendations\": \"40%\" }. No names of viewers.",
        },
        note: { type: "string", maxLength: STAT_LIMITS.note, description: "What was unavailable or unusual." },
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      return reportPostStats(actor, {
        ...p,
        taskId: uuid(p, "taskId"),
        variantId: uuid(p, "variantId"),
      });
    },
  });
}

function listTool(): IMcpTool {
  return defineTool({
    name: "openpost.stats.list",
    group: GROUP,
    description: "Measurements of one post (`variantId`) or of all posts of a project (`projectId`), newest first.",
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant"), projectId: idSchema("Project"), ...pagingSchema },
      additionalProperties: false,
    },
    async handler(p, actor) {
      return listPostStats(actor, {
        variantId: uuid(p, "variantId"),
        projectId: uuid(p, "projectId"),
        limit: int(p, "limit") ?? undefined,
        offset: p.offset === 0 ? 0 : (int(p, "offset") ?? undefined),
      });
    },
  });
}

function reportAccountTool(): IMcpTool {
  return defineTool({
    name: "openpost.stats.reportAccount",
    group: GROUP,
    description:
      "Record channel/account-level statistics (subscribers, postsCount, viewsTotal, reachPeriod, extra counters like pull_count). " +
      "Only for our own channels: for an account with isOwn=false (someone else's community) report our posts with openpost.stats.report instead. " +
      "Idempotent on `(accountId, measuredAt)`. With `taskId` (a collect_stats task with payload.collectAccount=true), " +
      "completes the task when both the account report and any listed posts are submitted.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: idSchema("collect_stats task"),
        accountId: idSchema("Account (channel/platform)"),
        measuredAt: { type: "string", format: "date-time", description: "When the numbers were seen. Default: now." },
        source: {
          type: "string",
          enum: [...STAT_SOURCES],
          description: "public (default), cabinet, or api.",
        },
        url: { type: "string", maxLength: 2048, description: "Page URL where the metrics were read." },
        ...Object.fromEntries(ACCOUNT_STAT_COUNTS.map((k) => [k, { type: "integer", minimum: 0, description: ACCOUNT_COUNT_HELP[k] }])),
        extra: {
          type: "object",
          additionalProperties: { type: ["number", "string"] },
          description: "Platform-specific counters, e.g. { \"pull_count\": 45380, \"stars\": 120 }.",
        },
        note: { type: "string", maxLength: STAT_LIMITS.note, description: "What was unavailable or unusual." },
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      return reportAccountStats(actor, {
        ...p,
        taskId: uuid(p, "taskId"),
        accountId: uuid(p, "accountId"),
      });
    },
  });
}

function listAccountsTool(): IMcpTool {
  return defineTool({
    name: "openpost.stats.listAccounts",
    group: GROUP,
    description: "Measurements of one account (`accountId`) or all accounts of a project (`projectId`), newest first.",
    inputSchema: {
      type: "object",
      properties: {
        accountId: idSchema("Account"),
        projectId: idSchema("Project"),
        from: { type: "string", description: "ISO date/time lower bound (inclusive)." },
        to: { type: "string", description: "ISO date/time upper bound (inclusive)." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      return listAccountStats(actor, {
        accountId: uuid(p, "accountId"),
        projectId: uuid(p, "projectId"),
        from: str(p, "from", { nullable: true }) ?? undefined,
        to: str(p, "to", { nullable: true }) ?? undefined,
        limit: int(p, "limit") ?? undefined,
        offset: p.offset === 0 ? 0 : (int(p, "offset") ?? undefined),
      });
    },
  });
}

export const statsTools: IMcpTool[] = [reportTool(), listTool(), reportAccountTool(), listAccountsTool()];
