import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, AutoIncrement, Table } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";

/**
 * «Тип поста»: a named, pre-configured set of the project's platforms (e.g. «Анонс · RU»).
 * Choosing it in a new publication, task or content plan fills the platforms; a single post
 * may then switch some of them off. A plan bound to a type follows later edits of the type.
 */
@Table({ tableName: "post_types", timestamps: true, underscored: true })
export class PostTypeModel extends Model {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "project_id" })
  declare projectId: number;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  /** What kind of post this is — passed to the agent (e.g. «короткий анонс события»). */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare description: string | null;

  /** Lowercase language code (ru, en, pt-br); null = any. */
  @Column({ type: DataType.STRING(16), allowNull: true })
  declare language: string | null;

  /** The platforms (account ids of this project) the type publishes to. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "account_ids" })
  declare accountIds: number[];

  /** Preselected in new publications and tasks. At most one per project. */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "is_default" })
  declare isDefault: boolean;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
