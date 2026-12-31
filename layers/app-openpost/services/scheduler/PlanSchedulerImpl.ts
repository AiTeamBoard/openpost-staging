import { variantFormatsOf } from "../formats.js";
import { planAccountIds, postTypeSnapshot, resolvePlanSelection, topicAccountIds, topicSnapshot } from "../topics.js";
import { normalizeMediaPresets, normalizeSelectionMode, selectionDiff } from "../audienceRouting.js";
import { Cron } from "croner";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { ChunkModel } from "../../models/Chunk.js";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { runStatsSchedule } from "../statsSchedule.js";
import { NO_TELEGRAM, checkIdeaNumbers, isIdeasMode, normalizeSkills, selectionOf, textSourceAccount, type Selection } from "../contentIdeas.js";
import { ExecInputError, mergeExec, normalizeExec, readExec, type ExecProfile } from "../exec.js";
import type { ContentFormat, FeedbackCheck } from "../../models/enums.js";
import {
  ENV_DEFAULTS,
  WorkflowError,
  notFound,
  type Actor,
  type CreateTaskInput,
  type PlanRunOptions,
  type PlanRunResult,
  type PlanScheduler,
  type ProjectAccess,
  type SystemActor,
  type WorkflowService,
} from "../workflow/contracts.js";

/**
 * Content plan scheduler: every PLAN_TICK_SECONDS it takes active plans whose `nextRunAt` has
 * come, claims each run with a conditional UPDATE (so several app instances never double-run a
 * plan), and creates one `generate` task with a snapshot of plan/project/topic.
 * Missed runs (server was down) collapse into one task; the next run is computed from `now`.
 * Accounts with publishMode=human are left out of the generate task: they get a `manual` reminder.
 *
 * Ideas runs (services/contentIdeas.ts; plan.ideas or plan.picks > 1): the task offers ideas and writes
 * the chosen ones as text for one Telegram account. While one is open (also waiting for the human's
 * answer) the schedule skips the plan and a manual start points at the open run.
 *
 * Comment/review checks: accounts with `feedbackCheck` ≠ off get a `check_feedback` task when their
 * `feedbackNextAt` comes (same conditional-UPDATE claim), at FEEDBACK_CHECK_TIME in the account's
 * timezone. One open check per account: a run is skipped while the previous one is still open.
 *
 * Post statistics: services/statsSchedule.ts, run from the same tick.
 */

const SYSTEM: SystemActor = { type: "system" };

type Log = Pick<Console, "info" | "warn" | "error">;

export interface PlanSchedulerDeps {
  workflow: () => WorkflowService;
  access: () => ProjectAccess;
  now?: () => Date;
  tickSeconds?: number;
  log?: Log;
}

// ---- cron helpers --------------------------------------------------------------------------

const validation = (message: string, details?: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw validation(`Invalid timezone: ${timezone}`, { field: "timezone" });
  }
}

/** Parses a 5-field cron in a timezone; throws WorkflowError VALIDATION. */
function parseCron(cron: string, timezone: string): Cron {
  const expr = (cron ?? "").trim();
  if (expr.split(/\s+/).length !== 5) {
    throw validation("Cron must have 5 fields: minute hour day-of-month month day-of-week", { field: "cron" });
  }
  assertTimezone(timezone);
  try {
    return new Cron(expr, { timezone, paused: true });
  } catch (e) {
    throw validation(`Invalid cron: ${(e as Error).message}`, { field: "cron" });
  }
}

/** First fire time strictly after `from`, or null when the cron never fires. */
function nextFire(cron: string, timezone: string, from: Date): Date | null {
  return parseCron(cron, timezone).nextRun(from) ?? null;
}

export type PlanFrequency = "daily" | "weekly" | "monthly";

export interface PlanSchedule {
  frequency: PlanFrequency;
  /** "HH:MM", 24h, project timezone. */
  time: string;
  /** weekly: 1=Mon..7=Sun, sorted, unique. */
  weekdays?: number[];
  /** monthly: 1..31. */
  monthDay?: number;
}

