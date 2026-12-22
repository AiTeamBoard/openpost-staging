import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, HasMany, Model, PrimaryKey, Table } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";

export const CONSULT_STATUSES = ["open", "closed"] as const;
export type ConsultStatus = (typeof CONSULT_STATUSES)[number];
export const CONSULT_FROM = ["chatgpt", "worker", "human"] as const;
export type ConsultFrom = (typeof CONSULT_FROM)[number];

/**
 * A conversation of an outside agent (ChatGPT) with the project's agent («Беседа»): ChatGPT asks, the agent looks
 * into the project and answers, a person may join. Not a task: it never enters the task queue. The agent only reads
 * here — every change to the project goes through OpenPost (its tools or a task). services/consult.ts.
 */
@Table({ tableName: "consult_threads", timestamps: true, underscored: true })
export class ConsultThreadModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  /** The asking connection's worker (ChatGPT's agent); null when a person opened it. */
  @Column({ type: DataType.UUID, allowNull: true, field: "opened_by_worker_id" })
  declare openedByWorkerId: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "opened_by_user_id" })
  declare openedByUserId: number | null;

  /** The agent that answers; sticky, so one session keeps the context. */
  @Column({ type: DataType.UUID, allowNull: true, field: "worker_id" })
  declare workerId: string | null;

  @Default("open")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: ConsultStatus;

  /** The first question, shortened. */
  @Column({ type: DataType.STRING(255), allowNull: true })
  declare title: string | null;

  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false, field: "last_seq" })
  declare lastSeq: number;

  /** Who wrote last. */
  @Column({ type: DataType.STRING(16), allowNull: true, field: "last_from" })
  declare lastFrom: ConsultFrom | null;

  /** seq of the last message from ChatGPT or a person. */
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false, field: "last_asker_seq" })
  declare lastAskerSeq: number;

  /**
   * The agent's answers cover the asker's messages up to this seq. lastAskerSeq > answeredSeq → the agent owes an answer
   * (a question that came while the agent was answering the previous one stays owed).
   */
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false, field: "answered_seq" })
  declare answeredSeq: number;

  /** The answering agent holds the thread until then (consult.next → consult.reply). */
  @Column({ type: DataType.DATE, allowNull: true, field: "lease_until" })
  declare leaseUntil: Date | null;

  /** The runner's session (e.g. Claude Code session id) to resume the same context. */
  @Column({ type: DataType.STRING(255), allowNull: true, field: "runner_session_id" })
  declare runnerSessionId: string | null;

  @Column({ type: DataType.DATE, allowNull: false, field: "last_activity_at" })
  declare lastActivityAt: Date;

  @Column({ type: DataType.DATE, allowNull: true, field: "closed_at" })
  declare closedAt: Date | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @HasMany(() => ConsultMessageModel, { foreignKey: "threadId", as: "messages" })
  declare messages?: ConsultMessageModel[];

  declare createdAt: Date;
  declare updatedAt: Date;
}

/** One message of a conversation. Immutable. */
@Table({ tableName: "consult_messages", timestamps: true, updatedAt: false, underscored: true })
export class ConsultMessageModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ConsultThreadModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "thread_id" })
  declare threadId: string;

  /** 1, 2, 3… within the thread. */
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare seq: number;

  @Column({ type: DataType.STRING(16), allowNull: false })
  declare from: ConsultFrom;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare text: string;

  @Column({ type: DataType.UUID, allowNull: true, field: "author_worker_id" })
  declare authorWorkerId: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "author_user_id" })
  declare authorUserId: number | null;

  @Column({ type: DataType.STRING(255), allowNull: true, field: "author_name" })
  declare authorName: string | null;

  @BelongsTo(() => ConsultThreadModel, { foreignKey: "threadId", as: "thread" })
  declare thread?: ConsultThreadModel;

  declare createdAt: Date;
}
