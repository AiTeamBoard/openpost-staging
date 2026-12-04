import { DataTypes, QueryTypes } from "sequelize";

/**
 * v14: audiences («Аудитории») — who a group of platforms speaks to; the audience owns the language.
 * Recorded as `app-openpost:v14_audiences` — never rename. models/Audience.ts.
 * - audiences: project_id, name, description, language
 * - accounts.audience_id (SET NULL); accounts.language stays as the audience's copy
 * - post_types.language dropped: a post type is a platform set, the language comes from each audience
 * Data: one audience per (project, language) already set on accounts, named by the code («EN»).
 */
type QI = {
  sequelize: {
    query: (sql: string, options?: Record<string, unknown>) => Promise<unknown>;
  };
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
  bulkInsert: (table: string, rows: Record<string, unknown>[]) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("audiences", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    project_id: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: "projects", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    name: { type: DataTypes.STRING(255), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    language: { type: DataTypes.STRING(16), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("audiences", ["project_id"]);
  await context.addColumn("accounts", "audience_id", {
    type: DataTypes.BIGINT,
    allowNull: true,
    references: { model: "audiences", key: "id" },
    onUpdate: "CASCADE",
    onDelete: "SET NULL",
  });
  await context.addIndex("accounts", ["audience_id"]);

  const pairs = (await context.sequelize.query(
    "SELECT DISTINCT project_id, language FROM accounts WHERE language IS NOT NULL AND language <> '' ORDER BY project_id, language",
    { type: QueryTypes.SELECT },
  )) as Array<{ project_id: number | string; language: string }>;
  const now = new Date();
  for (const { project_id: projectId, language } of pairs) {
    await context.bulkInsert("audiences", [
      { project_id: projectId, name: language.toUpperCase(), description: null, language, created_at: now, updated_at: now },
    ]);
    const [row] = (await context.sequelize.query(
      "SELECT max(id) AS id FROM audiences WHERE project_id = :projectId AND language = :language",
      { type: QueryTypes.SELECT, replacements: { projectId, language } },
    )) as Array<{ id: number | string }>;
    await context.sequelize.query("UPDATE accounts SET audience_id = :audienceId WHERE project_id = :projectId AND language = :language", {
      replacements: { audienceId: row.id, projectId, language },
    });
  }

  await context.removeColumn("post_types", "language");
}

export async function down({ context }: { context: QI }) {
  await context.addColumn("post_types", "language", { type: DataTypes.STRING(16), allowNull: true });
  await context.removeColumn("accounts", "audience_id");
  await context.dropTable("audiences");
}
