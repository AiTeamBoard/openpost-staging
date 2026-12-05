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
import { AccountModel } from "./Account.js";
import type { VariantFormat, VariantStatus } from "./enums.js";
import { MediaFileModel } from "./MediaFile.js";
import { PublicationModel } from "./Publication.js";

@AdminizerModel({
  model: "PostVariant",
  title: "Post Variants",
  icon: "article",
})
@Table({
  tableName: "post_variants",
  timestamps: true,
  underscored: true,
})
export class PostVariantModel extends Model {
  @AdminizerField({ title: "ID", type: "string", views: { add: false, edit: false } })
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => PublicationModel)
  @AdminizerField({ title: "Publication ID", type: "string", required: true })
  @Column({ type: DataType.UUID, allowNull: false, field: "publication_id" })
  declare publicationId: string;

  @ForeignKey(() => AccountModel)
  @AdminizerField({ title: "Account ID", type: "string" })
  @Column({ type: DataType.UUID, allowNull: true, field: "account_id" })
  declare accountId: string | null;

  @AdminizerField({ title: "Content", type: "longtext", required: true })
  @Column({ type: DataType.TEXT, allowNull: false })
  declare content: string;

  @AdminizerField({ title: "Scheduled At", type: "datetime" })
  @Column({ type: DataType.DATE, allowNull: true, field: "scheduled_at" })
  declare scheduledAt: Date | null;

  /**
   * Internal state of OpenPost's sender: the claim marker `openpostSend` (services/workflow/sender.ts).
   * Not shown in the admin: editing it by hand would break a send in progress.
   */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false, field: "automation_flags" })
  declare automationFlags: Record<string, unknown>;

  @AdminizerField({ title: "Status", type: "string", required: true })
  @Default("pending_review")
  @Column({ type: DataType.STRING(32), allowNull: false })
  declare status: VariantStatus;

  /** post | short | video | story | video_note (VARIANT_FORMATS; which ones a network has: services/formats.ts). */
  @AdminizerField({ title: "Format", type: "string", required: true })
  @Default("post")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare format: VariantFormat;

  /** Latest revision; `content`/`mediaIds` mirror it. */
  @Column({ type: DataType.UUID, allowNull: true, field: "current_revision_id" })
  declare currentRevisionId: string | null;

  /** The revision a human approved. A newer revision resets the approval. */
  @Column({ type: DataType.UUID, allowNull: true, field: "approved_revision_id" })
  declare approvedRevisionId: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "approved_by_user_id" })
  declare approvedByUserId: number | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "approved_at" })
  declare approvedAt: Date | null;

  /** Media attached to the current revision, in order (MediaFile ids). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "media_ids" })
  declare mediaIds: string[];

  @AdminizerField({ title: "External URL", type: "string" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "external_url" })
  declare externalUrl: string | null;

  @Column({ type: DataType.UUID, allowNull: true, field: "screenshot_media_id" })
  declare screenshotMediaId: string | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "published_at" })
  declare publishedAt: Date | null;

  /** When it goes out on the platform (status `scheduled`): agent-queued or OpenPost's sender. */
  @Column({ type: DataType.DATE, allowNull: true, field: "platform_scheduled_at" })
  declare platformScheduledAt: Date | null;

  @AdminizerField({ title: "Error reason", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "error_reason" })
  declare errorReason: string | null;

  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "needs_human" })
  declare needsHuman: boolean;

  @BelongsTo(() => PublicationModel, { foreignKey: "publicationId", as: "publication" })
  declare publication?: PublicationModel;

  @BelongsTo(() => AccountModel, { foreignKey: "accountId", as: "account" })
  declare account?: AccountModel;

  @HasMany(() => MediaFileModel, { foreignKey: "variantId", as: "mediaFiles" })
  declare mediaFiles?: MediaFileModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
