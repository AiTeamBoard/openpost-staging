import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import { AccountModel } from "./Account.js";

/**
 * One measurement of a project account/channel at `measuredAt`: subscribers, total publications, channel views,
 * period reach, and platform-specific counters in `extra` (e.g. Docker Hub pull_count, GitHub stars).
 * null = not reported/unavailable, 0 = real zero. services/accountStats.ts.
 */
@Table({ tableName: "account_stats", timestamps: true, updatedAt: false, underscored: true })
export class AccountStatModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => AccountModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "account_id" })
  declare accountId: string;

  /** The collect_stats task that brought it, if any. */
  @Column({ type: DataType.UUID, allowNull: true, field: "task_id" })
  declare taskId: string | null;

  @Column({ type: DataType.DATE, allowNull: false, field: "measured_at" })
  declare measuredAt: Date;

  /** cabinet (the platform's statistics) | public (the open page) | api. */
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare source: string;

  /** The page link at the time of measuring. */
  @Column({ type: DataType.STRING(2048), allowNull: true })
  declare url: string | null;

  /** Subscribers / members / followers. */
  @Column({ type: DataType.INTEGER, allowNull: true })
  declare subscribers: number | null;

  /** Total number of posts on the channel, if reported. */
  @Column({ type: DataType.INTEGER, allowNull: true, field: "posts_count" })
  declare postsCount: number | null;

  /** Cumulative channel views (e.g. YouTube), if reported. */
  @Column({ type: DataType.INTEGER, allowNull: true, field: "views_total" })
  declare viewsTotal: number | null;

  /** Account reach over a period from cabinet analytics, if reported. */
  @Column({ type: DataType.INTEGER, allowNull: true, field: "reach_period" })
  declare reachPeriod: number | null;

  /** Platform-specific counters (pull_count, stars, online_members, …). */
  @Column({ type: DataType.JSON, allowNull: true })
  declare extra: Record<string, number | string> | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  declare note: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_worker_id" })
  declare createdByWorkerId: string | null;

  @Column({ type: DataType.STRING(255), allowNull: true, field: "author_name" })
  declare authorName: string | null;

  @BelongsTo(() => AccountModel, { foreignKey: "accountId", as: "account" })
  declare account?: AccountModel;

  declare createdAt: Date;
}
