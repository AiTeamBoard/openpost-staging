import { DataTypes } from "sequelize";

/**
 * v15: a content plan may name its prototype account (services/prototype.ts). Recorded as
 * `app-openpost:v15_plan_prototype` — never rename.
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("content_plans", "prototype_account_id", { type: DataTypes.BIGINT, allowNull: true });
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("content_plans", "prototype_account_id");
}
