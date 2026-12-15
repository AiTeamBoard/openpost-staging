import { DataTypes } from "sequelize";

/**
 * Push: the FCM registration token of the app install, kept on the device row (a device = one sign-in).
 * Recorded as `app-openpost-mobile-api:mobile_push_token` — never rename. Additive and nullable: an
 * app that never registers a token, or a server with no FCM credentials, behaves exactly as before.
 */
type QI = {
  addColumn: (table: string, column: string, attr: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  // TEXT: an FCM registration token has no documented upper bound.
  await context.addColumn("mobile_devices", "push_token", { type: DataTypes.TEXT, allowNull: true });
  await context.addColumn("mobile_devices", "push_token_at", { type: DataTypes.DATE, allowNull: true });
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("mobile_devices", "push_token_at");
  await context.removeColumn("mobile_devices", "push_token");
}
