import { DataTypes } from "sequelize";

/**
 * v26: post_stats — measurements of published posts (views, reactions, …), one row per post and moment.
 * Only adds a table. Recorded as `app-openpost:v26_post_stats` — never rename. models/PostStat.ts, services/stats.ts.
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  const count = { type: DataTypes.INTEGER, allowNull: true };
  await context.createTable("post_stats", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    variant_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: "post_variants", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    task_id: { type: DataTypes.UUID, allowNull: true },
    measured_at: { type: DataTypes.DATE, allowNull: false },
    source: { type: DataTypes.STRING(16), allowNull: false },
    url: { type: DataTypes.STRING(2048), allowNull: true },
    views: count,
    viewers: count,
    likes: count,
    comments: count,
    shares: count,
    saves: count,
    clicks: count,
    follows: count,
    avg_watch_sec: { type: DataTypes.FLOAT, allowNull: true },
    extra: { type: DataTypes.JSON, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    created_by_user_id: { type: DataTypes.INTEGER, allowNull: true },
    created_by_worker_id: { type: DataTypes.UUID, allowNull: true },
    author_name: { type: DataTypes.STRING(255), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("post_stats", ["variant_id", "measured_at"], { unique: true });
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("post_stats");
}
