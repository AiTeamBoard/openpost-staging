import { DataTypes } from "sequelize";

/**
 * v6: account language/timezone/post time, comment & review checks, `human` publish mode, more
 * platforms. Recorded as `app-openpost:v6_accounts` — never rename.
 * - accounts.language, timezone, post_time
 * - accounts.feedback_check (off | daily | twice_weekly | weekly | biweekly), feedback_next_at, feedback_last_at
 * - accounts.publish_mode gains `human` (plain string column, no DDL needed)
 * - enum_accounts_social_network gains the new platforms (Postgres only; SQLite keeps ENUM as TEXT)
 */
type QI = {
  sequelize: { getDialect(): string; query(sql: string): Promise<unknown> };
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
  removeIndex: (table: string, fields: string[]) => Promise<unknown>;
};

const NEW_SOCIAL_NETWORKS = [
  "threads", "bluesky", "linkedin", "reddit", "hackernews", "medium", "devto", "sostav", "tenchat",
  "workspace", "tbank", "producthunt", "sourceforge", "alternativeto", "selfhst", "dockerhub", "github",
  "a2is", "soware", "toolfox", "crmindex", "crunchbase", "saashub", "google_play", "app_store",
];

export async function up({ context }: { context: QI }) {
  if (context.sequelize.getDialect() === "postgres") {
    for (const value of NEW_SOCIAL_NETWORKS) {
      await context.sequelize.query(`ALTER TYPE "enum_accounts_social_network" ADD VALUE IF NOT EXISTS '${value}'`);
    }
  }
  await context.addColumn("accounts", "language", { type: DataTypes.STRING(16), allowNull: true });
  await context.addColumn("accounts", "timezone", { type: DataTypes.STRING(64), allowNull: true });
  await context.addColumn("accounts", "post_time", { type: DataTypes.STRING(5), allowNull: true });
  await context.addColumn("accounts", "feedback_check", { type: DataTypes.STRING(16), allowNull: false, defaultValue: "off" });
  await context.addColumn("accounts", "feedback_next_at", { type: DataTypes.DATE, allowNull: true });
  await context.addColumn("accounts", "feedback_last_at", { type: DataTypes.DATE, allowNull: true });
  await context.addIndex("accounts", ["feedback_check", "feedback_next_at"]);
}

export async function down({ context }: { context: QI }) {
  // Postgres cannot drop enum values; the extra social_network values stay.
  await context.removeIndex("accounts", ["feedback_check", "feedback_next_at"]);
  for (const column of ["feedback_last_at", "feedback_next_at", "feedback_check", "post_time", "timezone", "language"]) {
    await context.removeColumn("accounts", column);
  }
}
