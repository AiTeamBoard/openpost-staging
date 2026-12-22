import { DataTypes } from "sequelize";

/**
 * v21: who did the work — harness · model · effort (services/exec.ts).
 *  - agent_tasks.exec: what the runner actually used in the current attempt (tasks.plan / progress);
 *  - variant_revisions.exec: what wrote this revision;
 *  - agent_workers.runner / capabilities: what the runner told about itself (workers.announce).
 * Old rows stay null («модель не записана»): no guessing after the fact.
 * Recorded as `app-openpost:v21_exec` — never rename.
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
};

const COLUMNS: Array<[string, string]> = [
  ["agent_tasks", "exec"],
  ["variant_revisions", "exec"],
  ["agent_workers", "runner"],
  ["agent_workers", "capabilities"],
];

export async function up({ context }: { context: QI }) {
  for (const [table, column] of COLUMNS) {
    await context.addColumn(table, column, { type: DataTypes.JSON, allowNull: true });
  }
}

export async function down({ context }: { context: QI }) {
  for (const [table, column] of [...COLUMNS].reverse()) {
    await context.removeColumn(table, column);
  }
}
