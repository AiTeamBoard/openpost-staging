import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AccountStatModel } from "../models/AccountStat.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { ProjectModel } from "../models/Project.js";
import { PublicationModel } from "../models/Publication.js";
import { collectAccountOf, scheduledPostsOf, type ScheduledPost } from "./statsBatch.js";
import { statsOfVariants, STAT_COUNTS, type PostStatDTO } from "./stats.js";
import type { SystemActor, WorkflowService } from "./workflow/contracts.js";

/**
 * Scheduled collection of post & account statistics, switched on per project (`project.settings.stats`):
 * every post is measured each day of its first week after publication, then on day 30 and day 90; active accounts
 * with a URL also get subscriber/channel metrics collected (`includeAccounts`, daily or weekly).
 * Once a day, at the project's time, one collect_stats task per platform is created; yesterday's untaken tasks are cancelled.
 */

export const DAILY_DAYS = 7;
/** Later collections: from `day`, retried daily for `window` days until a measurement with numbers exists. */
export const LATE_DAYS = [
  { day: 30, window: 7 },
  { day: 90, window: 14 },
] as const;
export const POSTS_PER_TASK = 15;
export const DEFAULT_TIME = "10:00";
export const ACCOUNT_FREQUENCIES = ["daily", "weekly"] as const;
export type AccountStatsFrequency = (typeof ACCOUNT_FREQUENCIES)[number];

const DAY_MS = 86_400_000;
const SYSTEM: SystemActor = { type: "system" };
type Log = Pick<Console, "info" | "warn" | "error">;

export type StatsSchedule = {
  enabled: boolean;
  time: string;
  lastRun: string | null;
  includeAccounts: boolean;
  accountFrequency: AccountStatsFrequency;
};

export const isScheduleTime = (value: unknown): value is string =>
  typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export const isAccountFrequency = (value: unknown): value is AccountStatsFrequency =>
  typeof value === "string" && (ACCOUNT_FREQUENCIES as readonly string[]).includes(value);

export function statsScheduleOf(settings: unknown): StatsSchedule {
  const value = typeof settings === "string" ? (JSON.parse(settings) as unknown) : settings;
  const stats = (value as { stats?: Partial<StatsSchedule> } | null)?.stats;
  return {
    enabled: stats?.enabled === true,
    time: isScheduleTime(stats?.time) ? stats.time : DEFAULT_TIME,
    lastRun: typeof stats?.lastRun === "string" ? stats.lastRun : null,
    includeAccounts: stats?.includeAccounts !== false,
    accountFrequency: isAccountFrequency(stats?.accountFrequency) ? stats.accountFrequency : "daily",
  };
}

