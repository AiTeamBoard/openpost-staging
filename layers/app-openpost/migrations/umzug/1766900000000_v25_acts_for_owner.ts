import { DataTypes } from "sequelize";

/**
 * v25: an agent the owner lets act in their name (review verdicts, browser sign-in).
 * - agent_workers.acts_for_owner — the permission
 * - oauth_grants.acts_for_owner — ticked on the consent screen, moved to the agent at the code exchange
 * Recorded as `app-openpost:v25_acts_for_owner` — never rename.
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  sequelize: { query: (sql: string) => Promise<unknown> };
};

const TABLES = ["agent_workers", "oauth_grants"];

export async function up({ context }: { context: QI }) {
  for (const table of TABLES) {
    await context.addColumn(table, "acts_for_owner", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  }
}

export async function down({ context }: { context: QI }) {
  // Not removeColumn: on SQLite it rebuilds the table.
  for (const table of TABLES) await context.sequelize.query(`ALTER TABLE ${table} DROP COLUMN acts_for_owner`);
}
