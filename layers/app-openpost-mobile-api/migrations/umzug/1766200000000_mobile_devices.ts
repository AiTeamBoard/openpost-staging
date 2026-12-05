import { DataTypes } from "sequelize";

/**
 * The mobile app's devices and one-time pairing codes (layers/app-openpost-mobile-api).
 * Recorded as `app-openpost-mobile-api:mobile_devices` — never rename. Ids are UUIDv7 like every
 * OpenPost table (v18); owner_id is adminizer's UserAP id (a number).
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("mobile_devices", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    owner_id: { type: DataTypes.INTEGER, allowNull: false },
    name: { type: DataTypes.STRING(100), allowNull: false },
    platform: { type: DataTypes.STRING(32), allowNull: false },
    app_version: { type: DataTypes.STRING(32), allowNull: true },
    connected_via: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "password" },
    token_hash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    credential_stamp: { type: DataTypes.STRING(64), allowNull: true },
    last_seen_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("mobile_devices", ["owner_id"]);

  await context.createTable("mobile_pairing_codes", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    owner_id: { type: DataTypes.INTEGER, allowNull: false },
    code_hash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    expires_at: { type: DataTypes.DATE, allowNull: false },
    used_at: { type: DataTypes.DATE, allowNull: true },
    device_id: { type: DataTypes.UUID, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("mobile_pairing_codes", ["owner_id"]);
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("mobile_pairing_codes");
  await context.dropTable("mobile_devices");
}
