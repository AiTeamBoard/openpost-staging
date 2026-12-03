import { DataTypes } from "sequelize";

/**
 * v13: questions the agent asks a human while working on a task. Recorded as
 * `app-openpost:v13_task_questions` — never rename. models/AgentTaskQuestion.ts.
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("agent_task_questions", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    task_id: { type: DataTypes.BIGINT, allowNull: false, references: { model: "agent_tasks", key: "id" }, onDelete: "CASCADE" },
    project_id: { type: DataTypes.BIGINT, allowNull: false },
    worker_id: { type: DataTypes.BIGINT, allowNull: true },
    header: { type: DataTypes.STRING(64), allowNull: true },
    question: { type: DataTypes.TEXT, allowNull: false },
    options: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    multi_select: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    allow_other: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "open" },
    answer: { type: DataTypes.JSON, allowNull: true },
    answered_by_user_id: { type: DataTypes.INTEGER, allowNull: true },
    answered_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("agent_task_questions", ["task_id", "status"]);
  await context.addIndex("agent_task_questions", ["project_id", "status"]);
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("agent_task_questions");
}