/** Calendar date (YYYY-MM-DD) and clock (HH:MM) in a timezone. */
export function localParts(date: Date, timezone: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** Calendar days after publication (0 = the same day), in the project's timezone. */
export function daysSince(publishedAt: Date | string, at: Date | string, timezone: string): number {
  const from = localParts(new Date(publishedAt), timezone).day;
  const to = localParts(new Date(at), timezone).day;
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

export const hasNumbers = (stat: PostStatDTO) => STAT_COUNTS.some((k) => stat[k] !== null) || stat.avgWatchSec !== null || stat.extra !== null;

/**
 * Which collection a post of this age is due for (1–7, 30 or 90), or null. `measured`: the measurements it has,
 * by day after publication. A day of the first week counts as done with any report; 30 and 90 need numbers.
 */
export function dueDay(age: number, measured: Array<{ day: number; numbers: boolean }>): number | null {
  if (age >= 1 && age <= DAILY_DAYS) return measured.some((m) => m.day === age) ? null : age;
  for (const late of LATE_DAYS) {
    if (age >= late.day && age < late.day + late.window) {
      return measured.some((m) => m.day >= late.day && m.numbers) ? null : late.day;
    }
  }
  return null;
}

/** Marks today as done for the project; false if another instance (or an earlier tick) already has. */
async function claimDay(projectId: string, day: string): Promise<boolean> {
  return ProjectModel.sequelize!.transaction(async (t) => {
    const project = await ProjectModel.findByPk(projectId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!project) return false;
    const schedule = statsScheduleOf(project.settings);
    if (!schedule.enabled || schedule.lastRun === day) return false;
    await project.update({ settings: { ...(project.settings ?? {}), stats: { ...schedule, lastRun: day } } }, { transaction: t });
    return true;
  });
}

function postsWord(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return "постов";
  return ones === 1 ? "пост" : ones >= 2 && ones <= 4 ? "поста" : "постов";
}

function instructionsOf(account: string, accountId: string, accountUrl: string | null, posts: ScheduledPost[], collectAccount: boolean): string {
  const accountLine = collectAccount
    ? `Также снимите текущие показатели самой площадки (${accountUrl ?? account}: подписчики/участники, всего публикаций, суммарные просмотры канала и доп. счётчики в extra) и отправьте openpost.stats.reportAccount с taskId этого задания и accountId ${accountId}. Если цифр нет — отправьте отчёт с note (почему).`
    : "";
  if (!posts.length) {
    return (
      `Сбор статистики площадки по расписанию: «${account}» (${accountUrl ?? "без ссылки"}). ` +
      `${accountLine} На площадке ничего не меняйте и не отвечайте.`
    );
  }
  return (
    `Сбор статистики по расписанию, площадка «${account}». Пройдите по постам ниже, на каждом снимите цифры, которые ` +
    "показывает площадка (кабинет, а без него — открытая страница), и отправьте openpost.stats.report с taskId этого " +
    "задания и variantId поста — по отчёту на пост. " +
    (accountLine ? `${accountLine} ` : "") +
    "Задание закроется само после последнего отчёта. Пост не открывается или цифр нет — всё равно отправьте отчёт по " +
    "нему с note (почему). На площадке ничего не меняйте и не отвечайте.\n\n" +
    posts.map((p, i) => `${i + 1}. ${p.title} — ${p.url} (variantId ${p.variantId}, день ${p.day})`).join("\n")
  );
}

type AccountPlan = { accountId: string; account: string; url: string | null; posts: ScheduledPost[]; collectAccount: boolean };

/** The posts and accounts of a project that are due now, by account. */
async function dueByAccount(projectId: string, timezone: string, at: Date, schedule: StatsSchedule): Promise<AccountPlan[]> {
  const accounts = await AccountModel.findAll({
    attributes: ["id", "name", "url", "category", "isOwn"],
    where: { projectId, isActive: true },
    order: [["id", "ASC"]],
  });
  if (!accounts.length) return [];

  const publications = await PublicationModel.findAll({ attributes: ["id", "name"], where: { projectId } });
  const names = new Map(publications.map((p) => [String(p.id), p.name]));
  const last = LATE_DAYS[LATE_DAYS.length - 1];
  const variants = publications.length
    ? await PostVariantModel.findAll({
        attributes: ["id", "publicationId", "accountId", "externalUrl", "publishedAt"],
        where: {
          publicationId: { [Op.in]: publications.map((p) => p.id) },
          accountId: { [Op.in]: accounts.map((a) => a.id) },
          status: "published",
          externalUrl: { [Op.ne]: null },
          publishedAt: { [Op.ne]: null, [Op.gte]: new Date(at.getTime() - (last.day + last.window + 2) * DAY_MS) },
        },
        order: [["publishedAt", "ASC"], ["id", "ASC"]],
      })
    : [];

  // Items somebody is measuring right now are left to them.
  const open = await AgentTaskModel.findAll({
    attributes: ["variantId", "payload"],
    where: { projectId, type: "collect_stats", status: ["pending", "claimed"] },
  });
  const busyVariants = new Set(open.flatMap((t) => (t.variantId ? [String(t.variantId)] : scheduledPostsOf(t.payload).map((p) => p.variantId))));
  const busyAccounts = new Set(
    open.flatMap((t) => {
      const target = t.variantId == null ? collectAccountOf(t.payload) : null;
      return target ? [target.accountId] : [];
    }),
  );

  const stats = variants.length ? await statsOfVariants(variants.map((v) => String(v.id))) : new Map<string, PostStatDTO[]>();
  const postsByAccount = new Map<string, ScheduledPost[]>();
  for (const v of variants) {
    const id = String(v.id);
    if (busyVariants.has(id) || !v.externalUrl || !v.publishedAt) continue;
    const measured = (stats.get(id) ?? []).map((s) => ({ day: daysSince(v.publishedAt!, s.measuredAt, timezone), numbers: hasNumbers(s) }));
    const day = dueDay(daysSince(v.publishedAt, at, timezone), measured);
    if (day === null) continue;
    const post = {
      variantId: id,
      url: v.externalUrl,
      title: names.get(String(v.publicationId)) ?? "Пост",
      publishedAt: new Date(v.publishedAt).toISOString(),
      day,
    };
    const accountId = String(v.accountId);
    postsByAccount.set(accountId, [...(postsByAccount.get(accountId) ?? []), post]);
  }

  // Last account measurement per account (only when account collection is enabled).
  const lastAccountMeasured = new Map<string, Date>();
  if (schedule.includeAccounts) {
    const accountRows = await AccountStatModel.findAll({
      attributes: ["accountId", "measuredAt"],
      where: { accountId: { [Op.in]: accounts.map((a) => a.id) } },
      order: [["measuredAt", "ASC"]],
    });
    for (const r of accountRows) lastAccountMeasured.set(String(r.accountId), new Date(r.measuredAt));
  }
  const minGapDays = schedule.accountFrequency === "weekly" ? 7 : 1;

  const plans: AccountPlan[] = [];
  for (const a of accounts) {
    const accountId = String(a.id);
    const url = a.url?.trim() || null;
    const posts = postsByAccount.get(accountId) ?? [];
    const lastMeasured = lastAccountMeasured.get(accountId) ?? null;
    const accountStale = !lastMeasured || daysSince(lastMeasured, at, timezone) >= minGapDays;
    // Collect account metrics only for active accounts with a URL, avoiding placeholder/empty accounts.
    // Someone else's community: only our posts there are measured, not the place itself.
    const eligibleForAccount = schedule.includeAccounts && a.isOwn && !!url && !busyAccounts.has(accountId) && accountStale;
    const wantsStandalone = eligibleForAccount && (a.category === "social" || a.category === "blog" || lastMeasured !== null);
    const collectAccount = eligibleForAccount && (posts.length > 0 || wantsStandalone);
    if (posts.length || collectAccount) {
      plans.push({ accountId, account: a.name, url, posts, collectAccount });
    }
  }
  return plans;
}

/** Today's tasks of one project. Returns how many were made. */
async function collectProject(workflow: WorkflowService, project: ProjectModel, today: string, at: Date, schedule: StatsSchedule, log: Log): Promise<number> {
  const projectId = String(project.id);
  const timezone = project.timezone || "UTC";
  // Only replace previous scheduled untaken tasks; keep human-triggered account tasks intact.
  const untaken = await AgentTaskModel.findAll({
    attributes: ["id", "payload"],
    where: { projectId, type: "collect_stats", status: "pending", variantId: null },
  });
  for (const task of untaken) {
    const trigger = (task.payload as { trigger?: unknown } | null)?.trigger;
    if (trigger !== "human") await workflow.cancelTask(SYSTEM, String(task.id));
  }

  let created = 0;
  const dayLabel = `${today.slice(8, 10)}.${today.slice(5, 7)}`;
  for (const plan of await dueByAccount(projectId, timezone, at, schedule)) {
    const { accountId, account, url, posts, collectAccount } = plan;
    if (!posts.length && collectAccount) {
      try {
        await workflow.createTask(SYSTEM, {
          projectId,
          type: "collect_stats",
          title: `Сбор статистики канала: ${account}, ${dayLabel}`.slice(0, 255),
          instructions: instructionsOf(account, accountId, url, [], true),
          accountIds: [accountId],
          payload: { trigger: "schedule", date: today, posts: [], collectAccount: true, accountId, ...(url ? { url } : {}) },
        });
        created += 1;
      } catch (e) {
        log.error(`[scheduler] account statistics of ${accountId}: ${(e as Error).message}`);
      }
      continue;
    }
    for (let i = 0; i < posts.length; i += POSTS_PER_TASK) {
      const chunk = posts.slice(i, i + POSTS_PER_TASK);
      const withAccount = i === 0 && collectAccount;
      try {
        await workflow.createTask(SYSTEM, {
          projectId,
          type: "collect_stats",
          title: `Сбор статистики: ${account} — ${chunk.length} ${postsWord(chunk.length)}, ${dayLabel}`.slice(0, 255),
          instructions: instructionsOf(account, accountId, url, chunk, withAccount),
          accountIds: [accountId],
          payload: {
            trigger: "schedule",
            date: today,
            posts: chunk,
            ...(withAccount ? { collectAccount: true, accountId, ...(url ? { url } : {}) } : {}),
          },
        });
        created += 1;
      } catch (e) {
        log.error(`[scheduler] statistics of account ${accountId}: ${(e as Error).message}`);
      }
    }
  }
  return created;
}

/** One pass of the scheduler: the projects whose daily time has come. Returns how many tasks were made. */
export async function runStatsSchedule(workflow: WorkflowService, at: Date, log: Log = console): Promise<number> {
  let created = 0;
  const projects = await ProjectModel.findAll({ attributes: ["id", "timezone", "settings"], order: [["id", "ASC"]] });
  for (const project of projects) {
    try {
      const schedule = statsScheduleOf(project.settings);
      if (!schedule.enabled) continue;
      const local = localParts(at, project.timezone || "UTC");
      if (schedule.lastRun === local.day || local.time < schedule.time) continue;
      if (!(await claimDay(String(project.id), local.day))) continue;
      created += await collectProject(workflow, project, local.day, at, schedule, log);
    } catch (e) {
      log.error(`[scheduler] statistics of project ${project.id} failed:`, e);
    }
  }
  return created;
}
