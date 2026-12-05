import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, HasMany, Model, PrimaryKey, Table } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";
import type { ChunkKind } from "./enums.js";

/**
 * «Чанк»: a ready-made piece of the project the agent must (or may) use — a prompt, a fixed text,
 * links, a logo, stickers, a jingle, an outro clip, a whole project template (zip)…
 * The content (text, how to use it, files) lives in versions (models/ChunkVersion.ts); this row
 * holds what it is and where it applies. A generate task pins the current version of every chunk
 * that applies to it (services/chunks.ts), so a later edit never changes a task already queued.
 */
@Table({ tableName: "chunks", timestamps: true, underscored: true })
export class ChunkModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  /** What it is (CHUNK_KINDS): tells the agent how to treat it. */
  @Default("prompt")
  @Column({ type: DataType.STRING(24), allowNull: false })
  declare kind: ChunkKind;

  /** true = the agent must use it; false = use when it fits. */
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false })
  declare required: boolean;

  /** true = attached to every matching task by `bindings`; false = only when a plan or a task names it. */
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false })
  declare auto: boolean;

  /** false = archived: never attached. */
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_active" })
  declare isActive: boolean;

  /**
   * Where an `auto` chunk applies (ChunkBindings): every non-empty list must match; all empty = everywhere.
   * topicIds / postTypeIds match the task; audienceIds / accountIds / networks match its platforms.
   */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare bindings: Record<string, unknown>;

  @Column({ type: DataType.UUID, allowNull: true, field: "current_version_id" })
  declare currentVersionId: string | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @HasMany(() => ChunkVersionModel, { foreignKey: "chunkId", as: "versions" })
  declare versions?: ChunkVersionModel[];

  declare createdAt: Date;
  declare updatedAt: Date;
}

/** One version of a chunk's content. Immutable: a change makes the next number. */
@Table({ tableName: "chunk_versions", timestamps: true, updatedAt: false, underscored: true })
export class ChunkVersionModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ChunkModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "chunk_id" })
  declare chunkId: string;

  /** 1, 2, 3… within the chunk. */
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare number: number;

  /** The content: a prompt, the exact text or links to insert, a description of the files. */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare text: string | null;

  /** How and where to use it («логотип в правом нижнем углу, 10% ширины», «перебивка в конце ролика»). */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare usage: string | null;

  /** Files of this version (media ids of the project), in order. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "media_ids" })
  declare mediaIds: string[];

  /** What changed against the previous version. */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @Column({ type: DataType.BIGINT, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_worker_id" })
  declare createdByWorkerId: string | null;

  @BelongsTo(() => ChunkModel, { foreignKey: "chunkId", as: "chunk" })
  declare chunk?: ChunkModel;

  declare createdAt: Date;
}
