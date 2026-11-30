import { DataTypes } from "sequelize";

/**
 * v2: agent worker + per-platform human approval. Recorded by umzug as `app-openpost:v2` —
 * never rename. New status-like columns are plain strings (validated in code, see models/enums.ts)
 * so adding a value never needs a migration; only `accounts.social_network` stays an ENUM.
 */

type QI = {
  sequelize: { getDialect(): string; query(sql: string): Promise<unknown> };
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

const NEW_SOCIAL_NETWORKS = [
  "ok", "max", "dzen", "vc", "pikabu", "teletype", "youtube", "instagram", "tiktok",
  "yandex_maps", "twogis", "google_business", "zoon", "website", "other",
];

const id = { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false };
const createdAt = { created_at: { type: DataTypes.DATE, allowNull: false } };
const timestamps = { ...createdAt, updated_at: { type: DataTypes.DATE, allowNull: false } };
const ref = (table: string, onDelete: "CASCADE" | "SET NULL", allowNull: boolean, type = DataTypes.BIGINT) => ({
  type,
  allowNull,
  references: { model: table, key: "id" },
  onUpdate: "CASCADE",
  onDelete,
});
const str = (len: number, allowNull = true, defaultValue?: string) => ({
  type: DataTypes.STRING(len),
  allowNull,
  ...(defaultValue !== undefined ? { defaultValue } : {}),
});
const text = { type: DataTypes.TEXT, allowNull: true };
const date = { type: DataTypes.DATE, allowNull: true };
// JSON NOT NULL with a default the DB accepts on both dialects (needed for addColumn on rows).
const jsonArr = { type: DataTypes.JSON, allowNull: false, defaultValue: [] };

const ADDED_COLUMNS: Array<[string, string, Record<string, unknown>]> = [
  ["projects", "description", text],
  ["projects", "agent_prompt", text],

  ["accounts", "category", str(16, false, "social")],
  ["accounts", "url", text],
  ["accounts", "posting_description", text],
  ["accounts", "cadence", str(255)],

  ["rubrics", "prompt", text],
  ["rubrics", "expected_output", text],
  ["rubrics", "formats", jsonArr],

  ["media_files", "kind", str(16, false, "image")],
  ["media_files", "source", str(16, false, "user")],
  ["media_files", "generation_prompt", text],
  ["media_files", "storage_path", text],
  ["media_files", "status", str(16, false, "ready")],

  ["post_variants", "status", str(32, false, "pending_review")],
  ["post_variants", "current_revision_id", { type: DataTypes.BIGINT, allowNull: true }],
  ["post_variants", "approved_revision_id", { type: DataTypes.BIGINT, allowNull: true }],
  ["post_variants", "approved_by_user_id", { type: DataTypes.INTEGER, allowNull: true }],
  ["post_variants", "approved_at", date],
  ["post_variants", "media_ids", jsonArr],
  ["post_variants", "external_url", text],
  ["post_variants", "screenshot_media_id", { type: DataTypes.BIGINT, allowNull: true }],
  ["post_variants", "published_at", date],
  ["post_variants", "error_reason", text],
  ["post_variants", "needs_human", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }],
];

export async function up({ context }: { context: QI }) {
  if (context.sequelize.getDialect() === "postgres") {
    for (const value of NEW_SOCIAL_NETWORKS) {
      await context.sequelize.query(
        `ALTER TYPE "enum_accounts_social_network" ADD VALUE IF NOT EXISTS '${value}'`,
      );
    }
  }

  for (const [table, column, attrs] of ADDED_COLUMNS) {
    await context.addColumn(table, column, attrs);
  }
  await context.addIndex("post_variants", ["status"]);

  await context.createTable("content_plans", {
    id,
    project_id: ref("projects", "CASCADE", false),
    name: str(255, false),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    cron: str(128, false),
    brief: { type: DataTypes.TEXT, allowNull: false },
    topic_id: ref("rubrics", "SET NULL", true),
    account_ids: jsonArr,
    formats: jsonArr,
    last_run_at: date,
    next_run_at: date,
    ...timestamps,
  });
  await context.addIndex("content_plans", ["is_active", "next_run_at"]);

  await context.createTable("agent_workers", {
    id,
    owner_id: ref("userap", "SET NULL", true, DataTypes.INTEGER),
    name: str(255, false),
    key_prefix: str(32, false),
    key_hash: { type: DataTypes.STRING(128), allowNull: false, unique: true },
    status: str(16, false, "active"),
    allowed_project_ids: jsonArr,
    last_seen_at: date,
    ...timestamps,
  });

  await context.createTable("agent_tasks", {
    id,
    project_id: ref("projects", "CASCADE", false),
    type: str(32, false),
    status: str(16, false, "pending"),
    title: str(255, false),
    instructions: text,
    plan_id: ref("content_plans", "SET NULL", true),
    publication_id: ref("publications", "CASCADE", true),
    variant_id: ref("post_variants", "CASCADE", true),
    account_ids: jsonArr,
    payload: { type: DataTypes.JSON, allowNull: false },
    run_at: { type: DataTypes.DATE, allowNull: false },
    worker_id: ref("agent_workers", "SET NULL", true),
    assigned_worker_id: ref("agent_workers", "SET NULL", true),
    claimed_at: date,
    locked_until: date,
    heartbeat_at: date,
    attempt: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    max_attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
    result: { type: DataTypes.JSON, allowNull: true },
    last_error: text,
    created_by_user_id: ref("userap", "SET NULL", true, DataTypes.INTEGER),
    created_by_worker_id: ref("agent_workers", "SET NULL", true),
    finished_at: date,
    ...timestamps,
  });
  await context.addIndex("agent_tasks", ["status", "run_at"]);
  await context.addIndex("agent_tasks", ["project_id", "status"]);
  await context.addIndex("agent_tasks", ["variant_id"]);

  await context.createTable("variant_revisions", {
    id,
    variant_id: ref("post_variants", "CASCADE", false),
    number: { type: DataTypes.INTEGER, allowNull: false },
    content: { type: DataTypes.TEXT, allowNull: false },
    title: str(512),
    media_ids: jsonArr,
    author_type: str(16, false),
    author_user_id: ref("userap", "SET NULL", true, DataTypes.INTEGER),
    author_worker_id: ref("agent_workers", "SET NULL", true),
    note: text,
    ...createdAt,
  });
  await context.addIndex("variant_revisions", ["variant_id", "number"], { unique: true });

  await context.createTable("review_events", {
    id,
    variant_id: ref("post_variants", "CASCADE", false),
    revision_id: ref("variant_revisions", "SET NULL", true),
    action: str(32, false),
    from_status: str(32),
    to_status: str(32),
    comment: text,
    actor_type: str(16, false),
    user_id: ref("userap", "SET NULL", true, DataTypes.INTEGER),
    worker_id: ref("agent_workers", "SET NULL", true),
    task_id: ref("agent_tasks", "SET NULL", true),
    data: { type: DataTypes.JSON, allowNull: false },
    ...createdAt,
  });
  await context.addIndex("review_events", ["variant_id", "created_at"]);
}

export async function down({ context }: { context: QI }) {
  for (const table of ["review_events", "variant_revisions", "agent_tasks", "agent_workers", "content_plans"]) {
    await context.dropTable(table);
  }
  for (const [table, column] of [...ADDED_COLUMNS].reverse()) {
    await context.removeColumn(table, column);
  }
  // Postgres cannot drop ENUM values; the extra social networks stay.
}
