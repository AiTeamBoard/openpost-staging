import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";
import { PostTypeModel } from "./PostType.js";
import { RubricModel } from "./Rubric.js";

/**
 * A recurring brief: on each cron tick (project timezone) the scheduler creates a `generate`
 * task with a snapshot of the plan. The UI edits it as frequency/time/weekdays; stored as cron.
 */
@Table({ tableName: "content_plans", timestamps: true, underscored: true })
export class ContentPlanModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_active" })
  declare isActive: boolean;

  /** 5-field cron, e.g. `0 10 * * 1`, evaluated in the project's timezone. */
  @Column({ type: DataType.STRING(128), allowNull: false })
  declare cron: string;

  @Column({ type: DataType.TEXT, allowNull: false })
  declare brief: string;

  @ForeignKey(() => RubricModel)
  @Column({ type: DataType.UUID, allowNull: true, field: "topic_id" })
  declare topicId: string | null;

  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: string[];

  /**
   * When set, the plan's platforms are the type's platforms minus `excludedAccountIds`
   * (and follow later edits of the type); `accountIds` is then ignored.
   */
  @ForeignKey(() => PostTypeModel)
  @Column({ type: DataType.UUID, allowNull: true, field: "post_type_id" })
  declare postTypeId: string | null;

  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "excluded_account_ids" })
  declare excludedAccountIds: string[];

  /** The account made first on each run (null = the first one); see services/prototype.ts. */
  @Column({ type: DataType.UUID, allowNull: true, field: "prototype_account_id" })
  declare prototypeAccountId: string | null;

  /** Chunks (models/Chunk.ts) every run attaches, on top of the ones that match by their bindings. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "chunk_ids" })
  declare chunkIds: string[];

  /** Account id → VariantFormat the plan asks for there. */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false, field: "variant_formats" })
  declare variantFormats: Record<string, string>;

  /** A2: "accounts" (explicit list / type inheritance) | "rules" (audience routing / narrowing). */
  @Default("accounts")
  @Column({ type: DataType.STRING(24), allowNull: false, field: "selection_mode" })
  declare selectionMode: "accounts" | "rules";

  /** A2: Audience routing rules for standalone plans or narrowing rules when bound to a post type. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "audience_rules" })
  declare audienceRules: Array<{ audienceIds?: string[]; categories?: string[]; networks?: string[] }>;

  /** A2: Default formats per network. */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false, field: "network_formats" })
  declare networkFormats: Record<string, string[]>;

  /** Stage 4: Requested deliverables for first review ("text" | "image" | "video"). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "media_presets" })
  declare mediaPresets: string[];

  /** A3: Versioned snapshots of prior plan routing settings for rollback. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "rule_history" })
  declare ruleHistory: Array<Record<string, unknown>>;

  /** A2: Account ids resolved on the previous run (to record composition changes). */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "last_resolved_account_ids" })
  declare lastResolvedAccountIds: string[];

  /** ContentFormat[] */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false })
  declare formats: string[];

  /** How many ideas a run proposes; with `picks` > 1 or `ideas` > 1 the run offers ideas first (services/contentIdeas.ts). */
  @Default(1)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare ideas: number;

  /** How many of them become posts. */
  @Default(1)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare picks: number;

  /** Ask the human which ideas to take before writing. */
  @Default(true)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "ask_ideas" })
  declare askIdeas: boolean;

  /** Skills of the runner the agent must use for this plan (names), e.g. a feed collector. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare skills: string[] | null;

  /** What a run should be made with: { harness, model, effort } (services/exec.ts); null = the runner decides. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare exec: Record<string, unknown> | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "last_run_at" })
  declare lastRunAt: Date | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "next_run_at" })
  declare nextRunAt: Date | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  @BelongsTo(() => PostTypeModel, { foreignKey: "postTypeId", as: "postType" })
  declare postType?: PostTypeModel;

  @BelongsTo(() => RubricModel, { foreignKey: "topicId", as: "topic" })
  declare topic?: RubricModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
