import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, AutoIncrement, Table } from "sequelize-typescript";
import type { ActorType, ReviewAction, VariantStatus } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";

/** Append-only journal of everything that happened to a variant. */
@Table({ tableName: "review_events", timestamps: true, updatedAt: false, underscored: true })
export class ReviewEventModel extends Model {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "variant_id" })
  declare variantId: number;

  @Column({ type: DataType.BIGINT, allowNull: true, field: "revision_id" })
  declare revisionId: number | null;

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

  @Column({ type: DataType.BIGINT, allowNull: true, field: "worker_id" })
  declare workerId: number | null;

  @Column({ type: DataType.BIGINT, allowNull: true, field: "task_id" })
  declare taskId: number | null;

  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare data: Record<string, unknown>;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  declare createdAt: Date;
}
