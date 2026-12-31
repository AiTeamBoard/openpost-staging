import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AudienceModel } from "../models/Audience.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { RubricModel } from "../models/Rubric.js";
import { daysSince } from "./statsSchedule.js";
import { statsOfVariants, type PostStatDTO } from "./stats.js";

/**
 * Published posts of a project side by side, to see which did better. Numbers only compare at the same age, so each
 * post gives what it had on day 1, 7, 30, 90 after publication, and what it has now — plus rubric, audience, format
 * and sparkline series so the dashboard can aggregate across every dimension without N+1 queries.
 */

/** A post's numbers at one moment. `reach`: views; where the platform shows none, unique viewers. */
export type StatsPoint = {
  day: number;
  measuredAt: string;
  reach: number | null;
  views: number | null;
  viewers: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  follows: number | null;
  avgWatchSec: number | null;
  /** likes + comments + shares + saves; null when the platform showed none of them. */
  engagement: number | null;
  source: string;
  note: string | null;
};

export type StatsSparkPoint = {
  day: number;
  reach: number;
};

export type StatsBoardRow = {
  variantId: string;
  publicationId: string;
  title: string;
  rubricId: string | null;
  rubricName: string | null;
  rubricColor: string | null;
  postTypeName: string | null;
  planId: string | null;
  planName: string | null;
  accountId: string | null;
  accountName: string | null;
  accountCategory: string | null;
  accountIsActive: boolean;
  socialNetwork: string | null;
  audienceId: string | null;
  audienceName: string | null;
  language: string | null;
  format: string;
  url: string | null;
  publishedAt: string;
  ageDays: number;
  now: StatsPoint | null;
  day1: StatsPoint | null;
  day7: StatsPoint | null;
  day30: StatsPoint | null;
  day90: StatsPoint | null;
  sparkline: StatsSparkPoint[];
};

export type StatsBoardOptions = {
  from?: string | null;
  to?: string | null;
  limit?: number;
};

export type StatsBoardMeta = {
  rows: StatsBoardRow[];
  total: number;
  truncated: boolean;
};

/** Days after publication whose measurement stands for «day N». */
export const AGES = {
  day1: { at: 1, from: 0, to: 1 },
  day7: { at: 7, from: 6, to: 8 },
  day30: { at: 30, from: 28, to: 37 },
  day90: { at: 90, from: 85, to: 104 },
} as const;

const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 5000;

export function statsPoint(stat: PostStatDTO, day: number): StatsPoint | null {
  const actions = [stat.likes, stat.comments, stat.shares, stat.saves].filter((v): v is number => v !== null);
  const reach = stat.views ?? stat.viewers;
  const hasAny =
    reach !== null ||
    actions.length > 0 ||
    stat.clicks !== null ||
    stat.follows !== null ||
    stat.avgWatchSec !== null;
  if (!hasAny) return null;
  return {
    day,
    measuredAt: stat.measuredAt,
    reach,
    views: stat.views,
    viewers: stat.viewers,
    likes: stat.likes,
    comments: stat.comments,
    shares: stat.shares,
    saves: stat.saves,
    clicks: stat.clicks,
    follows: stat.follows,
    avgWatchSec: stat.avgWatchSec,
    engagement: actions.length ? actions.reduce((a, b) => a + b, 0) : null,
    source: stat.source,
    note: stat.note,
  };
}

/** The point closest to day `at` within [from, to] (the later one of two equally close); one with reach is preferred. */
export function pointAt(points: StatsPoint[], age: { at: number; from: number; to: number }): StatsPoint | null {
  const inRange = points.filter((p) => p.day >= age.from && p.day <= age.to);
  const withReach = inRange.filter((p) => p.reach !== null);
  let best: StatsPoint | null = null;
  for (const point of withReach.length ? withReach : inRange) {
    if (!best || Math.abs(point.day - age.at) <= Math.abs(best.day - age.at)) best = point;
  }
  return best;
}

