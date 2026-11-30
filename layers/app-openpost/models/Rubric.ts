import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import { GQLModel } from "@nodeknit/app-graphql";
import {
  AutoIncrement,
  BelongsTo,
  Column,
  DataType,
  Default,
  ForeignKey,
  HasMany,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { ProjectModel } from "./Project.js";
import { PublicationModel } from "./Publication.js";
import { projectScopedAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: projectScopedAuthHandler,
})
@AdminizerModel({
  model: "Rubric",
  title: "Rubrics",
  icon: "label",
})
@Table({
  tableName: "rubrics",
  timestamps: true,
  underscored: true,
})
export class RubricModel extends Model {
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @AdminizerField({ title: "Project ID", type: "integer", required: true })
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @AdminizerField({ title: "Name", type: "string", required: true })
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @AdminizerField({ title: "Color", type: "color" })
  @Column({ type: DataType.STRING(24), allowNull: true })
  declare color: string | null;

  /** Topic prompt for the agent. Rubrics are shown as "Темы" in v2. */
  @AdminizerField({ title: "Prompt", type: "longtext" })
  @Column({ type: DataType.TEXT, allowNull: true })
  declare prompt: string | null;

  @AdminizerField({ title: "Expected output", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "expected_output" })
  declare expectedOutput: string | null;

  /** ContentFormat[] */
  @AdminizerField({ title: "Formats", type: "json" })
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false })
  declare formats: string[];

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @HasMany(() => PublicationModel, { foreignKey: "rubricId", as: "publications" })
  declare publications?: PublicationModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
