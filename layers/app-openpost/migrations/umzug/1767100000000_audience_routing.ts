import { DataTypes, type QueryInterface } from "sequelize";

/**
 * Additive migration for A2 (audience routing rules), Stage 3 (publication launch snapshot),
 * Stage 4 (media presets & editorial base without Telegram) and Stage 5 (per-post exclusions).
 * Existing records keep selection_mode='accounts', so live plans keep their exact behavior until migrated.
 * Creates zero tasks and alters zero dates.
 */
export async function up({ context }: { context: QueryInterface }) {
  await context.addColumn("post_types", "selection_mode", { type: DataTypes.STRING(24), allowNull: false, defaultValue: "accounts" });
  await context.addColumn("post_types", "audience_rules", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("post_types", "excluded_account_ids", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("post_types", "network_formats", { type: DataTypes.JSON, allowNull: false, defaultValue: {} });
  await context.addColumn("post_types", "media_presets", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });

  await context.addColumn("content_plans", "selection_mode", { type: DataTypes.STRING(24), allowNull: false, defaultValue: "accounts" });
  await context.addColumn("content_plans", "audience_rules", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("content_plans", "network_formats", { type: DataTypes.JSON, allowNull: false, defaultValue: {} });
  await context.addColumn("content_plans", "media_presets", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("content_plans", "rule_history", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("content_plans", "last_resolved_account_ids", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });

  await context.addColumn("publications", "plan_snapshot", { type: DataTypes.JSON, allowNull: true });
  await context.addColumn("publications", "post_exclusions", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("publications", "editorial_base", { type: DataTypes.JSON, allowNull: true });
}

export async function down({ context }: { context: QueryInterface }) {
  await context.removeColumn("publications", "editorial_base");
  await context.removeColumn("publications", "post_exclusions");
  await context.removeColumn("publications", "plan_snapshot");

  await context.removeColumn("content_plans", "last_resolved_account_ids");
  await context.removeColumn("content_plans", "rule_history");
  await context.removeColumn("content_plans", "media_presets");
  await context.removeColumn("content_plans", "network_formats");
  await context.removeColumn("content_plans", "audience_rules");
  await context.removeColumn("content_plans", "selection_mode");

  await context.removeColumn("post_types", "media_presets");
  await context.removeColumn("post_types", "network_formats");
  await context.removeColumn("post_types", "excluded_account_ids");
  await context.removeColumn("post_types", "audience_rules");
  await context.removeColumn("post_types", "selection_mode");
}
