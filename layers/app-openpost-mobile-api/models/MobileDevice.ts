import { Column, DataType, Default, Model, PrimaryKey, Table } from "sequelize-typescript";
import { newId } from "../../app-openpost/models/ids.js";

/**
 * A phone / tablet / browser tab of the OpenPost app signed in as a person (`POST /api/mobile/auth/login`
 * or `/auth/pair`). One row per sign-in. Only the sha256 of the device token (`opm_…`) is stored; the
 * token itself is shown once. A device equals its person: it can approve. Signing out deletes the row;
 * another password of the account makes the row stale (credentialStamp) and it is deleted on next use.
 */
@Table({ tableName: "mobile_devices", timestamps: true, underscored: true })
export class MobileDeviceModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  /** UserAP.id. */
  @Column({ type: DataType.INTEGER, allowNull: false, field: "owner_id" })
  declare ownerId: number;

  /** What the app calls the device: "Pixel 8", "Chrome на MacBook". */
  @Column({ type: DataType.STRING(100), allowNull: false })
  declare name: string;

  /** android | ios | web | desktop — as the app says. */
  @Column({ type: DataType.STRING(32), allowNull: false })
  declare platform: string;

  @Column({ type: DataType.STRING(32), allowNull: true, field: "app_version" })
  declare appVersion: string | null;

  /** password | pairing */
  @Column({ type: DataType.STRING(16), allowNull: false, field: "connected_via" })
  declare connectedVia: string;

  /** sha256 (hex) of the whole token. Never exposed. */
  @Column({ type: DataType.STRING(64), allowNull: false, unique: true, field: "token_hash" })
  declare tokenHash: string;

  /** sha256 of the account's password hash at sign-in: another password signs the device out. */
  @Column({ type: DataType.STRING(64), allowNull: true, field: "credential_stamp" })
  declare credentialStamp: string | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "last_seen_at" })
  declare lastSeenAt: Date | null;

  /**
   * The FCM registration token of this install, or null (the app has not registered one, said no to
   * notifications, or FCM reported it dead). Lives on the sign-in because a push is "tell the person
   * behind this device": sign-out, «Отключить» and a password change delete the row and the pushes stop
   * with it. Never exposed — it is a capability to notify that phone.
   */
  @Column({ type: DataType.TEXT, allowNull: true, field: "push_token" })
  declare pushToken: string | null;

  @Column({ type: DataType.DATE, allowNull: true, field: "push_token_at" })
  declare pushTokenAt: Date | null;

  declare createdAt: Date;
  declare updatedAt: Date;
}
