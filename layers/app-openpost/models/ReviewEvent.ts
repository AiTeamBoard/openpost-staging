import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { ActorType, ReviewAction, VariantStatus } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";

/** Append-only journal of everything that happened to a variant. */
@Table({ tableName: "review_events", timestamps: true, updatedAt: false, underscored: true })
export class ReviewEventModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "variant_id" })
  declare variantId: string;

  @Column({ type: DataType.UUID, allowNull: true, field: "revision_id" })
  declare revisionId: string | null;

  @Column({ type: DataType.STRING(32), allowNull: false })
  declare action: ReviewAction;

  @Column({ type: DataType.STRING(32), allowNull: true, field: "from_status" })
  declare fromStatus: VariantStatus | null;

  @Column({ type: DataType.STRING(32), allowNull: true, field: "to_status" })
  declare toStatus: VariantStatus | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare comment: string | null;

  @Column({ type: DataType.STRING(16), allowNull: false, field: "actor_type" })
  declare actorType: ActorType;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "user_id" })
  declare userId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "worker_id" })
  declare workerId: string | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "task_id" })
  declare taskId: string | null;

  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare data: Record<string, unknown>;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  declare createdAt: Date;
}
