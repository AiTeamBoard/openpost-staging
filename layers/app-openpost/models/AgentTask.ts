import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, AutoIncrement, Table } from "sequelize-typescript";
import type { TaskStatus, TaskType } from "./enums.js";
import { AgentWorkerModel } from "./AgentWorker.js";
import { ContentPlanModel } from "./ContentPlan.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import { PublicationModel } from "./Publication.js";

/**
 * A unit of work for an agent: generate / revise / publish / update_listing.
 * Claimed with a lease (`lockedUntil`), kept alive by heartbeat; an expired lease returns the
 * task to `pending`. A human can do the same work in the UI (then the task is closed by them).
 */
@Table({ tableName: "agent_tasks", timestamps: true, underscored: true })
export class AgentTaskModel extends Model {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @Column({ type: DataType.STRING(32), allowNull: false })
  declare type: TaskType;

  @Default("pending")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: TaskStatus;

  /** Short human title ("Блог: экспертная статья — 2026-12-01"). */
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare title: string;

  /** What to do: plan brief, reviewer comment for revise, etc. */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare instructions: string | null;

  @ForeignKey(() => ContentPlanModel)
  @Column({ type: DataType.BIGINT, allowNull: true, field: "plan_id" })
  declare planId: number | null;

  @ForeignKey(() => PublicationModel)
  @Column({ type: DataType.BIGINT, allowNull: true, field: "publication_id" })
  declare publicationId: number | null;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.BIGINT, allowNull: true, field: "variant_id" })
  declare variantId: number | null;

  /** Target accounts for generate; one account for revise/publish. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: number[];

  /** Snapshot at creation (plan, topic, formats, project prompt…). */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare payload: Record<string, unknown>;

  /** Not before this time (publish tasks: max(approval, scheduledAt)). */
  @Column({ type: DataType.DATE, allowNull: false, field: "run_at" })
  declare runAt: Date;

  @ForeignKey(() => AgentWorkerModel)
  @Column({ type: DataType.BIGINT, allowNull: true, field: "worker_id" })
  declare workerId: number | null;

  /** If set, only this worker may claim it (reassign). */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "assigned_worker_id" })
  declare assignedWorkerId: number | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "claimed_at" })
  declare claimedAt: Date | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "locked_until" })
  declare lockedUntil: Date | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "heartbeat_at" })
  declare heartbeatAt: Date | null;

  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare attempt: number;

  @Default(3)
  @Column({ type: DataType.INTEGER, allowNull: false, field: "max_attempts" })
  declare maxAttempts: number;

  /** The agent's stage plan and where it is now (TaskProgress); reset on every claim. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare progress: Record<string, unknown> | null;

  @Column({ type: DataType.JSON, allowNull: true })
  declare result: Record<string, unknown> | null;

  @Column({ type: DataType.TEXT, allowNull: true, field: "last_error" })
  declare lastError: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: number | null;

  @Column({ type: DataType.BIGINT, allowNull: true, field: "created_by_worker_id" })
  declare createdByWorkerId: number | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "finished_at" })
  declare finishedAt: Date | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => ContentPlanModel, { foreignKey: "planId", as: "plan" })
  declare plan?: ContentPlanModel;

  @BelongsTo(() => PublicationModel, { foreignKey: "publicationId", as: "publication" })
  declare publication?: PublicationModel;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  @BelongsTo(() => AgentWorkerModel, { foreignKey: "workerId", as: "worker" })
  declare worker?: AgentWorkerModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
