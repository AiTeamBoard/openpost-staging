import { Op, UniqueConstraintError } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AccountStatModel } from "../models/AccountStat.js";
import { getServices } from "./registry.js";
import { collectAccountOf, scheduledPostsOf, scheduledProgress } from "./statsBatch.js";
import { authorOf, countOf, extraOf, measuredAtOf, reportableTask, STAT_LIMITS, STAT_SOURCES, type StatSource } from "./stats.js";
import { WorkflowError, notFound, type Actor } from "./workflow/contracts.js";

/**
 * Channel/account-level statistics: subscribers, total posts, cumulative channel views, period reach,
 * and platform-specific counters in `extra` (e.g. Docker Hub pull_count).
 */

export const ACCOUNT_STAT_COUNTS = ["subscribers", "postsCount", "viewsTotal", "reachPeriod"] as const;
export type AccountStatCount = (typeof ACCOUNT_STAT_COUNTS)[number];

export type AccountStatDTO = {
  id: string;
  accountId: string;
  taskId: string | null;
  measuredAt: string;
  source: StatSource;
  url: string | null;
  extra: Record<string, number | string> | null;
  note: string | null;
  authorName: string | null;
  createdAt: string;
} & Record<AccountStatCount, number | null>;

export type AccountStatInput = {
  accountId?: string | null;
  taskId?: string | null;
  measuredAt?: unknown;
  source?: unknown;
  url?: unknown;
  extra?: unknown;
  note?: unknown;
} & Partial<Record<AccountStatCount, unknown>>;

