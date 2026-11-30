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
import type { MediaKind, MediaSource, MediaStatus } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import { projectScopedAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: projectScopedAuthHandler,
})
@AdminizerModel({
  model: "MediaFile",
  title: "Media Files",
  icon: "photo",
})
@Table({
  tableName: "media_files",
  timestamps: true,
  underscored: true,
})
export class MediaFileModel extends Model {
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @AdminizerField({ title: "Project ID", type: "integer", required: true })
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @ForeignKey(() => PostVariantModel)
  @AdminizerField({ title: "Variant ID", type: "integer" })
  @Column({ type: DataType.BIGINT, allowNull: true, field: "variant_id" })
  declare variantId: number | null;

  @AdminizerField({ title: "Name", type: "string", required: true })
  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @AdminizerField({ title: "File URL", type: "string", required: true })
  @Column({ type: DataType.TEXT, allowNull: false, field: "file_url" })
  declare fileUrl: string;

  @AdminizerField({ title: "Preview URL", type: "string" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "preview_url" })
  declare previewUrl: string | null;

  @AdminizerField({ title: "MIME Type", type: "string", required: true })
  @Column({ type: DataType.STRING(128), allowNull: false, field: "mime_type" })
  declare mimeType: string;

  @AdminizerField({ title: "Size", type: "integer", required: true })
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare size: number;

  @AdminizerField({ title: "Metadata", type: "json" })
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare metadata: Record<string, unknown>;

  @AdminizerField({ title: "Kind", type: "string", required: true })
  @Default("image")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare kind: MediaKind;

  @AdminizerField({ title: "Source", type: "string", required: true })
  @Default("user")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare source: MediaSource;

  @AdminizerField({ title: "Generation prompt", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "generation_prompt" })
  declare generationPrompt: string | null;

  /** Path relative to MEDIA_ROOT (data/media): `<projectId>/<yyyy-mm>/<uuid>.<ext>`. */
  @AdminizerField({ title: "Storage path", type: "string" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "storage_path" })
  declare storagePath: string | null;

  /** `pending` while an upload slot waits for the bytes. */
  @AdminizerField({ title: "Status", type: "string", required: true })
  @Default("ready")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: MediaStatus;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
