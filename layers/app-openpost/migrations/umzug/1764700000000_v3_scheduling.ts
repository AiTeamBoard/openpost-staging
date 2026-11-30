import { DataTypes } from "sequelize";

/**
 * v3: platform scheduling and OpenPost's own sender. Recorded as `app-openpost:v3_scheduling` — never rename.
 * - accounts.publish_mode: agent | openpost (our server posts via API; Telegram bot token in credentials)
 * - post_variants.platform_scheduled_at: when a `scheduled` variant goes out
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("accounts", "publish_mode", { type: DataTypes.STRING(16), allowNull: false, defaultValue: "agent" });
  await context.addColumn("post_variants", "platform_scheduled_at", { type: DataTypes.DATE, allowNull: true });
  await context.addIndex("post_variants", ["status", "platform_scheduled_at"]);
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("post_variants", "platform_scheduled_at");
  await context.removeColumn("accounts", "publish_mode");
}