function parseTime(time: string): { h: number; m: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec((time ?? "").trim());
  const h = match ? Number(match[1]) : NaN;
  const m = match ? Number(match[2]) : NaN;
  if (!(h >= 0 && h <= 23 && m >= 0 && m <= 59)) throw validation(`Invalid time: ${time}`, { field: "time" });
  return { h, m };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** UI form (frequency/time/weekdays/monthDay) → 5-field cron. Throws VALIDATION. */
export function cronFromSchedule(s: PlanSchedule): string {
  const { h, m } = parseTime(s.time);
  switch (s.frequency) {
    case "daily":
      return `${m} ${h} * * *`;
    case "weekly": {
      const days = [...new Set(s.weekdays ?? [])];
      if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
        throw validation("Weekly schedule needs weekdays 1 (Mon) .. 7 (Sun)", { field: "weekdays" });
      }
      const cronDays = days.map((d) => d % 7).sort((a, b) => a - b); // cron: 0 = Sunday
      return `${m} ${h} * * ${cronDays.join(",")}`;
    }
    case "monthly": {
      const day = s.monthDay ?? 1;
      if (!Number.isInteger(day) || day < 1 || day > 31) throw validation("monthDay must be 1..31", { field: "monthDay" });
      return `${m} ${h} ${day} * *`;
    }
    default:
      throw validation(`Unknown frequency: ${String((s as { frequency: unknown }).frequency)}`, { field: "frequency" });
  }
}

const INT = /^\d+$/;

/** Inverse of cronFromSchedule; null when the cron doesn't fit the simple form ("свой cron"). */
export function scheduleFromCron(cron: string): PlanSchedule | null {
  const f = (cron ?? "").trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = f;
  if (!INT.test(min) || !INT.test(hour) || mon !== "*") return null;
  const m = Number(min);
  const h = Number(hour);
  if (m > 59 || h > 23) return null;
  const time = `${pad2(h)}:${pad2(m)}`;

  if (dom === "*" && dow === "*") return { frequency: "daily", time };
  if (dom === "*") {
    const days = new Set<number>();
    for (const part of dow.split(",")) {
      const range = /^(\d)(?:-(\d))?$/.exec(part);
      if (!range) return null;
      const a = Number(range[1]);
      const b = range[2] !== undefined ? Number(range[2]) : a;
      if (a > 7 || b > 7 || b < a) return null;
      for (let d = a; d <= b; d++) days.add(d === 0 ? 7 : d);
    }
    return { frequency: "weekly", time, weekdays: [...days].sort((x, y) => x - y) };
  }
  if (dow === "*" && INT.test(dom)) {
    const day = Number(dom);
    if (day < 1 || day > 31) return null;
    return { frequency: "monthly", time, monthDay: day };
  }
  return null;
}

// ---- comment/review checks -----------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

function feedbackTime(): { h: number; m: number } {
  try {
    return parseTime(process.env.FEEDBACK_CHECK_TIME || ENV_DEFAULTS.FEEDBACK_CHECK_TIME);
  } catch {
    return parseTime(ENV_DEFAULTS.FEEDBACK_CHECK_TIME);
  }
}

/** Cron of a feedbackCheck preset, or null for `off`/unknown. */
export function feedbackCron(check: FeedbackCheck | string | null | undefined): string | null {
  const { h, m } = feedbackTime();
  switch (check) {
    case "daily":
      return `${m} ${h} * * *`;
    case "twice_weekly":
      return `${m} ${h} * * 1,4`;
    case "weekly":
    case "biweekly":
      return `${m} ${h} * * 1`;
    default:
      return null;
  }
}

/** Next check after `from`; biweekly waits 13 days after the last check, then takes the next Monday. */
export function nextFeedbackCheck(
  check: FeedbackCheck | string | null | undefined,
  timezone: string,
  from: Date,
  lastAt?: Date | null,
): Date | null {
  const cron = feedbackCron(check);
  if (!cron) return null;
  let start = from;
  if (check === "biweekly" && lastAt) {
    const earliest = new Date(new Date(lastAt).getTime() + 13 * DAY_MS);
    if (earliest > start) start = earliest;
  }
  return nextFire(cron, timezone, start);
}

