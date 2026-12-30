import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import { AgentTaskModel } from "./AgentTask.js";

export const QUESTION_STATUSES = ["open", "answered", "cancelled"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export interface QuestionOption {
  label: string;
  description: string | null;
  /** Ticked in advance: what the agent expects the human to choose. */
  recommended?: boolean;
}

export interface QuestionAnswer {
  /** Labels of the chosen options. */
  selected: string[];
  /** Free text: the human's own answer or a note to the chosen option. */
  text: string | null;
}

/**
 * A question the agent asks a human while working on a task («Какой вариант слайда?»), with
 * optional answer options. The human answers in the UI (task card, publication editor, bell);
 * the agent waits for it (openpost.tasks.question) or gets it with the task context next time.
 */
@Table({ tableName: "agent_task_questions", timestamps: true, underscored: true })
export class AgentTaskQuestionModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => AgentTaskModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "task_id" })
  declare taskId: string;

  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  /** The worker that asked. */
  @Column({ type: DataType.UUID, allowNull: true, field: "worker_id" })
  declare workerId: string | null;

  /** Short chip: «Слайд 6». */
  @Column({ type: DataType.STRING(64), allowNull: true })
  declare header: string | null;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare question: string;

  @Default([])
  @Column({ type: DataType.JSON, allowNull: false })
  declare options: QuestionOption[];

  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "multi_select" })
  declare multiSelect: boolean;

  /** `ideas` = which ideas of a content plan run to write; null = an ordinary question. */
  @Column({ type: DataType.STRING(16), allowNull: true })
  declare kind: string | null;

  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "allow_other" })
  declare allowOther: boolean;

  @Default("open")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: QuestionStatus;

  @Column({ type: DataType.JSON, allowNull: true })
  declare answer: QuestionAnswer | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "answered_by_user_id" })
  declare answeredByUserId: number | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "answered_at" })
  declare answeredAt: Date | null;

  @BelongsTo(() => AgentTaskModel, { foreignKey: "taskId", as: "task" })
  declare task?: AgentTaskModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
