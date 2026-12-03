import { DataTypes } from "sequelize";

/**
 * v9: post types («Типы постов») — named platform sets of a project. Recorded as
 * `app-openpost:v9_post_types` — never rename.
 * - post_types: name, description, language, account_ids, is_default
 * - content_plans.post_type_id / excluded_account_ids: a plan may follow a post type
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

const ref = (table: string, onDelete: "CASCADE" | "SET NULL", allowNull: boolean) => ({
  type: DataTypes.BIGINT,
  allowNull,
  references: { model: table, key: "id" },
  onUpdate: "CASCADE",
  onDelete,
});
const jsonArr = { type: DataTypes.JSON, allowNull: false, defaultValue: [] };

export async function up({ context }: { context: QI }) {
  await context.createTable("post_types", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    project_id: ref("projects", "CASCADE", false),
    name: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    language: { type: DataTypes.STRING(16), allowNull: true },
    account_ids: jsonArr,
    is_default: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("post_types", ["project_id"]);
  await context.addColumn("content_plans", "post_type_id", ref("post_types", "SET NULL", true));
  await context.addColumn("content_plans", "excluded_account_ids", jsonArr);
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("content_plans", "excluded_account_ids");
  await context.removeColumn("content_plans", "post_type_id");
  await context.dropTable("post_types");
}