/** Published posts with metadata and truncation flag. The caller has already checked access to the project. */
export async function statsBoardWithMeta(
  projectId: string,
  timezone: string,
  opts: StatsBoardOptions = {},
  at: Date = new Date(),
): Promise<StatsBoardMeta> {
  const publications = await PublicationModel.findAll({
    attributes: ["id", "name", "rubricId", "planId", "formatPlan"],
    where: { projectId },
  });
  if (!publications.length) return { rows: [], total: 0, truncated: false };
  const pubById = new Map(publications.map((p) => [String(p.id), p]));

  const publishedAtWhere: Record<symbol, unknown> = { [Op.ne]: null };
  if (opts.from) {
    const d = new Date(opts.from);
    if (!Number.isNaN(d.getTime())) publishedAtWhere[Op.gte] = d;
  }
  if (opts.to) {
    const d = new Date(opts.to);
    if (!Number.isNaN(d.getTime())) publishedAtWhere[Op.lte] = d;
  }

  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const where = {
    publicationId: { [Op.in]: publications.map((p) => p.id) },
    status: "published",
    publishedAt: publishedAtWhere,
  };
  const { rows: variants, count: total } = await PostVariantModel.findAndCountAll({
    attributes: ["id", "publicationId", "accountId", "format", "externalUrl", "publishedAt"],
    where,
    order: [["publishedAt", "DESC"], ["id", "DESC"]],
    limit,
  });

  const [accounts, topics, audiences, plans, stats] = await Promise.all([
    AccountModel.findAll({
      attributes: ["id", "name", "socialNetwork", "category", "isActive", "audienceId", "language"],
      where: { projectId },
    }),
    RubricModel.findAll({ attributes: ["id", "name", "color"], where: { projectId } }),
    AudienceModel.findAll({ attributes: ["id", "name", "language"], where: { projectId } }),
    ContentPlanModel.findAll({ attributes: ["id", "name"], where: { projectId } }),
    statsOfVariants(variants.map((v) => String(v.id))),
  ]);

  const byAccount = new Map(accounts.map((a) => [String(a.id), a]));
  const byTopic = new Map(topics.map((t) => [String(t.id), t]));
  const byAudience = new Map(audiences.map((a) => [String(a.id), a]));
  const byPlan = new Map(plans.map((p) => [String(p.id), p]));

  const rows: StatsBoardRow[] = variants.map((v) => {
    const pub = pubById.get(String(v.publicationId));
    const rubric = pub?.rubricId == null ? null : byTopic.get(String(pub.rubricId)) ?? null;
    const plan = pub?.planId == null ? null : byPlan.get(String(pub.planId)) ?? null;
    const formatPlan = typeof pub?.formatPlan === "string"
      ? (JSON.parse(pub.formatPlan) as { name?: string } | null)
      : (pub?.formatPlan as { name?: string } | null | undefined);
    const account = v.accountId == null ? null : byAccount.get(String(v.accountId)) ?? null;
    const audience = account?.audienceId == null ? null : byAudience.get(String(account.audienceId)) ?? null;

    // oldest first, so the last one is the current state
    const points = (stats.get(String(v.id)) ?? []).flatMap((s) => statsPoint(s, daysSince(v.publishedAt!, s.measuredAt, timezone)) ?? []);
    const byDay = new Map<number, number>();
    for (const p of points) {
      if (p.reach !== null) byDay.set(Math.max(p.day, 0), p.reach);
    }
    const sparkline: StatsSparkPoint[] = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, reach]) => ({ day, reach }));

    return {
      variantId: String(v.id),
      publicationId: String(v.publicationId),
      title: pub?.name ?? "Пост",
      rubricId: rubric ? String(rubric.id) : null,
      rubricName: rubric?.name ?? null,
      rubricColor: rubric?.color ?? null,
      postTypeName: formatPlan?.name ?? null,
      planId: plan ? String(plan.id) : null,
      planName: plan?.name ?? null,
      accountId: account ? String(account.id) : null,
      accountName: account?.name ?? null,
      accountCategory: account?.category ?? null,
      accountIsActive: account ? account.isActive !== false : false,
      socialNetwork: account?.socialNetwork ?? null,
      audienceId: audience ? String(audience.id) : null,
      audienceName: audience?.name ?? null,
      language: account?.language ?? audience?.language ?? null,
      format: v.format || "post",
      url: v.externalUrl ?? null,
      publishedAt: new Date(v.publishedAt!).toISOString(),
      ageDays: Math.max(daysSince(v.publishedAt!, at, timezone), 0),
      now: points.filter((p) => p.reach !== null).at(-1) ?? points.at(-1) ?? null,
      day1: pointAt(points, AGES.day1),
      day7: pointAt(points, AGES.day7),
      day30: pointAt(points, AGES.day30),
      day90: pointAt(points, AGES.day90),
      sparkline,
    };
  });

  return { rows, total, truncated: total > variants.length };
}

/** Published posts, newest first. Backwards-compatible wrapper over statsBoardWithMeta. */
export async function statsBoard(projectId: string, timezone: string, at: Date = new Date()): Promise<StatsBoardRow[]> {
  return (await statsBoardWithMeta(projectId, timezone, {}, at)).rows;
}
