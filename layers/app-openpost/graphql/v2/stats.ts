import { AgentTaskModel } from "../../models/AgentTask.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { statsOfVariants, type PostStatDTO } from "../../services/stats.js";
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
