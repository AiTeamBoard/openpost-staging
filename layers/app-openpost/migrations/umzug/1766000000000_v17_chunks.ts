import { DataTypes } from "sequelize";

/**
 * v17: chunks («Чанки») — ready-made pieces (prompts, texts, links, logos, templates…) the agent gets
 * with its tasks; their content is versioned. Recorded as `app-openpost:v17_chunks` — never rename.
 * models/Chunk.ts, services/chunks.ts.
 * - chunks: project_id, name, kind, required, auto, is_active, bindings, current_version_id
 * - chunk_versions: chunk_id, number, text, usage, media_ids, note, created_by_*
 * - content_plans.chunk_ids: chunks the plan always attaches
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("chunks", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    project_id: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: "projects", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    name: { type: DataTypes.STRING(255), allowNull: false },
    kind: { type: DataTypes.STRING(24), allowNull: false, defaultValue: "prompt" },
    required: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    auto: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    bindings: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
    current_version_id: { type: DataTypes.BIGINT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("chunks", ["project_id"]);
  await context.createTable("chunk_versions", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    chunk_id: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: "chunks", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    number: { type: DataTypes.INTEGER, allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: true },
    usage: { type: DataTypes.TEXT, allowNull: true },
    media_ids: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    note: { type: DataTypes.TEXT, allowNull: true },
    created_by_user_id: { type: DataTypes.BIGINT, allowNull: true },
    created_by_worker_id: { type: DataTypes.BIGINT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("chunk_versions", ["chunk_id", "number"], { unique: true });
  await context.addColumn("content_plans", "chunk_ids", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("content_plans", "chunk_ids");
  await context.dropTable("chunk_versions");
  await context.dropTable("chunks");
}
