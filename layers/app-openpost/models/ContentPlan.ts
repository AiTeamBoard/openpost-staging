import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, AutoIncrement, Table } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";
import { RubricModel } from "./Rubric.js";

/**
 * A recurring brief: on each cron tick (project timezone) the scheduler creates a `generate`
 * task with a snapshot of the plan. The UI edits it as frequency/time/weekdays; stored as cron.
 */
@Table({ tableName: "content_plans", timestamps: true, underscored: true })
export class ContentPlanModel extends Model {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_active" })
  declare isActive: boolean;

  /** 5-field cron, e.g. `0 10 * * 1`, evaluated in the project's timezone. */
  @Column({ type: DataType.STRING(128), allowNull: false })
  declare cron: string;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare brief: string;

  @ForeignKey(() => RubricModel)
  @Column({ type: DataType.BIGINT, allowNull: true, field: "topic_id" })
  declare topicId: number | null;

  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: number[];

  /** ContentFormat[] */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false })
  declare formats: string[];

  @Column({ type: DataType.DATE, allowNull: true, field: "last_run_at" })
  declare lastRunAt: Date | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "next_run_at" })
  declare nextRunAt: Date | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => RubricModel, { foreignKey: "topicId", as: "topic" })
  declare topic?: RubricModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