const invalid = (message: string, details?: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

export function accountStatDTO(row: AccountStatModel): AccountStatDTO {
  const num = (v: unknown) => (v == null ? null : Number(v));
  const extra = typeof row.extra === "string" ? (JSON.parse(row.extra) as AccountStatDTO["extra"]) : row.extra;
  return {
    id: String(row.id),
    accountId: String(row.accountId),
    taskId: row.taskId == null ? null : String(row.taskId),
    measuredAt: new Date(row.measuredAt).toISOString(),
    source: row.source as StatSource,
    url: row.url ?? null,
    ...(Object.fromEntries(ACCOUNT_STAT_COUNTS.map((k) => [k, num(row[k])])) as Record<AccountStatCount, number | null>),
    extra: extra ?? null,
    note: row.note ?? null,
    authorName: row.authorName ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function valuesOf(input: AccountStatInput) {
  const counts = Object.fromEntries(ACCOUNT_STAT_COUNTS.map((k) => [k, countOf(input[k], k)])) as Record<AccountStatCount, number | null>;
  const extra = extraOf(input.extra);
  if (input.note != null && typeof input.note !== "string") throw invalid("note must be a string", { field: "note" });
  const note = (input.note as string | null | undefined)?.trim() || null;
  if (note && note.length > STAT_LIMITS.note) throw invalid(`note is longer than ${STAT_LIMITS.note} characters`, { field: "note" });
  const source = input.source ?? "public";
  if (!STAT_SOURCES.includes(source as StatSource)) throw invalid(`source must be one of: ${STAT_SOURCES.join(", ")}`, { field: "source" });
  if (input.url != null && (typeof input.url !== "string" || input.url.length > 2048)) throw invalid("url must be a link", { field: "url" });
  const empty = Object.values(counts).every((v) => v === null) && !extra && !note;
  if (empty) throw invalid("Nothing to record: give at least one number, or a note saying why there are none");
  return { ...counts, extra, note, source: source as StatSource, url: (input.url as string | null | undefined)?.trim() || null };
}

async function visibleAccount(actor: Actor, accountId: string) {
  const account = await AccountModel.findByPk(accountId);
  if (!account) throw notFound("Account");
  try {
    await getServices().access.assertProject(actor, String(account.projectId));
  } catch (e) {
    if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Account");
    throw e;
  }
  return account;
}

function dateRangeWhere(from?: string | null, to?: string | null): Record<symbol, Date> | undefined {
  const range: Record<symbol, Date> = {};
  if (from) {
    const d = new Date(from);
    if (Number.isNaN(d.getTime())) throw invalid("from must be an ISO date", { field: "from" });
    range[Op.gte] = d;
  }
  if (to) {
    const d = new Date(to);
    if (Number.isNaN(d.getTime())) throw invalid("to must be an ISO date", { field: "to" });
    range[Op.lte] = d;
  }
  return Object.getOwnPropertySymbols(range).length ? range : undefined;
}

/**
 * Records one account measurement. Idempotent on `(accountId, measuredAt)`.
 * With `taskId`, completes the `collect_stats` task once its post list (if any) and account report are all submitted.
 */
export async function reportAccountStats(
  actor: Actor,
  input: AccountStatInput,
  now: Date = new Date(),
): Promise<AccountStatDTO & { postsLeft?: number; accountLeft?: boolean }> {
  const task = input.taskId ? await reportableTask(actor, input.taskId) : null;
  if (task && task.variantId != null) {
    throw invalid("This collect_stats task is about a single post, not an account", { field: "taskId" });
  }
  const taskAccount = task ? collectAccountOf(task.payload) : null;
  const accountId = input.accountId ?? taskAccount?.accountId ?? null;
  if (!accountId) throw invalid("accountId or taskId is required", { field: "accountId" });
  if (task) {
    if (!taskAccount || taskAccount.accountId !== accountId) {
      throw invalid("The task does not ask for statistics of this account", { field: "accountId" });
    }
  }
  const account = await visibleAccount(actor, accountId);
  const values = valuesOf(input);
  const measuredAt = measuredAtOf(input.measuredAt, now);
  const fields = {
    ...values,
    url: values.url ?? account.url ?? null,
    taskId: task ? String(task.id) : null,
    ...(await authorOf(actor)),
  };
  let row = await AccountStatModel.findOne({ where: { accountId, measuredAt } });
  if (row) await row.update(fields);
  else {
    try {
      row = await AccountStatModel.create({ accountId, measuredAt, ...fields });
    } catch (e) {
      if (!(e instanceof UniqueConstraintError)) throw e;
      throw new WorkflowError("CONFLICT", "This measurement is being written right now; try again", { accountId });
    }
  }
  const stat = accountStatDTO(row);
  if (task) {
    const progress = await scheduledProgress(String(task.id), task.payload);
    if (!progress.left.length && !progress.accountLeft && (task.status === "claimed" || task.status === "pending")) {
      const posts = scheduledPostsOf(task.payload);
      const numbers = Object.fromEntries(ACCOUNT_STAT_COUNTS.filter((k) => stat[k] !== null).map((k) => [k, stat[k]]));
      await getServices().workflow.completeTask(actor, String(task.id), {
        ...(posts.length ? { posts: progress.reported } : {}),
        accountStatId: stat.id,
        ...numbers,
        ...(stat.note ? { note: stat.note } : {}),
      });
    }
    return { ...stat, postsLeft: progress.left.length, accountLeft: progress.accountLeft };
  }
  return stat;
}

/** Measurements of one account or all accounts of a project, newest first. */
export async function listAccountStats(
  actor: Actor,
  filter: { accountId?: string | null; projectId?: string | null; from?: string | null; to?: string | null; limit?: number; offset?: number },
): Promise<{ items: AccountStatDTO[]; total: number }> {
  const where: Record<string, unknown> = {};
  if (filter.accountId) {
    await visibleAccount(actor, filter.accountId);
    where.accountId = filter.accountId;
  } else if (filter.projectId) {
    await getServices().access.assertProject(actor, filter.projectId);
    const accounts = await AccountModel.findAll({ attributes: ["id"], where: { projectId: filter.projectId } });
    where.accountId = { [Op.in]: accounts.map((a) => a.id) };
  } else {
    throw invalid("accountId or projectId is required");
  }
  const range = dateRangeWhere(filter.from, filter.to);
  if (range) where.measuredAt = range;
  const { rows, count } = await AccountStatModel.findAndCountAll({
    where,
    order: [["measuredAt", "DESC"], ["id", "DESC"]],
    limit: Math.min(Math.max(filter.limit ?? 200, 1), 2000),
    offset: Math.max(filter.offset ?? 0, 0),
  });
  return { items: rows.map(accountStatDTO), total: count };
}

/** All measurements of these accounts, oldest first, by account id. Caller must already have checked project access. */
export async function accountStatsOfAccounts(
  accountIds: string[],
  range?: { from?: string | null; to?: string | null },
): Promise<Map<string, AccountStatDTO[]>> {
  const found = new Map<string, AccountStatDTO[]>(accountIds.map((id) => [id, []]));
  if (!accountIds.length) return found;
  const where: Record<string, unknown> = { accountId: { [Op.in]: accountIds } };
  const dateRange = dateRangeWhere(range?.from, range?.to);
  if (dateRange) where.measuredAt = dateRange;
  const rows = await AccountStatModel.findAll({ where, order: [["measuredAt", "ASC"], ["id", "ASC"]] });
  for (const row of rows) found.get(String(row.accountId))?.push(accountStatDTO(row));
  return found;
}
