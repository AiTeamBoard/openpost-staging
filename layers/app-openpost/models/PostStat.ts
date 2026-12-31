import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import { PostVariantModel } from "./PostVariant.js";

/**
 * One measurement of a published post: what the platform showed at `measuredAt`. Numbers are cumulative (the platform's
 * totals at that moment), so the latest row is the current state and the rows together are the curve.
 * null = the platform does not show the number, 0 = it shows zero. services/stats.ts.
 */
@Table({ tableName: "post_stats", timestamps: true, updatedAt: false, underscored: true })
export class PostStatModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "variant_id" })
  declare variantId: string;

  /** The collect_stats task that brought it, if any. */
  @Column({ type: DataType.UUID, allowNull: true, field: "task_id" })
  declare taskId: string | null;

  @Column({ type: DataType.DATE, allowNull: false, field: "measured_at" })
  declare measuredAt: Date;

  /** cabinet (the platform's statistics) | public (the open page) | api. */
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare source: string;

  /** The post's link at the time of measuring. */
  @Column({ type: DataType.STRING(2048), allowNull: true })
  declare url: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare views: number | null;

  /** Unique people reached. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  declare viewers: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare likes: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare comments: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare shares: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare saves: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare clicks: number | null;

  /** New subscribers from this post. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  declare follows: number | null;

  /** Average watch time of a video, seconds. */
  @Column({ type: DataType.FLOAT, allowNull: true, field: "avg_watch_sec" })
  declare avgWatchSec: number | null;

  /** Platform-specific numbers by name (sources, retention, demographics shares…). */
  @Column({ type: DataType.JSON, allowNull: true })
  declare extra: Record<string, number | string> | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_worker_id" })
  declare createdByWorkerId: string | null;

  /** The worker's or person's name at the time of writing. */
  @Column({ type: DataType.STRING(255), allowNull: true, field: "author_name" })
  declare authorName: string | null;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  declare createdAt: Date;
}
