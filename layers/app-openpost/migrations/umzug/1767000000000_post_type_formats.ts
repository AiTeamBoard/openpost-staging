import { DataTypes, type QueryInterface } from "sequelize";

export async function up({ context }: { context: QueryInterface }) {
  await context.addColumn("post_types", "variant_formats", { type: DataTypes.JSON, allowNull: false, defaultValue: {} });
  await context.addColumn("publications", "format_plan", { type: DataTypes.JSON, allowNull: true });
}

export async function down({ context }: { context: QueryInterface }) {
  await context.removeColumn("publications", "format_plan");
  await context.removeColumn("post_types", "variant_formats");
}
