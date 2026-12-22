import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, HasMany, Model, PrimaryKey, Table } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";

/**
 * A file of the project's notes folder («Заметки»): plans and thoughts about the project written by ChatGPT
 * (its own `chatgpt/` folder) or an OpenPost agent. An opinion, never an instruction: notes are not attached to
 * tasks or chunks. The text lives in versions (immutable); this row holds the path and the current version.
 * services/notes.ts.
 */
@Table({ tableName: "project_notes", timestamps: true, underscored: true })
export class ProjectNoteModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  /** `chatgpt/plan.md`: folders by `/`, unique in the project. */
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare path: string;

  @Column({ type: DataType.UUID, allowNull: true, field: "current_version_id" })
  declare currentVersionId: string | null;

  /** Number of the current version (1, 2, 3…). */
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false, field: "current_number" })
  declare currentNumber: number;

  /** Bytes (UTF-8) of the current version. */
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare size: number;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @HasMany(() => ProjectNoteVersionModel, { foreignKey: "noteId", as: "versions" })
  declare versions?: ProjectNoteVersionModel[];

  declare createdAt: Date;
  declare updatedAt: Date;
}

/** One version of a note: the whole text after a write. A change makes the next number. */
@Table({ tableName: "project_note_versions", timestamps: true, updatedAt: false, underscored: true })
export class ProjectNoteVersionModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectNoteModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "note_id" })
  declare noteId: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare number: number;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare content: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare size: number;

  /** How it was written: create | replace | append | restore. */
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare mode: string;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_worker_id" })
  declare createdByWorkerId: string | null;

  /** The worker's or person's name at the time of writing (the worker may be renamed or revoked later). */
  @Column({ type: DataType.STRING(255), allowNull: true, field: "author_name" })
  declare authorName: string | null;

  @BelongsTo(() => ProjectNoteModel, { foreignKey: "noteId", as: "note" })
  declare note?: ProjectNoteModel;

  declare createdAt: Date;
}
