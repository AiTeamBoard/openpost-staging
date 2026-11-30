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
import { SOCIAL_NETWORKS, type SocialNetwork, type AccountCategory, type AccountPublishMode } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import { PublicationAccountModel } from "./PublicationAccount.js";
import { PublicationModel } from "./Publication.js";
import { projectScopedAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: projectScopedAuthHandler,
  excludeFields: ["credentials"],
})
@AdminizerModel({
  model: "Account",
  title: "Accounts",
  icon: "account_circle",
})
@Table({
  tableName: "accounts",
  timestamps: true,
  underscored: true,
})
export class AccountModel extends Model {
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

  @AdminizerField({
    title: "Social Network",
    type: "select",
    required: true,
  })
  @Column({
    type: DataType.ENUM(...Array.from(SOCIAL_NETWORKS)),
    allowNull: false,
    field: "social_network",
  })
  declare socialNetwork: SocialNetwork;

  @AdminizerField({ title: "Credentials", type: "json", required: true })
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare credentials: Record<string, unknown>;

  @AdminizerField({ title: "Is Active", type: "boolean", required: true })
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_active" })
  declare isActive: boolean;

  @AdminizerField({ title: "Category", type: "string", required: true })
  @Default("social")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare category: AccountCategory;

  /** Link to the page/channel/card. The agent logs in by it; we keep no logins. */
  @AdminizerField({ title: "URL", type: "string" })
  @Column({ type: DataType.TEXT, allowNull: true })
  declare url: string | null;

  @AdminizerField({ title: "What is posted", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "posting_description" })
  declare postingDescription: string | null;

  /** `agent` — the agent posts; `openpost` — our server posts via API with `credentials`. */
  @AdminizerField({ title: "Publish mode", type: "string", required: true })
  @Default("agent")
  @Column({ type: DataType.STRING(16), allowNull: false, field: "publish_mode" })
  declare publishMode: AccountPublishMode;

  /** Free text: "once, update on global changes", "daily", "per content plan". */
  @AdminizerField({ title: "Cadence", type: "string" })
  @Column({ type: DataType.STRING(255), allowNull: true })
  declare cadence: string | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @HasMany(() => PostVariantModel, { foreignKey: "accountId", as: "postVariants" })
  declare postVariants?: PostVariantModel[];

  @BelongsToMany(() => PublicationModel, () => PublicationAccountModel, "accountId", "publicationId")
  declare publications?: PublicationModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
