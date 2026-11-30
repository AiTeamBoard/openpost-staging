import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import { GQLModel } from "@nodeknit/app-graphql";
import {
  AutoIncrement,
  BelongsTo,
  BelongsToMany,
  Column,
  DataType,
  Default,
  ForeignKey,
  HasMany,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { PUBLICATION_STATUSES, type PublicationStatus } from "./enums.js";
import { AccountModel } from "./Account.js";
import { JobModel } from "./Job.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import { PublicationAccountModel } from "./PublicationAccount.js";
import { RubricModel } from "./Rubric.js";
import { projectScopedAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: projectScopedAuthHandler,
})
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

  @AdminizerField({
    title: "Status",
    type: "select",
    required: true,
  })
  @Default("draft")
  @Column({
    type: DataType.ENUM(...Array.from(PUBLICATION_STATUSES)),
    allowNull: false,
  })
  declare status: PublicationStatus;

  @AdminizerField({ title: "Statistics", type: "json" })
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare statistics: Record<string, unknown>;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => RubricModel, { foreignKey: "rubricId", as: "rubric" })
  declare rubric?: RubricModel;

  @HasMany(() => PostVariantModel, { foreignKey: "publicationId", as: "variants" })
  declare variants?: PostVariantModel[];

  @HasMany(() => JobModel, { foreignKey: "publicationId", as: "jobs" })
  declare jobs?: JobModel[];

  @BelongsToMany(() => AccountModel, () => PublicationAccountModel, "publicationId", "accountId")
  declare accounts?: AccountModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
