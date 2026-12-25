import { newId } from "./ids.js";
import { Column, DataType, Default, Model, PrimaryKey, Table } from "sequelize-typescript";

/**
 * One connection of an outside app (ChatGPT) over OAuth (chatgpt/oauth.ts). Starts as a one-time code; when the
 * code is exchanged it gets its own agent (`workerId`), which the person pauses or revokes on «Агенты».
 * Codes and tokens are stored as sha256 only.
 */
@Table({ tableName: "oauth_grants", timestamps: true, underscored: true })
export class OauthGrantModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  /** UserAP.id that gave the consent. */
  @Column({ type: DataType.INTEGER, allowNull: false, field: "user_id" })
  declare userId: number;

  @Column({ type: DataType.UUID, allowNull: true, field: "worker_id" })
  declare workerId: string | null;

  @Column({ type: DataType.STRING(64), allowNull: false, field: "client_hash" })
  declare clientHash: string;

  @Column({ type: DataType.STRING(100), allowNull: false, field: "client_name" })
  declare clientName: string;

  @Column({ type: DataType.TEXT, allowNull: false, field: "redirect_uri" })
  declare redirectUri: string;

  /** Empty = all projects of the user, future ones too. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "project_ids" })
  declare projectIds: string[];

  /** Ticked on the consent screen: the connection's agent gets `actsForOwner` when the code is exchanged. */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "acts_for_owner" })
  declare actsForOwner: boolean;

  @Column({ type: DataType.STRING(64), allowNull: false, unique: true, field: "code_hash" })
  declare codeHash: string;

  @Column({ type: DataType.STRING(64), allowNull: false, field: "code_challenge" })
  declare codeChallenge: string;

  @Column({ type: DataType.DATE, allowNull: false, field: "code_expires_at" })
  declare codeExpiresAt: Date;

  @Column({ type: DataType.DATE, allowNull: true, field: "code_used_at" })
  declare codeUsedAt: Date | null;

  @Column({ type: DataType.STRING(64), allowNull: true, unique: true, field: "access_hash" })
  declare accessHash: string | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "access_expires_at" })
  declare accessExpiresAt: Date | null;

  @Column({ type: DataType.STRING(64), allowNull: true, unique: true, field: "refresh_hash" })
  declare refreshHash: string | null;

  /** The refresh token before the last rotation: a retry right after it is served, a later reuse ends the grant. */
  @Column({ type: DataType.STRING(64), allowNull: true, field: "previous_refresh_hash" })
  declare previousRefreshHash: string | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "refreshed_at" })
  declare refreshedAt: Date | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "revoked_at" })
  declare revokedAt: Date | null;

  declare createdAt: Date;
  declare updatedAt: Date;
}
