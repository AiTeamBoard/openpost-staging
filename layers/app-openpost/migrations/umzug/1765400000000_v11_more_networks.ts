/**
 * v11: more platforms — Rutube, Pinterest, Mastodon, Discord, Viber, Tumblr, Битрикс24.
 * Recorded as `app-openpost:v11_more_networks` — never rename.
 * enum_accounts_social_network gains them (Postgres only; SQLite keeps ENUM as TEXT).
 */
type QI = { sequelize: { getDialect(): string; query(sql: string): Promise<unknown> } };

const NEW_SOCIAL_NETWORKS = ["rutube", "pinterest", "mastodon", "discord", "viber", "tumblr", "bitrix24"];

export async function up({ context }: { context: QI }) {
  if (context.sequelize.getDialect() !== "postgres") return;
  for (const value of NEW_SOCIAL_NETWORKS) {
    await context.sequelize.query(`ALTER TYPE "enum_accounts_social_network" ADD VALUE IF NOT EXISTS '${value}'`);
  }
}

export async function down() {
  // Postgres cannot drop enum values; the extra social_network values stay.
}
