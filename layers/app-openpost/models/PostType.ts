import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { VariantFormat } from "./enums.js";
import { ProjectModel } from "./Project.js";

/**
 * «Тип поста»: a named, pre-configured set of the project's platforms (e.g. «Анонс»). It has no
 * language: each platform writes in its audience's language (models/Audience.ts).
 * Choosing it in a new publication, task or content plan fills the platforms; a single post
 * may then switch some of them off. A plan bound to a type follows later edits of the type.
 */
@Table({ tableName: "post_types", timestamps: true, underscored: true })
export class PostTypeModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  /** What kind of post this is — passed to the agent (e.g. «короткий анонс события»). */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare description: string | null;


  /** The platforms (account ids of this project) the type publishes to. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: string[];

  /** Formats to make for each account, in order. */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false, field: "variant_formats" })
  declare variantFormats: Record<string, VariantFormat[]>;

  /** A2: "accounts" (explicit list) | "rules" (dynamic audience routing). */
  @Default("accounts")
  @Column({ type: DataType.STRING(24), allowNull: false, field: "selection_mode" })
  declare selectionMode: "accounts" | "rules";

  /** A2: Audience routing rules (OR across rows, AND inside each row). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "audience_rules" })
  declare audienceRules: Array<{ audienceIds?: string[]; categories?: string[]; networks?: string[] }>;

  /** A2: Permanent exclusions at post-type level. */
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

  /** Preselected in new publications and tasks. At most one per project. */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_default" })
  declare isDefault: boolean;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
