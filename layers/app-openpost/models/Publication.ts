import { newId } from "./ids.js";
import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  HasMany,
  Model,
  PrimaryKey,
  Table,
  Default,
} from "sequelize-typescript";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import type { PostFormatPlan } from "../services/postTypes.js";
import { RubricModel } from "./Rubric.js";

@AdminizerModel({
  model: "Publication",
  title: "Publications",
  icon: "event_note",
})
@Table({
  tableName: "publications",
  timestamps: true,
  underscored: true,
})
export class PublicationModel extends Model {
  @AdminizerField({ title: "ID", type: "string", views: { add: false, edit: false } })
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @AdminizerField({ title: "Project ID", type: "string", required: true })
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  @ForeignKey(() => RubricModel)
  @AdminizerField({ title: "Rubric ID", type: "string" })
  @Column({ type: DataType.UUID, allowNull: true, field: "rubric_id" })
  declare rubricId: string | null;

  @AdminizerField({ title: "Name", type: "string", required: true })
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @AdminizerField({ title: "Scheduled At", type: "datetime" })
  @Column({ type: DataType.DATE, allowNull: true, field: "scheduled_at" })
  declare scheduledAt: Date | null;

  /** The content plan whose run made this post (its history for the next run). */
  @Column({ type: DataType.UUID, allowNull: true, field: "plan_id" })
  declare planId: string | null;

  /** The `generate` task that made it; one run may make several posts. */
  @Column({ type: DataType.UUID, allowNull: true, field: "origin_task_id" })
  declare originTaskId: string | null;

  @Column({ type: DataType.JSON, allowNull: true, field: "format_plan" })
  declare formatPlan: PostFormatPlan | null;

  /** Stage 3: Immutable snapshot of rules, targets, required outputs and chunk versions at launch. */
  @Column({ type: DataType.JSON, allowNull: true, field: "plan_snapshot" })
  declare planSnapshot: Record<string, unknown> | null;

  /** Stage 5: Confirmed per-post exclusions with reason, author and restore history. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "post_exclusions" })
  declare postExclusions: Array<Record<string, unknown>>;

  /** Stage 4: Optional editorial base draft on the audience language (no Telegram required). */
  @Column({ type: DataType.JSON, allowNull: true, field: "editorial_base" })
  declare editorialBase: Record<string, unknown> | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => RubricModel, { foreignKey: "rubricId", as: "rubric" })
  declare rubric?: RubricModel;

  @HasMany(() => PostVariantModel, { foreignKey: "publicationId", as: "variants" })
  declare variants?: PostVariantModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
