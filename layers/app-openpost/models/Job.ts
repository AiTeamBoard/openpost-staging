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
import { JOB_STATUSES, JOB_TYPES, type JobStatus, type JobType } from "./enums.js";
import { AccountModel } from "./Account.js";
import { PublicationModel } from "./Publication.js";
import { publicationScopedAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: publicationScopedAuthHandler,
})
@AdminizerModel({
  model: "Job",
  title: "Jobs",
  icon: "schedule",
})
@Table({
  tableName: "jobs",
  timestamps: true,
  underscored: true,
})
export class JobModel extends Model {
  @AdminizerField({ title: "ID", type: "integer", views: { add: false, edit: false } })
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @AdminizerField({ title: "Type", type: "select", required: true })
  @Column({ type: DataType.ENUM(...Array.from(JOB_TYPES)), allowNull: false })
  declare type: JobType;

  @ForeignKey(() => PublicationModel)
  @AdminizerField({ title: "Publication ID", type: "integer", required: true })
  @Column({ type: DataType.BIGINT, allowNull: false, field: "publication_id" })
  declare publicationId: number;

  @ForeignKey(() => AccountModel)
  @AdminizerField({ title: "Account ID", type: "integer" })
  @Column({ type: DataType.BIGINT, allowNull: true, field: "account_id" })
  declare accountId: number | null;

  @AdminizerField({ title: "Run At", type: "datetime", required: true })
  @Column({ type: DataType.DATE, allowNull: false, field: "run_at" })
  declare runAt: Date;

  @AdminizerField({ title: "Status", type: "select", required: true })
  @Default("pending")
  @Column({ type: DataType.ENUM(...Array.from(JOB_STATUSES)), allowNull: false })
  declare status: JobStatus;

  @AdminizerField({ title: "Attempt", type: "integer", required: true })
  @Default(0)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare attempt: number;

  @AdminizerField({ title: "Max Attempts", type: "integer", required: true })
  @Default(3)
  @Column({ type: DataType.INTEGER, allowNull: false, field: "max_attempts" })
  declare maxAttempts: number;

  @AdminizerField({ title: "Locked Until", type: "datetime" })
  @Column({ type: DataType.DATE, allowNull: true, field: "locked_until" })
  declare lockedUntil: Date | null;

  @AdminizerField({ title: "Last Error", type: "text" })
  @Column({ type: DataType.TEXT, allowNull: true, field: "last_error" })
  declare lastError: string | null;

  @AdminizerField({ title: "Payload", type: "json" })
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare payload: Record<string, unknown>;

  @BelongsTo(() => PublicationModel, { foreignKey: "publicationId", as: "publication" })
  declare publication?: PublicationModel;

  @BelongsTo(() => AccountModel, { foreignKey: "accountId", as: "account" })
  declare account?: AccountModel;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;
}
