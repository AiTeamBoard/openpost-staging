import { GQLModel } from "@nodeknit/app-graphql";
import {
  AutoIncrement,
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from "sequelize-typescript";
import { AccountModel } from "./Account.js";
import { PublicationModel } from "./Publication.js";
import { publicationAccountAuthHandler } from "../services/AuthService.js";

@GQLModel({
  authRequired: true,
  authHandler: publicationAccountAuthHandler,
})
@Table({
  tableName: "publication_accounts",
  timestamps: false,
  underscored: true,
  indexes: [
    {
      unique: true,
      fields: ["publication_id", "account_id"],
    },
  ],
})
export class PublicationAccountModel extends Model {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => PublicationModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "publication_id" })
  declare publicationId: number;

  @ForeignKey(() => AccountModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "account_id" })
  declare accountId: number;

  @BelongsTo(() => PublicationModel, { foreignKey: "publicationId", as: "publication" })
  declare publication?: PublicationModel;

  @BelongsTo(() => AccountModel, { foreignKey: "accountId", as: "account" })
  declare account?: AccountModel;
}
