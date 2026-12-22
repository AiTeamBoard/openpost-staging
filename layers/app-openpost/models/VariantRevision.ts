import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { ActorType } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";

export interface RevisionVideo {
  scenes: Array<{ start: number; end: number; label: string }>;
  subtitles: Array<{ start: number; end: number; text: string }>;
}

/** Immutable version of a variant's content. Never updated after insert. */
@Table({ tableName: "variant_revisions", timestamps: true, updatedAt: false, underscored: true })
export class VariantRevisionModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "variant_id" })
  declare variantId: string;

  /** 1, 2, 3… per variant. */
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare number: number;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare content: string;

  /** Optional title (blogs, YouTube). */
  @Column({ type: DataType.STRING(512), allowNull: true })
  declare title: string | null;

  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "media_ids" })
  declare mediaIds: string[];

  @Column({ type: DataType.STRING(16), allowNull: false, field: "author_type" })
  declare authorType: ActorType;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "author_user_id" })
  declare authorUserId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "author_worker_id" })
  declare authorWorkerId: string | null;

  /** Video edit data from the agent: {scenes: [{start, end, label}], subtitles: [{start, end, text}]}. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare video: RevisionVideo | null;

  /** What wrote it: { harness, model, effort } (services/exec.ts); null = not recorded. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare exec: Record<string, unknown> | null;

  /** Agent's note on what changed. */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  declare createdAt: Date;
}
