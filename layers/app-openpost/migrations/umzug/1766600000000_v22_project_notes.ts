import { DataTypes } from "sequelize";

/**
 * v22: project_notes — the project's notes folder: plans and thoughts an outside agent (ChatGPT) or an OpenPost agent
 * writes about the project. Versioned; a note is an opinion, never an instruction (it is not attached to tasks).
 * Only adds tables. Recorded as `app-openpost:v22_project_notes` — never rename. models/ProjectNote.ts, services/notes.ts.
 * (v21 is taken by the exec-models work.)
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("project_notes", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    project_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: "projects", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    path: { type: DataTypes.STRING(255), allowNull: false },
    current_version_id: { type: DataTypes.UUID, allowNull: true },
    current_number: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    size: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("project_notes", ["project_id", "path"], { unique: true });
  await context.createTable("project_note_versions", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    note_id: {
      type: DataTypes.UUID,
      allowNull: false,
      references: { model: "project_notes", key: "id" },
      onUpdate: "CASCADE",
      onDelete: "CASCADE",
    },
    number: { type: DataTypes.INTEGER, allowNull: false },
    content: { type: DataTypes.TEXT, allowNull: false },
    size: { type: DataTypes.INTEGER, allowNull: false },
    mode: { type: DataTypes.STRING(16), allowNull: false },
    created_by_user_id: { type: DataTypes.INTEGER, allowNull: true },
    created_by_worker_id: { type: DataTypes.UUID, allowNull: true },
    author_name: { type: DataTypes.STRING(255), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("project_note_versions", ["note_id", "number"], { unique: true });
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("project_note_versions");
  await context.dropTable("project_notes");
}
