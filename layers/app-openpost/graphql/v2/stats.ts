import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AudienceModel } from "../../models/Audience.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { RubricModel } from "../../models/Rubric.js";
import { accountStatsOfAccounts, listAccountStats, type AccountStatDTO } from "../../services/accountStats.js";
import { collectAccountOf } from "../../services/statsBatch.js";
import { statsOfVariants, type PostStatDTO } from "../../services/stats.js";
import { statsBoardWithMeta } from "../../services/statsBoard.js";
import { notFound, type VariantDTO } from "../../services/workflow/contracts.js";
import { authed, id, optId, services, str, type Resolver, type V2Context } from "./context.js";
import { topicDTO } from "./mappers.js";

/**
 * Statistics of published posts and project accounts for the UI: measurements, overview dashboard payload,
 * and «collect them now» (`collect_stats` tasks for an agent). MCP has openpost.stats.* (mcp/tools/stats.ts).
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

"Channel/account-level measurement at one moment (subscribers, total views, period reach, extra counters)."
type AccountStat {
  id: ID!
  accountId: ID!
  taskId: ID
  measuredAt: String!
  source: String!
  url: String
  subscribers: Int
  postsCount: Int
  viewsTotal: Int
  reachPeriod: Int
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

extend type Account {
  latestStat: AccountStat
  stats(from: String, to: String, limit: Int): [AccountStat!]!
  statsTaskId: ID
}

"Daily collection of post & account statistics in the project."
type StatsSchedule {
  enabled: Boolean!
  "HH:MM in the project's timezone."
  time: String!
  includeAccounts: Boolean!
  "daily | weekly"
  accountFrequency: String!
}

input StatsScheduleInput {
  enabled: Boolean!
  time: String
  includeAccounts: Boolean
  accountFrequency: String
}

"A post's numbers at one moment. reach: views, where there are none — unique viewers."
type StatsPoint {
  "Calendar days after publication."
  day: Int!
  measuredAt: String!
  reach: Int
  views: Int
  viewers: Int
  likes: Int
  comments: Int
  shares: Int
  saves: Int
  clicks: Int
  follows: Int
  avgWatchSec: Float
  "likes + comments + shares + saves."
  engagement: Int
  source: String!
  note: String
}

type StatsSparkPoint {
  day: Int!
  reach: Int!
}

type StatsBoardRow {
  variantId: ID!
  publicationId: ID!
  title: String!
  rubricId: ID
  rubricName: String
  rubricColor: String
  postTypeName: String
  planId: ID
  planName: String
  accountId: ID
  accountName: String
  accountCategory: String
  accountIsActive: Boolean!
  socialNetwork: String
  audienceId: ID
  audienceName: String
  language: String
  format: String!
  url: String
  publishedAt: String!
  ageDays: Int!
  now: StatsPoint
  day1: StatsPoint
  day7: StatsPoint
  day30: StatsPoint
  day90: StatsPoint
  sparkline: [StatsSparkPoint!]!
}

type StatsAccountSummary {
  id: ID!
  name: String!
  socialNetwork: String!
  category: String!
  url: String
  isActive: Boolean!
  isOwn: Boolean!
  audienceId: ID
  audienceName: String
  language: String
  latestStat: AccountStat
  statsTaskId: ID
}

type StatsPlanRef {
  id: ID!
  name: String!
  topicId: ID
}

type StatsAudienceRef {
  id: ID!
  name: String!
  description: String
  language: String
  accountCount: Int!
}

type StatsOverview {
  rows: [StatsBoardRow!]!
  total: Int!
  truncated: Boolean!
  accounts: [StatsAccountSummary!]!
  accountStats: [AccountStat!]!
  topics: [Topic!]!
  audiences: [StatsAudienceRef!]!
  plans: [StatsPlanRef!]!
}

extend type Query {
  "The project's published posts with their numbers at the same ages, newest first: which did better."
  statsBoard(projectId: ID!, from: String, to: String): [StatsBoardRow!]!
  "Full dashboard snapshot: post rows, accounts, account stats history, topics, audiences, and plans."
  statsOverview(projectId: ID!, from: String, to: String): StatsOverview!
  "Account-level statistics history for a project (or one account), newest first."
  accountStats(projectId: ID!, accountId: ID, from: String, to: String): [AccountStat!]!
}

extend type Mutation {
  "Ask an agent to read this published post's statistics now."
  collectVariantStats(variantId: ID!): Task!
  "Ask an agent to read this account/channel's current metrics now."
  collectAccountStats(accountId: ID!): Task!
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

function accountStatsCache(context: V2Context, accountId: string): Promise<AccountStatDTO[]> {
  const ctx = context as V2Context & { __openpostV2AccountStats?: Map<string, Promise<AccountStatDTO[]>> };
  const cache = (ctx.__openpostV2AccountStats ??= new Map());
  let found = cache.get(accountId);
  if (!found) {
    found = accountStatsOfAccounts([accountId]).then((byAcc) => byAcc.get(accountId) ?? []);
    cache.set(accountId, found);
  }
  return found;
}

async function openAccountStatsTasks(projectId: string): Promise<Map<string, string>> {
  const tasks = await AgentTaskModel.findAll({
    attributes: ["id", "payload"],
    where: { projectId, type: "collect_stats", variantId: null, status: ["pending", "claimed"] },
  });
  const map = new Map<string, string>();
  for (const t of tasks) {
    const target = collectAccountOf(t.payload);
    if (target && !map.has(target.accountId)) map.set(target.accountId, String(t.id));
  }
  return map;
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

export const statsAccountTypes: Record<string, Resolver> = {
  latestStat: authed(async (_actor, _args, a: { id: string }, context) => (await accountStatsCache(context, a.id)).at(-1) ?? null),
  stats: authed(async (_actor, args, a: { id: string }) => {
    const map = await accountStatsOfAccounts([a.id], {
      from: str(args.from, "from", { nullable: true }) ?? null,
      to: str(args.to, "to", { nullable: true }) ?? null,
    });
    const rows = map.get(a.id) ?? [];
    const limit = args.limit == null ? rows.length : Math.max(1, Math.min(Number(args.limit) || rows.length, 500));
    return rows.slice(-limit);
  }),
  statsTaskId: authed(async (_actor, _args, a: { id: string; projectId: string }) => {
    const open = await openAccountStatsTasks(a.projectId);
    return open.get(a.id) ?? null;
  }),
};

export const statsQueries: Record<string, Resolver> = {
  statsBoard: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const project = await ProjectModel.findByPk(projectId, { attributes: ["id", "timezone"] });
    if (!project) throw notFound("Project");
    const meta = await statsBoardWithMeta(projectId, project.timezone || "UTC", {
      from: str(args.from, "from", { nullable: true }) ?? null,
      to: str(args.to, "to", { nullable: true }) ?? null,
    });
    return meta.rows;
  }),

  statsOverview: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const project = await ProjectModel.findByPk(projectId, { attributes: ["id", "timezone"] });
    if (!project) throw notFound("Project");
    const from = str(args.from, "from", { nullable: true }) ?? null;
    const to = str(args.to, "to", { nullable: true }) ?? null;

    const [board, accounts, topics, audiences, plans, openTasks] = await Promise.all([
      statsBoardWithMeta(projectId, project.timezone || "UTC", { from, to }),
      AccountModel.findAll({
        attributes: ["id", "name", "socialNetwork", "category", "url", "isActive", "isOwn", "audienceId", "language"],
        where: { projectId },
        order: [["isActive", "DESC"], ["name", "ASC"]],
      }),
      RubricModel.findAll({ where: { projectId }, order: [["name", "ASC"]] }),
      AudienceModel.findAll({ where: { projectId }, order: [["name", "ASC"]] }),
      ContentPlanModel.findAll({ attributes: ["id", "name", "topicId"], where: { projectId }, order: [["name", "ASC"]] }),
      openAccountStatsTasks(projectId),
    ]);

    const audienceMap = new Map(audiences.map((a) => [String(a.id), a]));
    const statsByAccount = await accountStatsOfAccounts(
      accounts.map((a) => String(a.id)),
      { from, to },
    );
    // Latest stat overall (not restricted by `from`), so subscriber KPIs stay accurate even on a narrow date filter.
    const latestMap = from || to
      ? await accountStatsOfAccounts(accounts.map((a) => String(a.id)))
      : statsByAccount;

    const accountStats: AccountStatDTO[] = [];
    for (const rows of statsByAccount.values()) accountStats.push(...rows);
    accountStats.sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));

    return {
      rows: board.rows,
      total: board.total,
      truncated: board.truncated,
      accounts: accounts.map((a) => {
        const aid = String(a.id);
        const audience = a.audienceId == null ? null : audienceMap.get(String(a.audienceId)) ?? null;
        return {
          id: aid,
          name: a.name,
          socialNetwork: a.socialNetwork,
          category: a.category,
          url: a.url ?? null,
          isActive: a.isActive !== false,
          isOwn: a.isOwn !== false,
          audienceId: audience ? String(audience.id) : null,
          audienceName: audience?.name ?? null,
          language: a.language ?? audience?.language ?? null,
          latestStat: (latestMap.get(aid) ?? []).at(-1) ?? null,
          statsTaskId: openTasks.get(aid) ?? null,
        };
      }),
      accountStats,
      topics: topics.map(topicDTO),
      audiences: audiences.map((a) => ({
        id: String(a.id),
        name: a.name,
        description: a.description ?? null,
        language: a.language ?? null,
        accountCount: accounts.filter((acc) => acc.audienceId != null && String(acc.audienceId) === String(a.id)).length,
      })),
      plans: plans.map((p) => ({
        id: String(p.id),
        name: p.name,
        topicId: p.topicId == null ? null : String(p.topicId),
      })),
    };
  }),

  accountStats: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    const accountId = optId(args.accountId, "accountId") ?? null;
    const from = str(args.from, "from", { nullable: true }) ?? null;
    const to = str(args.to, "to", { nullable: true }) ?? null;
    const res = await listAccountStats(actor, { projectId, accountId, from, to, limit: 2000 });
    return res.items;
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

  collectAccountStats: authed(async (actor, args) => {
    const accountId = id(args.accountId, "accountId");
    const account = await AccountModel.findByPk(accountId, { attributes: ["id", "projectId", "name", "url"] });
    if (!account) throw notFound("Account");
    const projectId = String(account.projectId);
    return services().workflow.createTask(actor, {
      projectId,
      type: "collect_stats",
      title: "",
      accountIds: [accountId],
      payload: { trigger: "human", collectAccount: true, accountId, ...(account.url ? { url: account.url } : {}) },
    });
  }),
};
