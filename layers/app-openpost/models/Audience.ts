import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, ForeignKey, Model, PrimaryKey, Table, Default } from "sequelize-typescript";
import { ProjectModel } from "./Project.js";

/**
 * «Аудитория»: who a group of the project's platforms speaks to — e.g. «Англоговорящие рестораторы»,
 * «Интеграторы». It owns the language: every account of the audience posts in it (the account keeps a
 * copy in `accounts.language`, written only by services/audiences.ts). The description tells the agent
 * who these people are and how to talk to them.
 */
@Table({ tableName: "audiences", timestamps: true, underscored: true })
export class AudienceModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => ProjectModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "project_id" })
  declare projectId: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  /** Who they are, what matters to them, tone — passed to the agent with every account of the audience. */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare description: string | null;

  /** Lowercase language code (ru, en, pt-br); null = not set. */
  @Column({ type: DataType.STRING(16), allowNull: true })
  declare language: string | null;

  @BelongsTo(() => ProjectModel, { foreignKey: "projectId", as: "project" })
  declare project?: ProjectModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
