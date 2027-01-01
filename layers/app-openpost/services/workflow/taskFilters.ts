import { col, fn, literal, Op, where, type Sequelize, type WhereOptions } from "sequelize";
import type { TaskDTO, TaskFilter } from "./contracts.js";

const AUTO_TASK_TYPES = ["revise", "publish", "verify", "unschedule", "check_feedback"];
const DAY_MS = 86_400_000;

/** Statistics without a post of its own: made by the schedule (the button's task names its post). */
const SCHEDULED_STATS = { type: "collect_stats", variantId: null };

export function taskSource(task: Pick<TaskDTO, "planId" | "type" | "variantId">) {
  if (task.planId != null) return "plan";
  return AUTO_TASK_TYPES.includes(task.type) || (task.type === SCHEDULED_STATS.type && task.variantId == null) ? "auto" : "human";
}

export function taskListConditions(filter: TaskFilter, db: Sequelize, now: Date): WhereOptions[] {
  const conditions: WhereOptions[] = [];
  if (filter.hideCompletedSystemTasks) {
    conditions.push({ [Op.or]: [{ status: { [Op.ne]: "done" } }, { type: { [Op.ne]: "collect_stats" } }] });
  }
  if (filter.source === "plan") conditions.push({ planId: { [Op.ne]: null } });
  if (filter.source === "auto") conditions.push({ planId: null, [Op.or]: [{ type: { [Op.in]: AUTO_TASK_TYPES } }, SCHEDULED_STATS] });
  if (filter.source === "human") {
    conditions.push({
      planId: null,
      type: { [Op.notIn]: AUTO_TASK_TYPES },
      [Op.or]: [{ type: { [Op.ne]: SCHEDULED_STATS.type } }, { variantId: { [Op.ne]: null } }],
    });
  }
  if (filter.effectiveWorkerId != null) {
    conditions.push({
      [Op.or]: [
        { workerId: filter.effectiveWorkerId },
        { workerId: null, assignedWorkerId: filter.effectiveWorkerId },
      ],
    });
  }
  if (filter.socialNetwork) {
    // account_ids is a JSON array on both supported databases.
    const ids = db.getDialect() === "postgres"
      ? 'json_array_elements_text("AgentTaskModel"."account_ids")'
      : 'json_each("AgentTaskModel"."account_ids")';
    conditions.push(literal(`EXISTS (
      SELECT 1 FROM ${ids} AS target
      JOIN accounts AS account ON CAST(account.id AS TEXT) = target.value
      WHERE account.project_id = "AgentTaskModel"."project_id"
        AND account.social_network = ${db.escape(filter.socialNetwork)}
    )`));
  }

  const activityDate = fn("COALESCE", col("finished_at"), col("run_at"));
  if (filter.from) conditions.push(where(activityDate, { [Op.gte]: filter.from }));
  if (filter.before) conditions.push(where(activityDate, { [Op.lt]: filter.before }));
  if (filter.historyDays) {
    conditions.push({
      [Op.or]: [
        { status: { [Op.notIn]: ["done", "cancelled"] } },
        where(activityDate, { [Op.gte]: new Date(now.getTime() - filter.historyDays * DAY_MS) }),
      ],
    });
  }
  if (filter.publishedDays) {
    conditions.push({
      [Op.or]: [
        { status: { [Op.ne]: "done" } },
        { type: { [Op.ne]: "publish" } },
        where(activityDate, { [Op.gte]: new Date(now.getTime() - filter.publishedDays * DAY_MS) }),
      ],
    });
  }

  if (filter.needsAttention) {
    // Matches the conditions displayed by taskAlert in the task list.
    const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    conditions.push({
      status: { [Op.in]: ["pending", "claimed"] },
      [Op.or]: [
        literal(`EXISTS (
          SELECT 1 FROM agent_task_questions AS question
          WHERE question.task_id = "AgentTaskModel"."id" AND question.status = 'open'
        )`),
        { status: "pending", runAt: { [Op.lte]: minutesAgo(15) } },
        {
          status: "claimed",
          [Op.or]: [
            where(fn("COALESCE", col("heartbeat_at"), col("claimed_at")), { [Op.lte]: minutesAgo(10) }),
            { progress: null, claimedAt: { [Op.lte]: minutesAgo(3) } },
          ],
        },
      ],
    });
  }
  return conditions;
}
