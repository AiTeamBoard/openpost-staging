import { AgentTaskModel } from "../../models/AgentTask.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { statsOfVariants, type PostStatDTO } from "../../services/stats.js";
import { statsBoard } from "../../services/statsBoard.js";
import { notFound, type VariantDTO } from "../../services/workflow/contracts.js";
import { authed, id, services, type Resolver, type V2Context } from "./context.js";

/**
 * Statistics of published posts for the UI: the measurements of a variant and «collect them now» (a collect_stats
 * task for an agent). MCP has openpost.stats.* (mcp/tools/stats.ts).
 */

export const STATS_SDL = /* GraphQL */ `
"What the platform showed for a published post at one moment. Numbers are totals then; null: it does not show that one."
type PostStat {
  id: ID!
  variantId: ID!
  taskId: ID
  measuredAt: String!
  "cabinet (the platform's statistics) | public (the open page) | api"
  source: String!
  url: String
  views: Int
  "Unique people reached."
  viewers: Int
  likes: Int
  comments: Int
  shares: Int
  saves: Int
  clicks: Int
  follows: Int
  avgWatchSec: Float
  "Platform-specific numbers by name."
  extra: JSON
  note: String
  authorName: String
}

extend type Variant {
  "Measurements of the published post, oldest first."
  stats: [PostStat!]!
  latestStat: PostStat
  "The collect_stats task that is waiting or running, if there is one."
  statsTaskId: ID
}

"Daily collection of post statistics in the project: each post every day of its first week, then on day 30 and 90."
type StatsSchedule {
  enabled: Boolean!
  "HH:MM in the project's timezone."
  time: String!
}

input StatsScheduleInput {
  enabled: Boolean!
  time: String
}

"A post's numbers at one moment. reach: views, where there are none — unique viewers."
type StatsPoint {
  "Calendar days after publication."
  day: Int!
  measuredAt: String!
  reach: Int
  likes: Int
  comments: Int
  shares: Int
  "likes + comments + shares + saves."
  engagement: Int
}

type StatsBoardRow {
  variantId: ID!
  publicationId: ID!
  title: String!
  accountId: ID
  accountName: String
  socialNetwork: String
  url: String
  publishedAt: String!
  ageDays: Int!
  now: StatsPoint
  day1: StatsPoint
  day7: StatsPoint
  day30: StatsPoint
  day90: StatsPoint
}

extend type Query {
  "The project's published posts with their numbers at the same ages, newest first: which did better."
  statsBoard(projectId: ID!): [StatsBoardRow!]!
}

extend type Mutation {
  "Ask an agent to read this published post's statistics now."
  collectVariantStats(variantId: ID!): Task!
}
`;

/** One query per variant and request: `stats` and `latestStat` share it. */
function statsOf(context: V2Context, variantId: string): Promise<PostStatDTO[]> {
  const ctx = context as V2Context & { __openpostV2Stats?: Map<string, Promise<PostStatDTO[]>> };
  const cache = (ctx.__openpostV2Stats ??= new Map());
  let found = cache.get(variantId);
  if (!found) {
    found = statsOfVariants([variantId]).then((byVariant) => byVariant.get(variantId) ?? []);
    cache.set(variantId, found);
  }
  return found;
}

export const statsVariantTypes: Record<string, Resolver> = {
  stats: authed((_actor, _args, v: VariantDTO, context) => statsOf(context, v.id)),
  latestStat: authed(async (_actor, _args, v: VariantDTO, context) => (await statsOf(context, v.id)).at(-1) ?? null),
  statsTaskId: authed(async (_actor, _args, v: VariantDTO) => {
    if (v.status !== "published") return null;
    const task = await AgentTaskModel.findOne({
      attributes: ["id"],
      where: { variantId: v.id, type: "collect_stats", status: ["pending", "claimed"] },
    });
    return task ? String(task.id) : null;
  }),
};

export const statsQueries: Record<string, Resolver> = {
  statsBoard: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const project = await ProjectModel.findByPk(projectId, { attributes: ["id", "timezone"] });
    if (!project) throw notFound("Project");
    return statsBoard(projectId, project.timezone || "UTC");
  }),
};

export const statsMutations: Record<string, Resolver> = {
  collectVariantStats: authed(async (actor, args) => {
    const variantId = id(args.variantId, "variantId");
    const variant = await PostVariantModel.findByPk(variantId, { attributes: ["id", "publicationId"] });
    const publication = variant && (await PublicationModel.findByPk(variant.publicationId, { attributes: ["id", "projectId"] }));
    if (!publication) throw notFound("Variant");
    // createTask checks the access and that the post is published, and refuses a second open task
    return services().workflow.createTask(actor, { projectId: String(publication.projectId), type: "collect_stats", title: "", variantId });
  }),
};
