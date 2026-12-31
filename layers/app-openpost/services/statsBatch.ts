import { Op, type Transaction } from "sequelize";
import { PostStatModel } from "../models/PostStat.js";
import { PostVariantModel } from "../models/PostVariant.js";

/**
 * A scheduled collect_stats task covers several posts of one platform: it has no `variantId`, the posts are listed
 * in `payload.posts` (services/statsSchedule.ts). The button's task is about one post and has `variantId`.
 */
export type ScheduledPost = {
  variantId: string;
  url: string;
  title: string;
  publishedAt: string;
  /** Which collection this is: the day after publication (1–7), 30 or 90. */
  day: number;
};

export function scheduledPostsOf(payload: unknown): ScheduledPost[] {
  const value = typeof payload === "string" ? (JSON.parse(payload) as unknown) : payload;
  const posts = (value as { posts?: unknown } | null)?.posts;
  if (!Array.isArray(posts)) return [];
  return posts.filter((p): p is ScheduledPost => !!p && typeof (p as ScheduledPost).variantId === "string");
}

/** Posts of the task that are still published and have no report from it yet, and how many are still published. */
export async function scheduledProgress(taskId: string, payload: unknown, transaction?: Transaction) {
  const posts = scheduledPostsOf(payload);
  const published = await PostVariantModel.findAll({
    attributes: ["id"],
    where: { id: { [Op.in]: posts.map((p) => p.variantId) }, status: "published" },
    transaction,
  });
  const reports = await PostStatModel.findAll({ attributes: ["variantId"], where: { taskId }, transaction });
  const alive = new Set(published.map((v) => String(v.id)));
  const reported = new Set(reports.map((r) => String(r.variantId)));
  return {
    published: alive.size,
    reported: reported.size,
    left: posts.filter((p) => alive.has(p.variantId) && !reported.has(p.variantId)),
  };
}
