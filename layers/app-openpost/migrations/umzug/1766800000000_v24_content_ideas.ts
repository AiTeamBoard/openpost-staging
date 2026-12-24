import { DataTypes } from "sequelize";

/**
 * v24: content plans that offer ideas first (services/contentIdeas.ts).
 * - content_plans: ideas (how many to propose), picks (how many to write), ask_ideas, skills, exec (requested profile)
 * - agent_task_questions.kind: `ideas` marks the question the chosen texts come from
 * - publications: plan_id, origin_task_id — the run a post came from (one run writes several posts);
 *   filled for old posts from the earliest `generate` task that points at them
 * - agent_tasks.requested_exec: what a human asked the run to use (harness · model · effort)
 * Recorded as `app-openpost:v24_content_ideas` — never rename.
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
  removeIndex: (table: string, name: string) => Promise<unknown>;
  sequelize: { query: (sql: string) => Promise<unknown> };
};

const COLUMNS: Array<[string, string, Record<string, unknown>]> = [
  ["content_plans", "ideas", { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }],
  ["content_plans", "picks", { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }],
  ["content_plans", "ask_ideas", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }],
  ["content_plans", "skills", { type: DataTypes.JSON, allowNull: true }],
  ["content_plans", "exec", { type: DataTypes.JSON, allowNull: true }],
  ["agent_task_questions", "kind", { type: DataTypes.STRING(16), allowNull: true }],
  ["publications", "plan_id", { type: DataTypes.UUID, allowNull: true }],
  ["publications", "origin_task_id", { type: DataTypes.UUID, allowNull: true }],
  ["agent_tasks", "requested_exec", { type: DataTypes.JSON, allowNull: true }],
];

/** The post's run: the first `generate` task that points at it (later ones add platforms or redo). */
const origin = (column: string) =>
  `(SELECT t.${column} FROM agent_tasks t WHERE t.publication_id = publications.id AND t.type = 'generate' ` +
  "ORDER BY t.created_at ASC, t.id ASC LIMIT 1)";

export async function up({ context }: { context: QI }) {
  for (const [table, column, attrs] of COLUMNS) await context.addColumn(table, column, attrs);
  await context.addIndex("publications", ["plan_id"], { name: "publications_plan_id" });
  await context.addIndex("publications", ["origin_task_id"], { name: "publications_origin_task_id" });
  await context.sequelize.query(`UPDATE publications SET origin_task_id = ${origin("id")}, plan_id = ${origin("plan_id")}`);
}

export async function down({ context }: { context: QI }) {
  await context.removeIndex("publications", "publications_origin_task_id");
  await context.removeIndex("publications", "publications_plan_id");
  // Not removeColumn: on SQLite it rebuilds the table, and dropping `publications` takes its posts with it.
  for (const [table, column] of [...COLUMNS].reverse()) await context.sequelize.query(`ALTER TABLE ${table} DROP COLUMN ${column}`);
}
