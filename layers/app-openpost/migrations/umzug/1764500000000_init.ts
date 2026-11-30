import { DataTypes } from "sequelize";
import { SOCIAL_NETWORKS } from "../../models/enums.js";

// v1 enums, frozen here: their models are gone (v5_drop_legacy), the migration still builds them.
const PUBLICATION_STATUSES = ["draft", "scheduled", "waiting", "published", "error", "deleted"];
const JOB_TYPES = ["publish", "dispatch_webhook", "collect_metrics"];
const JOB_STATUSES = ["pending", "running", "succeeded", "failed"];

/**
 * The layer's initial schema. Recorded by umzug as `app-openpost:init` — never rename.
 *
 * Users are adminizer's `userap` (created by app-adminizer's own migrations, which run
 * first: this layer depends on app-adminizer). The same definitions build the tables on
 * Postgres and on SQLite, so a local run gets the schema production has.
 */

type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

const id = { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false };

const timestamps = {
  created_at: { type: DataTypes.DATE, allowNull: false },
  updated_at: { type: DataTypes.DATE, allowNull: false },
};

const ref = (table: string, onDelete: "CASCADE" | "SET NULL", allowNull: boolean, type = DataTypes.BIGINT) => ({
  type,
  allowNull,
  references: { model: table, key: "id" },
  onUpdate: "CASCADE",
  onDelete,
});

export async function up({ context }: { context: QI }) {
  await context.createTable("projects", {
    id,
    owner_id: ref("userap", "SET NULL", true, DataTypes.INTEGER),
    name: { type: DataTypes.STRING(255), allowNull: false },
    timezone: { type: DataTypes.STRING(128), allowNull: false, defaultValue: "UTC" },
    settings: { type: DataTypes.JSON, allowNull: false },
    ...timestamps,
  });

  await context.createTable("rubrics", {
    id,
    project_id: ref("projects", "CASCADE", false),
    name: { type: DataTypes.STRING(255), allowNull: false },
    color: { type: DataTypes.STRING(24), allowNull: true },
    ...timestamps,
  });

  await context.createTable("accounts", {
    id,
    project_id: ref("projects", "CASCADE", false),
    name: { type: DataTypes.STRING(255), allowNull: false },
    social_network: { type: DataTypes.ENUM(...SOCIAL_NETWORKS), allowNull: false },
    credentials: { type: DataTypes.JSON, allowNull: false },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    ...timestamps,
  });

  await context.createTable("publications", {
    id,
    project_id: ref("projects", "CASCADE", false),
    rubric_id: ref("rubrics", "SET NULL", true),
    name: { type: DataTypes.STRING(255), allowNull: false },
    scheduled_at: { type: DataTypes.DATE, allowNull: true },
    status: { type: DataTypes.ENUM(...PUBLICATION_STATUSES), allowNull: false, defaultValue: "draft" },
    statistics: { type: DataTypes.JSON, allowNull: false },
    ...timestamps,
  });

  await context.createTable("publication_accounts", {
    id,
    publication_id: ref("publications", "CASCADE", false),
    account_id: ref("accounts", "CASCADE", false),
  });
  await context.addIndex("publication_accounts", ["publication_id", "account_id"], { unique: true });

  await context.createTable("post_variants", {
    id,
    publication_id: ref("publications", "CASCADE", false),
    account_id: ref("accounts", "SET NULL", true),
    content: { type: DataTypes.TEXT, allowNull: false },
    comment: { type: DataTypes.TEXT, allowNull: true },
    scheduled_at: { type: DataTypes.DATE, allowNull: true },
    media_urls: { type: DataTypes.JSON, allowNull: false },
    automation_flags: { type: DataTypes.JSON, allowNull: false },
    ...timestamps,
  });

  await context.createTable("media_files", {
    id,
    project_id: ref("projects", "CASCADE", false),
    variant_id: ref("post_variants", "SET NULL", true),
    name: { type: DataTypes.STRING(255), allowNull: false },
    file_url: { type: DataTypes.TEXT, allowNull: false },
    preview_url: { type: DataTypes.TEXT, allowNull: true },
    mime_type: { type: DataTypes.STRING(128), allowNull: false },
    size: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    metadata: { type: DataTypes.JSON, allowNull: false },
    ...timestamps,
  });

  await context.createTable("jobs", {
    id,
    type: { type: DataTypes.ENUM(...JOB_TYPES), allowNull: false },
    publication_id: ref("publications", "CASCADE", false),
    account_id: ref("accounts", "SET NULL", true),
    run_at: { type: DataTypes.DATE, allowNull: false },
    status: { type: DataTypes.ENUM(...JOB_STATUSES), allowNull: false, defaultValue: "pending" },
    attempt: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    max_attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
    locked_until: { type: DataTypes.DATE, allowNull: true },
    last_error: { type: DataTypes.TEXT, allowNull: true },
    payload: { type: DataTypes.JSON, allowNull: false },
    ...timestamps,
  });

  await context.createTable("webhook_subscriptions", {
    id,
    project_id: ref("projects", "CASCADE", false),
    url: { type: DataTypes.TEXT, allowNull: false },
    secret: { type: DataTypes.STRING(255), allowNull: true },
    events: { type: DataTypes.JSON, allowNull: false },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    ...timestamps,
  });
}

export async function down({ context }: { context: QI }) {
  for (const table of [
    "webhook_subscriptions",
    "jobs",
    "media_files",
    "post_variants",
    "publication_accounts",
    "publications",
    "accounts",
    "rubrics",
    "projects",
  ]) {
    await context.dropTable(table);
  }
}
