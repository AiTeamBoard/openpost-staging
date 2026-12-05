import { Column, DataType, Default, Model, PrimaryKey, Table } from "sequelize-typescript";
import { newId } from "../../app-openpost/models/ids.js";

/**
 * A one-time code the web shows as a QR («Подключить приложение»), exchanged by the app for a device
 * token (`POST /api/mobile/auth/pair`). Lives a few minutes; only its sha256 is stored. A new code of the
 * same person retires the previous unused ones.
 */
@Table({ tableName: "mobile_pairing_codes", timestamps: true, underscored: true })
export class MobilePairingCodeModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  /** UserAP.id that made the code in the web. */
  @Column({ type: DataType.INTEGER, allowNull: false, field: "owner_id" })
  declare ownerId: number;

  @Column({ type: DataType.STRING(64), allowNull: false, unique: true, field: "code_hash" })
  declare codeHash: string;

  @Column({ type: DataType.DATE, allowNull: false, field: "expires_at" })
  declare expiresAt: Date;

  /** Set once, when exchanged (or retired by a newer code). */
  @Column({ type: DataType.DATE, allowNull: true, field: "used_at" })
  declare usedAt: Date | null;

  /** The device the code connected. */
  @Column({ type: DataType.UUID, allowNull: true, field: "device_id" })
  declare deviceId: string | null;

  declare createdAt: Date;
  declare updatedAt: Date;
}
