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
import type { VariantFormat } from "./enums.js";
import { ProjectModel } from "./Project.js";
import { PublicationModel } from "./Publication.js";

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

  /** ContentFormat[] (legacy; kept for older clients and openpost-app). */
  @AdminizerField({ title: "Formats", type: "json" })
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false })
  declare formats: string[];

  /** Target platforms (account ids of this project) when configured for this rubric/topic. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: string[];

  /** Ordered formats to make for each account (e.g. post, short, video, story, video_note). */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false, field: "variant_formats" })
  declare variantFormats: Record<string, VariantFormat[]>;

  /** Preselected in new publications and tasks. At most one per project. */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_default" })
  declare isDefault: boolean;

  /** A2: "accounts" (explicit list) | "rules" (dynamic audience routing). */
  @Default("accounts")
  @Column({ type: DataType.STRING(24), allowNull: false, field: "selection_mode" })
  declare selectionMode: "accounts" | "rules";

  /** A2: Audience routing rules (OR across rows, AND inside each row). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "audience_rules" })
  declare audienceRules: Array<{ audienceIds?: string[]; categories?: string[]; networks?: string[] }>;

  /** A2: Permanent exclusions at topic/rubric level. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "excluded_account_ids" })
  declare excludedAccountIds: string[];

  /** A2: Default formats per network for rule-matched accounts. */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false, field: "network_formats" })
  declare networkFormats: Record<string, VariantFormat[]>;

  /** Stage 4: Requested deliverables for first review ("text" | "image" | "video"). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "media_presets" })
  declare mediaPresets: string[];

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @HasMany(() => PublicationModel, { foreignKey: "rubricId", as: "publications" })
  declare publications?: PublicationModel[];

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
