import { DataTypes } from "sequelize";

/** v16: a content plan's format per account. Recorded as `app-openpost:v16_plan_variant_formats` — never rename. */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("content_plans", "variant_formats", { type: DataTypes.JSON, allowNull: false, defaultValue: {} });
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("content_plans", "variant_formats");
}
