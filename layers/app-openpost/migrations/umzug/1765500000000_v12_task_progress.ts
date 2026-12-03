import { DataTypes } from "sequelize";

/**
 * v12: agent progress on tasks. Recorded as `app-openpost:v12_task_progress` — never rename.
 * - agent_tasks.progress: the agent's stage plan and where it is now (TaskProgress JSON)
 * - agent_task_logs: the task's work log (agent progress messages + lifecycle), models/AgentTaskLog.ts
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("agent_tasks", "progress", { type: DataTypes.JSON, allowNull: true });
  await context.createTable("agent_task_logs", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    task_id: { type: DataTypes.BIGINT, allowNull: false, references: { model: "agent_tasks", key: "id" }, onDelete: "CASCADE" },
    project_id: { type: DataTypes.BIGINT, allowNull: false },
    attempt: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    kind: { type: DataTypes.STRING(16), allowNull: false },
    level: { type: DataTypes.STRING(8), allowNull: false, defaultValue: "info" },
    stage: { type: DataTypes.STRING(64), allowNull: true },
    message: { type: DataTypes.TEXT, allowNull: false },
    percent: { type: DataTypes.INTEGER, allowNull: true },
    data: { type: DataTypes.JSON, allowNull: true },
    actor_type: { type: DataTypes.STRING(16), allowNull: false },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
    worker_id: { type: DataTypes.BIGINT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("agent_task_logs", ["task_id", "id"]);
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("agent_task_logs");
  await context.removeColumn("agent_tasks", "progress");
}