// ---- one run -------------------------------------------------------------------------------

/** What a run is made with: the plan, with a manual start's changes. */
interface RunSettings {
  selection: Selection | null;
  note: string | null;
  exec: ExecProfile | null;
  workerId: string | null;
}

function runSettings(plan: ContentPlanModel, options: PlanRunOptions = {}): RunSettings {
  const ideas = Number(options.ideas ?? plan.ideas ?? 1);
  const picks = Number(options.picks ?? plan.picks ?? 1);
  if (options.ideas != null || options.picks != null) checkIdeaNumbers(ideas, picks);
  let exec: ExecProfile | null;
  try {
    exec = mergeExec(normalizeExec(options.exec), readExec(plan.exec));
  } catch (e) {
    if (e instanceof ExecInputError) throw validation(e.message, { field: "exec" });
    throw e;
  }
  const note = typeof options.note === "string" && options.note.trim() ? options.note.trim().slice(0, 4000) : null;
  const ask = options.askIdeas ?? plan.askIdeas ?? true;
  return {
    selection: isIdeasMode({ ideas, picks }) ? { ideas, picks, ask: !!ask } : null,
    note,
    exec,
    workerId: options.workerId ? String(options.workerId) : null,
  };
}

/** The plan's ideas run that is still being made (or waits for the human's answer), if any. */
async function openIdeasRun(planId: string): Promise<string | null> {
  const open = await AgentTaskModel.findAll({
    attributes: ["id", "payload"],
    where: { planId, type: "generate", status: { [Op.in]: ["pending", "claimed"] } },
    order: [["id", "DESC"]],
  });
  const run = open.find((task) => selectionOf(task.payload));
  return run ? String(run.id) : null;
}

// ---- scheduler -----------------------------------------------------------------------------

