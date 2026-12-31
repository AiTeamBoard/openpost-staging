import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { daysSince } from "./statsSchedule.js";
import { statsOfVariants, type PostStatDTO } from "./stats.js";

/**
 * Published posts of a project side by side, to see which did better. Numbers only compare at the same age, so each
 * post gives what it had on day 1, 7, 30, 90 after publication, and what it has now.
 */

/** A post's numbers at one moment. `reach`: views; where the platform shows none, unique viewers. */
export type StatsPoint = {
  day: number;
  measuredAt: string;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  /** likes + comments + shares + saves; null when the platform showed none of them. */
  engagement: number | null;
};

export type StatsBoardRow = {
  variantId: string;
  publicationId: string;
  title: string;
  accountId: string | null;
  accountName: string | null;
  socialNetwork: string | null;
  url: string | null;
  publishedAt: string;
  ageDays: number;
  now: StatsPoint | null;
  day1: StatsPoint | null;
  day7: StatsPoint | null;
  day30: StatsPoint | null;
  day90: StatsPoint | null;
};

/** Days after publication whose measurement stands for «day N». */
export const AGES = {
  day1: { at: 1, from: 0, to: 1 },
  day7: { at: 7, from: 6, to: 8 },
  day30: { at: 30, from: 28, to: 37 },
  day90: { at: 90, from: 85, to: 104 },
} as const;

const LIMIT = 500;

export function statsPoint(stat: PostStatDTO, day: number): StatsPoint | null {
  const actions = [stat.likes, stat.comments, stat.shares, stat.saves].filter((v): v is number => v !== null);
  const reach = stat.views ?? stat.viewers;
  if (reach === null && !actions.length) return null;
  return {
    day,
    measuredAt: stat.measuredAt,
    reach,
    likes: stat.likes,
    comments: stat.comments,
    shares: stat.shares,
    engagement: actions.length ? actions.reduce((a, b) => a + b, 0) : null,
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

/** Published posts, newest first. The caller has already checked access to the project. */
export async function statsBoard(projectId: string, timezone: string, at: Date = new Date()): Promise<StatsBoardRow[]> {
  const publications = await PublicationModel.findAll({ attributes: ["id", "name"], where: { projectId } });
  if (!publications.length) return [];
  const names = new Map(publications.map((p) => [String(p.id), p.name]));
  const variants = await PostVariantModel.findAll({
    attributes: ["id", "publicationId", "accountId", "externalUrl", "publishedAt"],
    where: { publicationId: { [Op.in]: publications.map((p) => p.id) }, status: "published", publishedAt: { [Op.ne]: null } },
    order: [["publishedAt", "DESC"], ["id", "DESC"]],
    limit: LIMIT,
  });
  const accounts = await AccountModel.findAll({ attributes: ["id", "name", "socialNetwork"], where: { projectId } });
  const byAccount = new Map(accounts.map((a) => [String(a.id), a]));
  const stats = await statsOfVariants(variants.map((v) => String(v.id)));

  return variants.map((v) => {
    const account = v.accountId == null ? null : byAccount.get(String(v.accountId));
    // oldest first, so the last one is the current state
    const points = (stats.get(String(v.id)) ?? []).flatMap((s) => statsPoint(s, daysSince(v.publishedAt!, s.measuredAt, timezone)) ?? []);
    return {
      variantId: String(v.id),
      publicationId: String(v.publicationId),
      title: names.get(String(v.publicationId)) ?? "Пост",
      accountId: account ? String(account.id) : null,
      accountName: account?.name ?? null,
      socialNetwork: account?.socialNetwork ?? null,
      url: v.externalUrl ?? null,
      publishedAt: new Date(v.publishedAt!).toISOString(),
      ageDays: Math.max(daysSince(v.publishedAt!, at, timezone), 0),
      now: points.filter((p) => p.reach !== null).at(-1) ?? points.at(-1) ?? null,
      day1: pointAt(points, AGES.day1),
      day7: pointAt(points, AGES.day7),
      day30: pointAt(points, AGES.day30),
      day90: pointAt(points, AGES.day90),
    };
  });
}
