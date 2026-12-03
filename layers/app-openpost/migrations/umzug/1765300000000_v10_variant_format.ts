import { DataTypes } from "sequelize";

/**
 * v10: what a variant is on its platform. Recorded as `app-openpost:v10_variant_format` — never rename.
 * - post_variants.format: post | short | video | story | video_note (default post)
 * - backfill: YouTube and TikTok variants were always shorts (the network had only that preview)
 */
type QI = {
  sequelize: { query(sql: string): Promise<unknown> };
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("post_variants", "format", { type: DataTypes.STRING(16), allowNull: false, defaultValue: "post" });
  await context.sequelize.query(
    "UPDATE post_variants SET format = 'short' WHERE account_id IN " +
      "(SELECT id FROM accounts WHERE CAST(social_network AS VARCHAR(32)) IN ('youtube', 'tiktok'))",
  );
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("post_variants", "format");
}
