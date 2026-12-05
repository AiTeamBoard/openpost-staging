import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { ActorType } from "./enums.js";
import { AgentTaskModel } from "./AgentTask.js";

/**
 * status — written by OpenPost (created, claimed, done, failed…); plan / progress — reported by the agent;
 * question — the agent asked a human; answer — the human answered.
 */
export const TASK_LOG_KINDS = ["status", "plan", "progress", "question", "answer"] as const;
export type TaskLogKind = (typeof TASK_LOG_KINDS)[number];

export const TASK_LOG_LEVELS = ["info", "warn", "error"] as const;
export type TaskLogLevel = (typeof TASK_LOG_LEVELS)[number];

/**
 * The task's work log: what the agent is doing right now («собираю голос», «монтирую»…) and the
 * task's lifecycle (created → claimed → done). Append-only; kept across attempts (`attempt`).
 */
@Table({ tableName: "agent_task_logs", timestamps: true, updatedAt: false, underscored: true })
export class AgentTaskLogModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => AgentTaskModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "task_id" })
  declare taskId: string;

  /** Denormalized for live updates and project scoping. */
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  /** The task's attempt this entry belongs to (0 = before the first claim). */
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare attempt: number;

  @Column({ type: DataType.STRING(16), allowNull: false })
  declare kind: TaskLogKind;

  @Default("info")
  @Column({ type: DataType.STRING(8), allowNull: false })
  declare level: TaskLogLevel;

  /** Stage key the entry is about (progress), or the new task status (status entries). */
  @Column({ type: DataType.STRING(64), allowNull: true })
  declare stage: string | null;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare message: string;

  @Column({ type: DataType.INTEGER, allowNull: true })
  declare percent: number | null;

  @Column({ type: DataType.JSON, allowNull: true })
  declare data: Record<string, unknown> | null;

  @Column({ type: DataType.STRING(16), allowNull: false, field: "actor_type" })
  declare actorType: ActorType;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "user_id" })
  declare userId: number | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "worker_id" })
  declare workerId: string | null;

  @BelongsTo(() => AgentTaskModel, { foreignKey: "taskId", as: "task" })
  declare task?: AgentTaskModel;

  declare createdAt: Date;
}
