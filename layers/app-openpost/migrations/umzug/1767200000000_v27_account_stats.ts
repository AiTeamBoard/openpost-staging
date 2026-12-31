import { DataTypes } from "sequelize";

/**
 * v27: account_stats — measurements of project accounts/channels (subscribers, total views, period reach, …),
 * one row per account and moment. Only adds a table. Recorded as `app-openpost:v27_account_stats` — never rename.
 * models/AccountStat.ts, services/accountStats.ts.
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  const count = { type: DataTypes.INTEGER, allowNull: true };
  await context.createTable("account_stats", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    account_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: "accounts", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    task_id: { type: DataTypes.UUID, allowNull: true },
    measured_at: { type: DataTypes.DATE, allowNull: false },
    source: { type: DataTypes.STRING(16), allowNull: false },
    url: { type: DataTypes.STRING(2048), allowNull: true },
    subscribers: count,
    posts_count: count,
    views_total: count,
    reach_period: count,
    extra: { type: DataTypes.JSON, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    created_by_user_id: { type: DataTypes.INTEGER, allowNull: true },
    created_by_worker_id: { type: DataTypes.UUID, allowNull: true },
    author_name: { type: DataTypes.STRING(255), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("account_stats", ["account_id", "measured_at"], { unique: true });
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("account_stats");
}
