import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { ProjectModel } from "../models/Project.js";
import { PublicationModel } from "../models/Publication.js";
import { scheduledPostsOf, type ScheduledPost } from "./statsBatch.js";
import { statsOfVariants, STAT_COUNTS, type PostStatDTO } from "./stats.js";
import type { SystemActor, WorkflowService } from "./workflow/contracts.js";

/**
 * Scheduled collection of post statistics, switched on per project (`project.settings.stats`): every post is measured
 * each day of its first week after publication, then on day 30 and day 90. Once a day, at the project's time, one
 * collect_stats task per platform is made with the posts that are due; yesterday's tasks nobody took are cancelled.
 */

export const DAILY_DAYS = 7;
/** Later collections: from `day`, retried daily for `window` days until a measurement with numbers exists. */
export const LATE_DAYS = [
  { day: 30, window: 7 },
  { day: 90, window: 14 },
] as const;
export const POSTS_PER_TASK = 15;
export const DEFAULT_TIME = "10:00";

const DAY_MS = 86_400_000;
const SYSTEM: SystemActor = { type: "system" };
type Log = Pick<Console, "info" | "warn" | "error">;

export type StatsSchedule = { enabled: boolean; time: string; lastRun: string | null };

export const isScheduleTime = (value: unknown): value is string =>
  typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function statsScheduleOf(settings: unknown): StatsSchedule {
  const value = typeof settings === "string" ? (JSON.parse(settings) as unknown) : settings;
  const stats = (value as { stats?: Partial<StatsSchedule> } | null)?.stats;
  return {
    enabled: stats?.enabled === true,
    time: isScheduleTime(stats?.time) ? stats.time : DEFAULT_TIME,
    lastRun: typeof stats?.lastRun === "string" ? stats.lastRun : null,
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

function instructionsOf(account: string, posts: ScheduledPost[]): string {
  return (
    `Сбор статистики по расписанию, площадка «${account}». Пройдите по постам ниже, на каждом снимите цифры, которые ` +
    "показывает площадка (кабинет, а без него — открытая страница), и отправьте openpost.stats.report с taskId этого " +
    "задания и variantId поста — по отчёту на пост. Задание закроется само после последнего отчёта. Пост не " +
    "открывается или цифр нет — всё равно отправьте отчёт по нему с note (почему). На площадке ничего не меняйте и не " +
    "отвечайте.\n\n" +
    posts.map((p, i) => `${i + 1}. ${p.title} — ${p.url} (variantId ${p.variantId}, день ${p.day})`).join("\n")
  );
}

/** The posts of a project that are due now, by account. */
async function duePosts(projectId: string, timezone: string, at: Date) {
  const accounts = await AccountModel.findAll({ attributes: ["id", "name"], where: { projectId, isActive: true }, order: [["id", "ASC"]] });
  const publications = await PublicationModel.findAll({ attributes: ["id", "name"], where: { projectId } });
  if (!accounts.length || !publications.length) return [];
  const names = new Map(publications.map((p) => [String(p.id), p.name]));
  const last = LATE_DAYS[LATE_DAYS.length - 1];
  const variants = await PostVariantModel.findAll({
    attributes: ["id", "publicationId", "accountId", "externalUrl", "publishedAt"],
    where: {
      publicationId: { [Op.in]: publications.map((p) => p.id) },
      accountId: { [Op.in]: accounts.map((a) => a.id) },
      status: "published",
      externalUrl: { [Op.ne]: null },
      publishedAt: { [Op.ne]: null, [Op.gte]: new Date(at.getTime() - (last.day + last.window + 2) * DAY_MS) },
    },
    order: [["publishedAt", "ASC"], ["id", "ASC"]],
  });
  // Posts somebody is measuring right now are left to them.
  const open = await AgentTaskModel.findAll({
    attributes: ["variantId", "payload"],
    where: { projectId, type: "collect_stats", status: ["pending", "claimed"] },
  });
  const busy = new Set(open.flatMap((t) => (t.variantId ? [String(t.variantId)] : scheduledPostsOf(t.payload).map((p) => p.variantId))));
  const stats = await statsOfVariants(variants.map((v) => String(v.id)));

  const byAccount = new Map<string, ScheduledPost[]>();
  for (const v of variants) {
    const id = String(v.id);
    if (busy.has(id) || !v.externalUrl || !v.publishedAt) continue;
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
    byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), post]);
  }
  return accounts.flatMap((a) => {
    const posts = byAccount.get(String(a.id));
    return posts ? [{ accountId: String(a.id), account: a.name, posts }] : [];
  });
}

/** Today's tasks of one project. Returns how many were made. */
async function collectProject(workflow: WorkflowService, project: ProjectModel, today: string, at: Date, log: Log): Promise<number> {
  const projectId = String(project.id);
  const timezone = project.timezone || "UTC";
  const untaken = await AgentTaskModel.findAll({
    attributes: ["id"],
    where: { projectId, type: "collect_stats", status: "pending", variantId: null },
  });
  for (const task of untaken) await workflow.cancelTask(SYSTEM, String(task.id));

  let created = 0;
  const dayLabel = `${today.slice(8, 10)}.${today.slice(5, 7)}`;
  for (const { accountId, account, posts } of await duePosts(projectId, timezone, at)) {
    for (let i = 0; i < posts.length; i += POSTS_PER_TASK) {
      const chunk = posts.slice(i, i + POSTS_PER_TASK);
      try {
        await workflow.createTask(SYSTEM, {
          projectId,
          type: "collect_stats",
          title: `Сбор статистики: ${account} — ${chunk.length} ${postsWord(chunk.length)}, ${dayLabel}`.slice(0, 255),
          instructions: instructionsOf(account, chunk),
          accountIds: [accountId],
          payload: { trigger: "schedule", date: today, posts: chunk },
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
      created += await collectProject(workflow, project, local.day, at, log);
    } catch (e) {
      log.error(`[scheduler] statistics of project ${project.id} failed:`, e);
    }
  }
  return created;
}
