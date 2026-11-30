import { Cron } from "croner";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import type { ContentFormat } from "../../models/enums.js";
import {
  ENV_DEFAULTS,
  WorkflowError,
  notFound,
  type Actor,
  type CreateTaskInput,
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

  /** Builds the generate task input, or null when the plan has no active accounts left. */
  async function buildTask(plan: ContentPlanModel, project: ProjectModel, at: Date, trigger: "cron" | "manual"): Promise<CreateTaskInput | null> {
    const ids = (plan.accountIds ?? []).map(Number);
    const accounts = ids.length
      ? await AccountModel.findAll({ where: { id: { [Op.in]: ids }, projectId: plan.projectId, isActive: true } })
      : [];
    const active = new Set(accounts.map((a) => Number(a.id)));
    const accountIds = ids.filter((id) => active.has(id));
    if (!accountIds.length) return null;

    const topic = plan.topicId ? await RubricModel.findOne({ where: { id: plan.topicId, projectId: plan.projectId } }) : null;
    const timezone = project.timezone || "UTC";
    const formats = (plan.formats ?? []) as ContentFormat[];

    return {
      projectId: plan.projectId,
      type: "generate",
      title: `${plan.name} — ${formatInTz(at, timezone)}`,
      instructions: plan.brief,
      accountIds,
      topicId: topic ? topic.id : null,
      formats,
      planId: plan.id,
      payload: {
        trigger,
        plan: {
          id: plan.id,
          name: plan.name,
          cron: plan.cron,
          brief: plan.brief,
          topicId: plan.topicId,
          accountIds,
          formats,
        },
        project: { id: project.id, name: project.name, agentPrompt: project.agentPrompt, timezone },
        topic: topic
          ? {
              id: topic.id,
              name: topic.name,
              prompt: topic.prompt,
              expectedOutput: topic.expectedOutput,
              formats: topic.formats ?? [],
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

    const input = await buildTask(plan, project, at, "cron");
    if (!input) {
      log.warn(`[scheduler] plan ${plan.id} "${plan.name}": no active accounts, run skipped`);
      return 0;
    }
    await deps.workflow().createTask(SYSTEM, input);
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

    async runNow(actor: Actor, planId: number): Promise<PlanRunResult> {
      const plan = await ContentPlanModel.findByPk(planId);
      if (!plan) throw notFound("Content plan");
      await deps.access().assertProject(actor, plan.projectId);
      const project = await projectOf(plan);
      const at = now();
      const input = await buildTask(plan, project, at, "manual");
      if (!input) throw validation("The plan has no active accounts", { field: "accountIds" });
      const task = await deps.workflow().createTask(actor, input);
      await ContentPlanModel.update({ lastRunAt: at }, { where: { id: plan.id } });
      return { planId: plan.id, taskId: task.id, ranAt: at.toISOString() };
    },

    preview(cron: string, timezone: string, count = 3, from?: Date): string[] {
      const job = parseCron(cron, timezone);
      const n = Math.max(0, Math.min(Math.floor(count), 100));
      return job.nextRuns(n, from ?? now()).map((d) => d.toISOString());
    },

    async reschedule(planId: number): Promise<void> {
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
  };
}
