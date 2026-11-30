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
import { AccountModel } from "./Account.js";
import type { VariantStatus } from "./enums.js";
import { MediaFileModel } from "./MediaFile.js";
import { PublicationModel } from "./Publication.js";
import { publicationScopedAuthHandler } from "../services/AuthService.js";

function normalizeMediaUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }

  if (typeof value === "string" && value.trim().length > 0) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0
        );
      }
    } catch {
      return [];
    }
  }

  return [];
}

@GQLModel({
  authRequired: true,
  authHandler: publicationScopedAuthHandler,
})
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
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => PublicationModel)
  @AdminizerField({ title: "Publication ID", type: "integer", required: true })
  @Column({ type: DataType.BIGINT, allowNull: false, field: "publication_id" })
  declare publicationId: number;

  @ForeignKey(() => AccountModel)
  @AdminizerField({ title: "Account ID", type: "integer" })
  @Column({ type: DataType.BIGINT, allowNull: true, field: "account_id" })
  declare accountId: number | null;

  @AdminizerField({ title: "Content", type: "longtext", required: true })
  @Column({ type: DataType.TEXT, allowNull: false })
  declare content: string;

  @AdminizerField({ title: "Comment", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true })
  declare comment: string | null;

  @AdminizerField({ title: "Scheduled At", type: "datetime" })
  @Column({ type: DataType.DATE, allowNull: true, field: "scheduled_at" })
  declare scheduledAt: Date | null;

  @AdminizerField({ title: "Media URLs", type: "json" })
  @Default([])
  @Column({
    type: DataType.JSON,
    allowNull: false,
    field: "media_urls",
    get(this: PostVariantModel): string {
      const rawValue = this.getDataValue("mediaUrls");
      return JSON.stringify(normalizeMediaUrls(rawValue));
    },
    set(this: PostVariantModel, value: unknown): void {
      this.setDataValue("mediaUrls", normalizeMediaUrls(value));
    },
  })
  declare mediaUrls: string;

  @AdminizerField({ title: "Automation Flags", type: "json" })
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare automationFlags: Record<string, unknown>;

  // ---- v2: per-platform approval and publish result -------------------------------------

  @AdminizerField({ title: "Status", type: "string", required: true })
  @Default("pending_review")
  @Column({ type: DataType.STRING(32), allowNull: false })
  declare status: VariantStatus;

  /** Latest revision; `content`/`mediaUrls` mirror it. */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "current_revision_id" })
  declare currentRevisionId: number | null;

  /** The revision a human approved. A newer revision resets the approval. */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "approved_revision_id" })
  declare approvedRevisionId: number | null;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "approved_by_user_id" })
  declare approvedByUserId: number | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "approved_at" })
  declare approvedAt: Date | null;

  /** Media attached to the current revision, in order (MediaFile ids). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "media_ids" })
  declare mediaIds: number[];

  @AdminizerField({ title: "External URL", type: "string" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "external_url" })
  declare externalUrl: string | null;

  @Column({ type: DataType.BIGINT, allowNull: true, field: "screenshot_media_id" })
  declare screenshotMediaId: number | null;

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
