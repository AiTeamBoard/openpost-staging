import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import { GQLModel } from "@nodeknit/app-graphql";
import {
  AutoIncrement,
  Column,
  DataType,
  Default,
  HasMany,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import type { ModelStatic, Sequelize } from "sequelize";
import { AccountModel } from "./Account.js";
import { MediaFileModel } from "./MediaFile.js";
import { PublicationModel } from "./Publication.js";
import { RubricModel } from "./Rubric.js";
import { WebhookSubscriptionModel } from "./WebhookSubscription.js";
import { projectAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: projectAuthHandler,
  // `owner` points to adminizer's UserAP, which has no GraphQL type; clients get `ownerId`.
  excludeFields: ["owner"],
})
@AdminizerModel({
  model: "Project",
  title: "Projects",
  icon: "folder",
})
@Table({
  tableName: "projects",
  timestamps: true,
  underscored: true,
})
export class ProjectModel extends Model {
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @AdminizerField({ title: "Name", type: "string", required: true })
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @AdminizerField({ title: "Timezone", type: "string", required: true })
  @Default("UTC")
  @Column({ type: DataType.STRING(128), allowNull: false })
  declare timezone: string;

  @AdminizerField({ title: "Settings", type: "json" })
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare settings: Record<string, unknown>;

  @AdminizerField({ title: "Description", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true })
  declare description: string | null;

  /** The project's main brief for the agent: tone, audience, what not to do. */
  @AdminizerField({ title: "Agent prompt", type: "longtext" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "agent_prompt" })
  declare agentPrompt: string | null;

  /** UserAP.id — the owner. The `owner` association is wired in associate(), from mount(). */
  @Column({ type: DataType.INTEGER, allowNull: true, field: "owner_id" })
  declare ownerId: number | null;
  declare owner?: Model;

  @HasMany(() => AccountModel, { foreignKey: "projectId", as: "accounts" })
  declare accounts?: AccountModel[];

  @HasMany(() => RubricModel, { foreignKey: "projectId", as: "rubrics" })
  declare rubrics?: RubricModel[];

  @HasMany(() => PublicationModel, { foreignKey: "projectId", as: "publications" })
  declare publications?: PublicationModel[];

  @HasMany(() => WebhookSubscriptionModel, {
    foreignKey: "projectId",
    as: "webhookSubscriptions",
  })
  declare webhookSubscriptions?: WebhookSubscriptionModel[];

  @HasMany(() => MediaFileModel, { foreignKey: "projectId", as: "mediaFiles" })
  declare mediaFiles?: MediaFileModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;

  /** Adminizer owns the users (`UserAP`); the model exists only after app-adminizer mounted. */
  static associate(sequelize: Sequelize): void {
    if (this.associations.owner) return;
    const UserAP = sequelize.model("UserAP") as ModelStatic<Model>;
    this.belongsTo(UserAP, { foreignKey: "ownerId", as: "owner" });
  }
}
