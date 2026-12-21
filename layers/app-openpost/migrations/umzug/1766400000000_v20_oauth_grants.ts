import { DataTypes } from "sequelize";

/**
 * v20: oauth_grants — connections of ChatGPT over OAuth (chatgpt/oauth.ts). Only adds a table.
 * Recorded as `app-openpost:v20_oauth_grants` — never rename.
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("oauth_grants", {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    worker_id: { type: DataTypes.UUID, allowNull: true },
    client_hash: { type: DataTypes.STRING(64), allowNull: false },
    client_name: { type: DataTypes.STRING(100), allowNull: false },
    redirect_uri: { type: DataTypes.TEXT, allowNull: false },
    project_ids: { type: DataTypes.JSON, allowNull: false },
    code_hash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    code_challenge: { type: DataTypes.STRING(64), allowNull: false },
    code_expires_at: { type: DataTypes.DATE, allowNull: false },
    code_used_at: { type: DataTypes.DATE, allowNull: true },
    access_hash: { type: DataTypes.STRING(64), allowNull: true, unique: true },
    access_expires_at: { type: DataTypes.DATE, allowNull: true },
    refresh_hash: { type: DataTypes.STRING(64), allowNull: true, unique: true },
    previous_refresh_hash: { type: DataTypes.STRING(64), allowNull: true },
    refreshed_at: { type: DataTypes.DATE, allowNull: true },
    revoked_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("oauth_grants", ["previous_refresh_hash"]);
  await context.addIndex("oauth_grants", ["worker_id"]);
}

export async function down({ context }: { context: QI }) {
  await context.dropTable("oauth_grants");
}