function formatInTz(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("ru-RU", {
    timeZone: timezone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}.${get("month")}.${get("year")} ${get("hour")}:${get("minute")}`;
}

function envTickSeconds(): number {
  const raw = Number(process.env.PLAN_TICK_SECONDS);
  return Number.isFinite(raw) && raw > 0 ? raw : ENV_DEFAULTS.PLAN_TICK_SECONDS;
}

export function createPlanScheduler(deps: PlanSchedulerDeps): PlanScheduler {
  const now = deps.now ?? (() => new Date());
  const log: Log = deps.log ?? console;
  const tickMs = (deps.tickSeconds ?? envTickSeconds()) * 1000;

  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;

  async function projectOf(plan: ContentPlanModel): Promise<ProjectModel> {
    const project = await ProjectModel.findByPk(plan.projectId);
    if (!project) throw notFound("Project");
    return project;
  }

  /**
   * Builds the run's tasks: a `generate` task for the accounts the agent writes for, and a `manual`
   * reminder for publishMode=human accounts. Empty when the plan has no active accounts left.
   */
  async function buildTasks(
    plan: ContentPlanModel,
    project: ProjectModel,
    at: Date,
    trigger: "cron" | "manual",
    settings: RunSettings,
  ): Promise<CreateTaskInput[]> {
    const effectiveTopicId = plan.topicId ?? plan.postTypeId ?? null;
    const topicRow = effectiveTopicId ? await RubricModel.findOne({ where: { id: effectiveTopicId, projectId: plan.projectId } }) : null;
    const isDynamic = normalizeSelectionMode(plan.selectionMode) === "rules" || (topicRow != null && normalizeSelectionMode(topicRow.selectionMode) === "rules");
    const mediaPresets = normalizeMediaPresets(plan.mediaPresets);
    const resolved = isDynamic ? await resolvePlanSelection(plan) : null;
    const ids = resolved ? resolved.included.map((a) => a.accountId) : await planAccountIds(plan);
    if (resolved && !resolved.prototypeOk && resolved.prototypeAccountId) {
      throw validation(resolved.prototypeReason ?? "Выбранная основа недоступна.", { field: "prototypeAccountId" });
    }
    const accounts = ids.length
      ? await AccountModel.findAll({ where: { id: { [Op.in]: ids }, projectId: plan.projectId, isActive: true } })
      : [];
    const byId = new Map(accounts.map((a) => [String(a.id), a]));
    const activeIds = ids.filter((id) => byId.has(id));
    const humanIds = activeIds.filter((id) => byId.get(id)!.publishMode === "human");
    const accountIds = activeIds.filter((id) => !humanIds.includes(id));
    const compositionDiff = resolved
      ? selectionDiff(Array.isArray(plan.lastResolvedAccountIds) ? plan.lastResolvedAccountIds.map(String) : [], resolved.included)
      : null;
    const tasks: CreateTaskInput[] = [];
    let source: string | null = null;
    if (settings.selection && accountIds.length) {
      source = await textSourceAccount(plan.projectId, accountIds, plan.prototypeAccountId);
      // Stage 4: allow ideas mode without Telegram when the plan uses dynamic rules or explicit media presets.
      if (!source && !isDynamic && mediaPresets.length === 0) throw validation(NO_TELEGRAM, { field: "accountIds" });
    }
    const generate = accountIds.length ? await buildGenerate(plan, project, at, trigger, accountIds, settings, source, compositionDiff, mediaPresets) : null;
    if (generate) tasks.push(generate);
    if (resolved && activeIds.length > 0) {
      await ContentPlanModel.update({ lastResolvedAccountIds: activeIds }, { where: { id: plan.id } });
    }
    // Asking for more ideas by hand must not remind the people about their own platforms once more.
    if (humanIds.length && !(settings.selection && trigger === "manual" && generate)) {
      const timezone = project.timezone || "UTC";
      const names = humanIds.map((id) => byId.get(id)!.name);
      tasks.push({
        projectId: plan.projectId,
        type: "manual",
        title: `${plan.name}: опубликовать вручную — ${names.join(", ")}`.slice(0, 255),
        instructions:
          `По плану «${plan.name}» пора опубликовать на площадках, где пишет только человек: ${names.join(", ")}.\n\n` +
          `Задание плана:\n${plan.brief}\n\n` +
          "Напишите и опубликуйте пост сами. Чтобы он попал в учёт, создайте публикацию на эту площадку, " +
          "утвердите её и отметьте «Опубликовано вручную» со ссылкой. Затем закройте это напоминание.",
        accountIds: humanIds,
        topicId: plan.topicId ?? null,
        planId: plan.id,
        payload: { trigger, plan: { id: plan.id, name: plan.name, cron: plan.cron }, ranAt: at.toISOString(), timezone },
      });
    }
    return tasks;
  }

  async function buildGenerate(
    plan: ContentPlanModel,
    project: ProjectModel,
    at: Date,
    trigger: "cron" | "manual",
    accountIds: string[],
    settings: RunSettings,
    /** The Telegram account an ideas run writes for. */
    source: string | null,
    compositionDiff: ReturnType<typeof selectionDiff> | null = null,
    mediaPresets: string[] = [],
  ): Promise<CreateTaskInput> {

    const effectiveTopicId = plan.topicId ?? plan.postTypeId ?? null;
    const topic = effectiveTopicId ? await RubricModel.findOne({ where: { id: effectiveTopicId, projectId: plan.projectId } }) : null;
    const hasTypeCompat = !!topic && (plan.postTypeId != null || topicAccountIds(topic).length > 0 || Object.keys(topic.variantFormats ?? {}).length > 0);
    const timezone = project.timezone || "UTC";
    const formats = (plan.formats ?? []) as ContentFormat[];
    // The plan's chunks that still exist and are active (a deleted one must not break the run).
    const wanted = Array.isArray(plan.chunkIds) ? plan.chunkIds.map(String) : [];
    const chunkIds = wanted.length
      ? (await ChunkModel.findAll({ where: { id: { [Op.in]: wanted }, projectId: plan.projectId, isActive: true }, attributes: ["id"] })).map((c) => String(c.id))
      : [];

    return {
      projectId: plan.projectId,
      type: "generate",
      chunkIds,
      title: `${plan.name} — ${formatInTz(at, timezone)}`,
      instructions: plan.brief,
      accountIds,
      // A prototype that is gone or switched off: the first platform takes its place.
      prototypeAccountId: source ?? (accountIds.includes(String(plan.prototypeAccountId)) ? String(plan.prototypeAccountId) : null),
      selection: settings.selection,
      requestedExec: settings.exec,
      assignedWorkerId: settings.workerId,
      // Only the accounts of this run: the post type may have changed since the plan was saved.
      variantFormats: Object.fromEntries(
        Object.entries(variantFormatsOf(plan.variantFormats)).filter(([id]) => accountIds.includes(String(id))),
      ),
      topicId: topic ? topic.id : null,
      formats,
      planId: plan.id,
      payload: {
        trigger,
        ...(settings.note ? { runNote: settings.note } : {}),
        ...(compositionDiff ? { compositionDiff } : {}),
        ...(mediaPresets.length ? { mediaPresets } : {}),
        ...(settings.selection && !source ? { editorialBaseOnly: true } : {}),
        ...(plan.skills?.length ? { skills: normalizeSkills(plan.skills) } : {}),
        plan: {
          id: plan.id,
          name: plan.name,
          cron: plan.cron,
          brief: plan.brief,
          topicId: topic ? String(topic.id) : null,
          postTypeId: hasTypeCompat && topic ? String(topic.id) : null,
          accountIds,
          formats,
        },
        postType: hasTypeCompat && topic ? postTypeSnapshot(topic) : null,
        project: { id: project.id, name: project.name, agentPrompt: project.agentPrompt, timezone },
        topic: topic
          ? {
              ...topicSnapshot(topic),
              accountIds: topicAccountIds(topic),
              variantFormats: topic.variantFormats ?? {},
            }
          : null,
      },
    };
  }

  /** Claims one due plan run; returns 1 if a task was created. */
  async function runDue(plan: ContentPlanModel, at: Date): Promise<number> {
    const project = await projectOf(plan);
    let next: Date | null;
    try {
      next = nextFire(plan.cron, project.timezone || "UTC", at);
    } catch (e) {
      // A broken cron would fail every tick: park the plan (nextRunAt = null) until it's edited.
      log.error(`[scheduler] plan ${plan.id}: ${(e as Error).message}; disabling schedule`);
      await ContentPlanModel.update({ nextRunAt: null }, { where: { id: plan.id, nextRunAt: plan.nextRunAt } });
      return 0;
    }

    // Atomic claim: only the instance whose UPDATE matches the old nextRunAt proceeds.
    const [affected] = await ContentPlanModel.update(
      { nextRunAt: next, lastRunAt: at },
      { where: { id: plan.id, nextRunAt: plan.nextRunAt } },
    );
    if (affected !== 1) return 0;

    const settings = runSettings(plan);
    if (settings.selection) {
      const open = await openIdeasRun(String(plan.id));
      if (open) {
        log.info(`[scheduler] plan ${plan.id} "${plan.name}": run ${open} is still open, this one skipped`);
        return 0;
      }
    }
    const inputs = await buildTasks(plan, project, at, "cron", settings);
    if (!inputs.length) {
      log.warn(`[scheduler] plan ${plan.id} "${plan.name}": no active accounts, run skipped`);
      return 0;
    }
    for (const input of inputs) await deps.workflow().createTask(SYSTEM, input);
    return inputs.length;
  }

  function accountTimezone(account: AccountModel, project: ProjectModel | null): string {
    return account.timezone || project?.timezone || "UTC";
  }

  /** Claims one due feedback check; returns 1 if a check_feedback task was created. */
  async function runFeedback(account: AccountModel, at: Date): Promise<number> {
    const project = await ProjectModel.findByPk(account.projectId);
    let next: Date | null;
    try {
      next = nextFeedbackCheck(account.feedbackCheck, accountTimezone(account, project), at, at);
    } catch (e) {
      log.error(`[scheduler] account ${account.id}: ${(e as Error).message}; feedback checks parked`);
      await AccountModel.update({ feedbackNextAt: null }, { where: { id: account.id, feedbackNextAt: account.feedbackNextAt } });
      return 0;
    }
    const [affected] = await AccountModel.update(
      { feedbackNextAt: next, feedbackLastAt: at },
      { where: { id: account.id, feedbackNextAt: account.feedbackNextAt } },
    );
    if (affected !== 1 || !project) return 0;

    const open = await AgentTaskModel.findAll({
      attributes: ["id", "accountIds"],
      where: { projectId: account.projectId, type: "check_feedback", status: { [Op.in]: ["pending", "claimed"] } },
    });
    if (open.some((task) => (Array.isArray(task.accountIds) ? task.accountIds : []).map(String).includes(String(account.id)))) {
      log.info(`[scheduler] account ${account.id}: previous feedback check still open, run skipped`);
      return 0;
    }

    const since = account.feedbackLastAt ? new Date(account.feedbackLastAt) : null;
    const where = account.url ? ` (${account.url})` : "";
    await deps.workflow().createTask(SYSTEM, {
      projectId: String(account.projectId),
      type: "check_feedback",
      title: `Отзывы и комментарии: ${account.name}`.slice(0, 255),
      instructions:
        `Проверьте новые комментарии, отзывы и сообщения на площадке «${account.name}»${where}` +
        `${since ? ` с ${formatInTz(since, accountTimezone(account, project))}` : ""}. ` +
        "Сами ничего не отвечайте и не публикуйте. Завершите задание (openpost.tasks.complete) с result: " +
        "{ summary, newCount, needsReplyCount, items: [{ kind, url, author, text, rating, postedAt, tone, needsReply, suggestedReply }] }. " +
        "Если нового нет — newCount: 0 и пустой items.",
      accountIds: [String(account.id)],
      payload: {
        trigger: "feedback",
        accountId: String(account.id),
        feedbackCheck: account.feedbackCheck,
        since: since ? since.toISOString() : null,
        url: account.url ?? null,
      },
    });
    return 1;
  }

  async function tick(at: Date = now()): Promise<number> {
    let created = 0;
    const due = await ContentPlanModel.findAll({
      where: { isActive: true, nextRunAt: { [Op.ne]: null, [Op.lte]: at } },
      order: [["nextRunAt", "ASC"], ["id", "ASC"]],
    });
    for (const plan of due) {
      try {
        created += await runDue(plan, at);
      } catch (e) {
        log.error(`[scheduler] plan ${plan.id} failed:`, e);
      }
    }
    const dueChecks = await AccountModel.findAll({
      attributes: { exclude: ["credentials"] },
      where: { isActive: true, feedbackCheck: { [Op.ne]: "off" }, feedbackNextAt: { [Op.ne]: null, [Op.lte]: at } },
      order: [["feedbackNextAt", "ASC"], ["id", "ASC"]],
    });
    for (const account of dueChecks) {
      try {
        created += await runFeedback(account, at);
      } catch (e) {
        log.error(`[scheduler] feedback check of account ${account.id} failed:`, e);
      }
    }
    try {
      created += await runStatsSchedule(deps.workflow(), at, log);
    } catch (e) {
      log.error("[scheduler] statistics schedule failed:", e);
    }
    try {
      await deps.workflow().expireLeases(at);
    } catch (e) {
      log.error("[scheduler] expireLeases failed:", e);
    }
    return created;
  }

  /** Fills nextRunAt for active plans that have none (fresh plans, after migration). */
  async function initNextRuns(): Promise<void> {
    const at = now();
    const plans = await ContentPlanModel.findAll({ where: { isActive: true, nextRunAt: null } });
    for (const plan of plans) {
      try {
        const project = await projectOf(plan);
        const next = nextFire(plan.cron, project.timezone || "UTC", at);
        await ContentPlanModel.update({ nextRunAt: next }, { where: { id: plan.id, nextRunAt: null } });
      } catch (e) {
        log.error(`[scheduler] plan ${plan.id}: cannot schedule:`, (e as Error).message);
      }
    }
    const accounts = await AccountModel.findAll({
      attributes: { exclude: ["credentials"] },
      where: { isActive: true, feedbackCheck: { [Op.ne]: "off" }, feedbackNextAt: null },
    });
    for (const account of accounts) {
      try {
        const project = await ProjectModel.findByPk(account.projectId);
        const next = nextFeedbackCheck(account.feedbackCheck, accountTimezone(account, project), at, account.feedbackLastAt);
        await AccountModel.update({ feedbackNextAt: next }, { where: { id: account.id, feedbackNextAt: null } });
      } catch (e) {
        log.error(`[scheduler] account ${account.id}: cannot schedule feedback checks:`, (e as Error).message);
      }
    }
  }

  async function safeTick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      await tick();
    } catch (e) {
      log.error("[scheduler] tick failed:", e);
    } finally {
      ticking = false;
    }
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => void safeTick(), tickMs);
      timer.unref?.();
      void initNextRuns().catch((e) => log.error("[scheduler] init failed:", e));
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    tick,

    async runNow(actor: Actor, planId: string, options: PlanRunOptions = {}): Promise<PlanRunResult> {
      const plan = await ContentPlanModel.findByPk(planId);
      if (!plan) throw notFound("Content plan");
      await deps.access().assertProject(actor, plan.projectId);
      const project = await projectOf(plan);
      const at = now();
      const settings = runSettings(plan, options);
      if (settings.selection) {
        const open = await openIdeasRun(String(plan.id));
        if (open) throw new WorkflowError("CONFLICT", "This plan's run is still open: answer or cancel it first", { taskId: open });
      }
      const inputs = await buildTasks(plan, project, at, "manual", settings);
      if (!inputs.length) throw validation("The plan has no active accounts", { field: "accountIds" });
      const tasks = [];
      for (const input of inputs) tasks.push(await deps.workflow().createTask(actor, input));
      await ContentPlanModel.update({ lastRunAt: at }, { where: { id: plan.id } });
      // The generate task when there is one (it comes first), else the human reminder.
      return { planId: plan.id, taskId: tasks[0].id, ranAt: at.toISOString() };
    },

    preview(cron: string, timezone: string, count = 3, from?: Date): string[] {
      const job = parseCron(cron, timezone);
      const n = Math.max(0, Math.min(Math.floor(count), 100));
      return job.nextRuns(n, from ?? now()).map((d) => d.toISOString());
    },

    async reschedule(planId: string): Promise<void> {
      const plan = await ContentPlanModel.findByPk(planId);
      if (!plan) throw notFound("Content plan");
      if (!plan.isActive) {
        await ContentPlanModel.update({ nextRunAt: null }, { where: { id: plan.id } });
        return;
      }
      const project = await projectOf(plan);
      const next = nextFire(plan.cron, project.timezone || "UTC", now());
      await ContentPlanModel.update({ nextRunAt: next }, { where: { id: plan.id } });
    },

    async rescheduleFeedback(accountId: string): Promise<void> {
      const account = await AccountModel.findByPk(accountId, { attributes: { exclude: ["credentials"] } });
      if (!account) throw notFound("Account");
      if (!account.isActive || !feedbackCron(account.feedbackCheck)) {
        await AccountModel.update({ feedbackNextAt: null }, { where: { id: account.id } });
        return;
      }
      const project = await ProjectModel.findByPk(account.projectId);
      const next = nextFeedbackCheck(account.feedbackCheck, accountTimezone(account, project), now(), account.feedbackLastAt);
      await AccountModel.update({ feedbackNextAt: next }, { where: { id: account.id } });
    },
  };
}
