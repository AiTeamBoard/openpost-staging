import { Op, type Transaction } from "sequelize";
import { AccountStatModel } from "../models/AccountStat.js";
import { PostStatModel } from "../models/PostStat.js";
import { PostVariantModel } from "../models/PostVariant.js";

/**
 * A scheduled or account-level collect_stats task has no `variantId`:
 *  - posts to measure live in `payload.posts` (services/statsSchedule.ts),
 *  - account metrics (subscribers, …) are requested with `payload.collectAccount: true` and `payload.accountId`.
 * A single-post button task has `variantId`.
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

export function collectAccountOf(payload: unknown): { accountId: string; url: string | null } | null {
  const value = typeof payload === "string" ? (JSON.parse(payload) as unknown) : payload;
  const obj = value as { collectAccount?: unknown; accountId?: unknown; url?: unknown } | null;
  if (obj?.collectAccount !== true || typeof obj.accountId !== "string" || !obj.accountId) return null;
  return { accountId: obj.accountId, url: typeof obj.url === "string" ? obj.url : null };
}

/** Posts and account progress of a `variantId = null` collect_stats task. */
export async function scheduledProgress(taskId: string, payload: unknown, transaction?: Transaction) {
  const posts = scheduledPostsOf(payload);
  const alive = new Set<string>();
  const reported = new Set<string>();
  if (posts.length) {
    const published = await PostVariantModel.findAll({
      attributes: ["id"],
      where: { id: { [Op.in]: posts.map((p) => p.variantId) }, status: "published" },
      transaction,
    });
    const reports = await PostStatModel.findAll({ attributes: ["variantId"], where: { taskId }, transaction });
    for (const v of published) alive.add(String(v.id));
    for (const r of reports) reported.add(String(r.variantId));
  }
  const accountTarget = collectAccountOf(payload);
  const collectAccount = accountTarget !== null;
  const accountReported = accountTarget
    ? (await AccountStatModel.count({ where: { taskId, accountId: accountTarget.accountId }, transaction })) > 0
    : false;
  return {
    published: alive.size,
    reported: reported.size,
    left: posts.filter((p) => alive.has(p.variantId) && !reported.has(p.variantId)),
    collectAccount,
    accountReported,
    accountLeft: collectAccount && !accountReported,
  };
}
