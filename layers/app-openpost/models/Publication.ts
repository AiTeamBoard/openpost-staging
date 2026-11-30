import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import {
  AutoIncrement,
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  HasMany,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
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
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @AdminizerField({ title: "Project ID", type: "integer", required: true })
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @ForeignKey(() => RubricModel)
  @AdminizerField({ title: "Rubric ID", type: "integer" })
  @Column({ type: DataType.BIGINT, allowNull: true, field: "rubric_id" })
  declare rubricId: number | null;

  @AdminizerField({ title: "Name", type: "string", required: true })
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @AdminizerField({ title: "Scheduled At", type: "datetime" })
  @Column({ type: DataType.DATE, allowNull: true, field: "scheduled_at" })
  declare scheduledAt: Date | null;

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
