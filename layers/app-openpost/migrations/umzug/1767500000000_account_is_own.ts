import { DataTypes } from "sequelize";

/**
 * account_is_own: accounts.is_own — our channel, or someone else's place we only post into. Subscribers are counted
 * for our channels only. Existing `community` accounts (forums, other people's channels) start as not ours.
 * Recorded as `app-openpost:account_is_own` — never rename.
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  sequelize: { query: (sql: string) => Promise<unknown> };
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("accounts", "is_own", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true });
  await context.sequelize.query("UPDATE accounts SET is_own = false WHERE category = 'community'");
}

export async function down({ context }: { context: QI }) {
  // Not removeColumn: on SQLite it rebuilds the table.
  await context.sequelize.query("ALTER TABLE accounts DROP COLUMN is_own");
}
