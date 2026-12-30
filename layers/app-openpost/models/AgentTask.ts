import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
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
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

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
  @Column({ type: DataType.UUID, allowNull: true, field: "plan_id" })
  declare planId: string | null;

  @ForeignKey(() => PublicationModel)
  @Column({ type: DataType.UUID, allowNull: true, field: "publication_id" })
  declare publicationId: string | null;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.UUID, allowNull: true, field: "variant_id" })
  declare variantId: string | null;

  /** Target accounts for generate; one account for revise/publish. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: string[];

  /** Snapshot at creation (plan, topic, formats, project prompt…). */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare payload: Record<string, unknown>;

  /** Not before this time (publish tasks: max(approval, scheduledAt)). */
  @Column({ type: DataType.DATE, allowNull: false, field: "run_at" })
  declare runAt: Date;

  @ForeignKey(() => AgentWorkerModel)
  @Column({ type: DataType.UUID, allowNull: true, field: "worker_id" })
  declare workerId: string | null;

  /** If set, only this worker may claim it (reassign). */
  @Column({ type: DataType.UUID, allowNull: true, field: "assigned_worker_id" })
  declare assignedWorkerId: string | null;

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

  /** What a human asked this run to use: { harness, model, effort }; null = the runner decides. */
  @Column({ type: DataType.JSON, allowNull: true, field: "requested_exec" })
  declare requestedExec: Record<string, unknown> | null;

  /** What the runner actually used in the current attempt: { harness, model, effort } (services/exec.ts); reset on claim. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare exec: Record<string, unknown> | null;

  @Column({ type: DataType.JSON, allowNull: true })
  declare result: Record<string, unknown> | null;

  @Column({ type: DataType.TEXT, allowNull: true, field: "last_error" })
  declare lastError: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "created_by_user_id" })
  declare createdByUserId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "created_by_worker_id" })
  declare createdByWorkerId: string | null;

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
