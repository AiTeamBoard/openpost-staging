import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import { GQLModel } from "@nodeknit/app-graphql";
import {
  AutoIncrement,
  BelongsTo,
  Column,
  DataType,
  Default,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { ProjectModel } from "./Project.js";
import { projectScopedAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: projectScopedAuthHandler,
  excludeFields: ["secret"],
})
@AdminizerModel({
  model: "WebhookSubscription",
  title: "Webhook Subscriptions",
  icon: "webhook",
})
@Table({
  tableName: "webhook_subscriptions",
  timestamps: true,
  underscored: true,
})
export class WebhookSubscriptionModel extends Model {
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @AdminizerField({ title: "Project ID", type: "integer", required: true })
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @AdminizerField({ title: "URL", type: "string", required: true })
  @Column({ type: DataType.TEXT, allowNull: false })
  declare url: string;

  @AdminizerField({ title: "Secret", type: "password" })
  @Column({ type: DataType.STRING(255), allowNull: true })
  declare secret: string | null;

  @AdminizerField({ title: "Events", type: "json", required: true })
  @Default(["publication.updated"])
  @Column({ type: DataType.JSON, allowNull: false })
  declare events: string[];

  @AdminizerField({ title: "Is Active", type: "boolean", required: true })
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_active" })
  declare isActive: boolean;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
