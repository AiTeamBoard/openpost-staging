import type { IMcpTool } from "@nodeknit/app-mcp";
import { STAT_COUNTS, STAT_LIMITS, STAT_SOURCES, listPostStats, reportPostStats, type StatCount } from "../../services/stats.js";
import { defineTool, idSchema, int, pagingSchema, uuid } from "../util.js";

/** Statistics of published posts. services/stats.ts. */

const GROUP = "openpost.stats";
const GROUP_DESCRIPTION =
  "Statistics of published posts: what the platform shows for one post (views, reach, reactions, comments, shares, " +
  "saves, clicks, watch time). Every report is kept as a measurement; numbers are totals at that moment. A number the " +
  "platform does not show is left out — never write 0 for «unknown».";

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

function reportTool(): IMcpTool {
  return defineTool({
    name: "openpost.stats.report",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Record the statistics of a published post. With `taskId` (your claimed collect_stats task) the task is completed. " +
      "A scheduled task lists several posts (payload.posts): report each with `taskId` and its `variantId`; the answer's " +
      "`postsLeft` says how many remain, the last report completes the task. Without a task give `variantId`. Only what the platform shows; if it shows no numbers, say why in `note`. " +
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

export const statsTools: IMcpTool[] = [reportTool(), listTool()];
