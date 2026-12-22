import { DataTypes } from "sequelize";

/**
 * v23: consult — conversations of an outside agent (ChatGPT) with the project's agent. Not tasks: they never enter the
 * task queue, plans or reports. models/Consult.ts, services/consult.ts.
 * - consult_threads: project_id, opened_by_worker_id (the asking connection), worker_id (the agent answering, sticky),
 *   status open | closed, last_seq, last_from, last_asker_seq / answered_seq (waits for an answer while
 *   last_asker_seq > answered_seq), lease_until, runner_session_id, title
 * - consult_messages: thread_id, seq, from chatgpt | worker | human, text, author_*
 * - agent_workers.scope: null = a full key; "consult" = reads the project and answers conversations, nothing else
 * Recorded as `app-openpost:v23_consult` — never rename.
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("consult_threads", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    project_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: "projects", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    opened_by_worker_id: { type: DataTypes.UUID, allowNull: true },
    opened_by_user_id: { type: DataTypes.INTEGER, allowNull: true },
    worker_id: { type: DataTypes.UUID, allowNull: true },
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "open" },
    title: { type: DataTypes.STRING(255), allowNull: true },
    last_seq: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    last_from: { type: DataTypes.STRING(16), allowNull: true },
    last_asker_seq: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    answered_seq: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lease_until: { type: DataTypes.DATE, allowNull: true },
    runner_session_id: { type: DataTypes.STRING(255), allowNull: true },
    last_activity_at: { type: DataTypes.DATE, allowNull: false },
    closed_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("consult_threads", ["project_id", "status"]);
  await context.addIndex("consult_threads", ["status", "last_activity_at"]);
  await context.createTable("consult_messages", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    thread_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: "consult_threads", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    seq: { type: DataTypes.INTEGER, allowNull: false },
    from: { type: DataTypes.STRING(16), allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: false },
    author_worker_id: { type: DataTypes.UUID, allowNull: true },
    author_user_id: { type: DataTypes.INTEGER, allowNull: true },
    author_name: { type: DataTypes.STRING(255), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("consult_messages", ["thread_id", "seq"], { unique: true });
  await context.addColumn("agent_workers", "scope", { type: DataTypes.STRING(16), allowNull: true });
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("agent_workers", "scope");
  await context.dropTable("consult_messages");
  await context.dropTable("consult_threads");
}
