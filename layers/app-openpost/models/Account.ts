import { newId } from "./ids.js";
import { AdminizerField, AdminizerModel } from "@nodeknit/app-adminizer";
import {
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
import { SOCIAL_NETWORKS, type SocialNetwork, type AccountCategory, type AccountPublishMode, type FeedbackCheck } from "./enums.js";
import { AudienceModel } from "./Audience.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";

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
  @AdminizerField({ title: "ID", type: "string", views: { add: false, edit: false } })
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @AdminizerField({ title: "Project ID", type: "string", required: true })
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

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

  /**
   * Our own channel, group or page. false — someone else's community or feed we only post into: its subscribers are
   * not ours and are neither collected nor counted; the reach of our posts there is.
   */
  @AdminizerField({ title: "Own channel", type: "boolean", required: true })
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_own" })
  declare isOwn: boolean;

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

  /** `agent` — the agent posts; `openpost` — our server posts via API with `credentials`; `human` — only a person. */
  @AdminizerField({ title: "Publish mode", type: "string", required: true })
  @Default("agent")
  @Column({ type: DataType.STRING(16), allowNull: false, field: "publish_mode" })
  declare publishMode: AccountPublishMode;

  /** Free text: "once, update on global changes", "daily", "per content plan". */
  @AdminizerField({ title: "Cadence", type: "string" })
  @Column({ type: DataType.STRING(255), allowNull: true })
  declare cadence: string | null;

  /** The audience the account speaks to (models/Audience.ts); null = none chosen. */
  @ForeignKey(() => AudienceModel)
  @Column({ type: DataType.UUID, allowNull: true, field: "audience_id" })
  declare audienceId: string | null;

  /**
   * Language of the account's posts — a copy of its audience's language, written only by
   * services/audiences.ts (null without an audience). Never set it directly.
   */
  @AdminizerField({ title: "Language", type: "string", views: { add: false, edit: false } })
  @Column({ type: DataType.STRING(16), allowNull: true })
  declare language: string | null;

  /** IANA timezone of the account's audience. Null = the project's timezone. */
  @AdminizerField({ title: "Timezone", type: "string" })
  @Column({ type: DataType.STRING(64), allowNull: true })
  declare timezone: string | null;

  /** Best posting time "HH:MM" in the account's timezone. Null = any time. */
  @AdminizerField({ title: "Post time", type: "string" })
  @Column({ type: DataType.STRING(5), allowNull: true, field: "post_time" })
  declare postTime: string | null;

  /** How often the agent checks comments/reviews here (FEEDBACK_CHECKS). */
  @AdminizerField({ title: "Feedback check", type: "string", required: true })
  @Default("off")
  @Column({ type: DataType.STRING(16), allowNull: false, field: "feedback_check" })
  declare feedbackCheck: FeedbackCheck;

  /** Next `check_feedback` task (scheduler). Null = off / not computed yet. */
  @Column({ type: DataType.DATE, allowNull: true, field: "feedback_next_at" })
  declare feedbackNextAt: Date | null;

  /** When the last `check_feedback` task was created. */
  @Column({ type: DataType.DATE, allowNull: true, field: "feedback_last_at" })
  declare feedbackLastAt: Date | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => AudienceModel, { foreignKey: "audienceId", as: "audience" })
  declare audience?: AudienceModel;

  @HasMany(() => PostVariantModel, { foreignKey: "accountId", as: "postVariants" })
  declare postVariants?: PostVariantModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
