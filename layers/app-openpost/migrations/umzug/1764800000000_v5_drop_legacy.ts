import { DataTypes, QueryTypes, type Transaction } from "sequelize";

/**
 * v5: the v1 interface and backend are gone; this removes what only they used.
 * Recorded as `app-openpost:v5_drop_legacy` — never rename.
 *
 * 1. Backfill. Every post_variant without a revision (made by v1) gets revision #1 from its
 *    `content`, with `media_ids` = its media_files (`variant_id` = the variant, by id). Author is
 *    `system`: nobody wrote that revision through v2, the migration did. The variant keeps its
 *    status and gets `current_revision_id` (and the same `media_ids`), so it can be reviewed and
 *    approved like any v2 post. Runs before any drop.
 * 2. Legacy tables `jobs`, `webhook_subscriptions`, `publication_accounts`: dropped only when
 *    empty. A table with rows is kept as is (nothing reads it any more) and a warning is logged;
 *    drop it by hand once its data is not needed. Postgres: the ENUM types of `jobs` go with it.
 * 3. Legacy columns. Only those that would break inserts now that the models lack them
 *    (NOT NULL without a default): `post_variants.media_urls`, `publications.statistics`.
 *    Dropped with a plain `ALTER TABLE … DROP COLUMN` on both dialects (SQLite ≥ 3.35 does it in
 *    place). Sequelize's SQLite removeColumn is not used: it rebuilds the table with DROP TABLE,
 *    which, with foreign keys on, would cascade-delete the variants' revisions, journal and tasks
 *    (or the publications' variants). Neither column is indexed or referenced, so the in-place
 *    drop is allowed.
 *    Kept: `post_variants.comment` (nullable) and `publications.status` (NOT NULL DEFAULT 'draft',
 *    Postgres ENUM `enum_publications_status`) — inserts work without them, so they stay as inert
 *    columns rather than touching the tables. `post_variants.automation_flags` is not legacy: the
 *    OpenPost sender keeps its claim marker there.
 */

type QI = {
  sequelize: {
    getDialect(): string;
    query(sql: string, options?: Record<string, unknown>): Promise<any>;
    transaction<T>(fn: (t: Transaction) => Promise<T>): Promise<T>;
  };
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
  describeTable: (table: string) => Promise<Record<string, unknown>>;
};

const LEGACY_TABLES = ["publication_accounts", "jobs", "webhook_subscriptions"] as const;
const DROPPED_COLUMNS: Array<[string, string]> = [
  ["post_variants", "media_urls"],
  ["publications", "statistics"],
];
/** Postgres ENUM types sequelize created for `jobs` (createTable makes `enum_<table>_<column>`). */
const JOB_ENUM_TYPES = ["enum_jobs_type", "enum_jobs_status"];

function q(dialect: string, name: string) {
  return dialect === "postgres" ? `"${name}"` : `\`${name}\``;
}

async function tableExists(context: QI, table: string): Promise<boolean> {
  try {
    await context.describeTable(table);
    return true;
  } catch {
    return false;
  }
}

async function columnExists(context: QI, table: string, column: string): Promise<boolean> {
  try {
    return column in (await context.describeTable(table));
  } catch {
    return false;
  }
}

function idList(value: unknown): number[] {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(parsed) ? parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
}

async function backfillRevisions(context: QI) {
  const db = context.sequelize;
  await db.transaction(async (transaction) => {
    const variants = (await db.query(
      `SELECT v.id, v.content, v.media_ids, v.created_at FROM post_variants v
       WHERE NOT EXISTS (SELECT 1 FROM variant_revisions r WHERE r.variant_id = v.id)
       ORDER BY v.id`,
      { type: QueryTypes.SELECT, transaction },
    )) as Array<{ id: number | string; content: string | null; media_ids: unknown; created_at: unknown }>;

    for (const v of variants) {
      const variantId = Number(v.id);
      const files = (await db.query(
        "SELECT id FROM media_files WHERE variant_id = :variantId ORDER BY id",
        { type: QueryTypes.SELECT, replacements: { variantId }, transaction },
      )) as Array<{ id: number | string }>;
      // v1 attached media through media_files.variant_id; a variant that already lists media keeps its list.
      const own = idList(v.media_ids);
      const mediaIds = own.length ? own : files.map((f) => Number(f.id));
      const mediaJson = JSON.stringify(mediaIds);

      await db.query(
        `INSERT INTO variant_revisions (variant_id, number, content, title, media_ids, author_type, author_user_id, author_worker_id, note, created_at)
         VALUES (:variantId, 1, :content, NULL, :mediaJson, 'system', NULL, NULL, :note, :createdAt)`,
        {
          replacements: {
            variantId,
            content: v.content ?? "",
            mediaJson,
            note: "Created from the v1 post by migration v5_drop_legacy",
            createdAt: v.created_at ?? new Date(),
          },
          transaction,
        },
      );
      const [rev] = (await db.query(
        "SELECT id FROM variant_revisions WHERE variant_id = :variantId AND number = 1",
        { type: QueryTypes.SELECT, replacements: { variantId }, transaction },
      )) as Array<{ id: number | string }>;
      await db.query(
        "UPDATE post_variants SET current_revision_id = :revisionId, media_ids = :mediaJson WHERE id = :variantId",
        { replacements: { revisionId: Number(rev.id), mediaJson, variantId }, transaction },
      );
    }
    if (variants.length) {
      console.log(`[app-openpost:v5_drop_legacy] backfilled revision #1 for ${variants.length} variant(s)`);
    }
  });
}

export async function up({ context }: { context: QI }) {
  const dialect = context.sequelize.getDialect();

  await backfillRevisions(context);

  for (const table of LEGACY_TABLES) {
    if (!(await tableExists(context, table))) continue;
    const [{ n }] = (await context.sequelize.query(`SELECT COUNT(*) AS n FROM ${q(dialect, table)}`, {
      type: QueryTypes.SELECT,
    })) as Array<{ n: number | string }>;
    if (Number(n) > 0) {
      console.warn(
        `[app-openpost:v5_drop_legacy] kept legacy table "${table}": it has ${n} row(s). ` +
          "Nothing uses it any more; drop it by hand once the data is not needed.",
      );
      continue;
    }
    await context.dropTable(table);
    if (table === "jobs" && dialect === "postgres") {
      for (const type of JOB_ENUM_TYPES) await context.sequelize.query(`DROP TYPE IF EXISTS "${type}"`);
    }
  }

  for (const [table, column] of DROPPED_COLUMNS) {
    if (!(await columnExists(context, table, column))) continue;
    await context.sequelize.query(`ALTER TABLE ${q(dialect, table)} DROP COLUMN ${q(dialect, column)}`);
  }
}

// ---- down: the structure only; dropped data (and the backfilled revisions' origin) is not restored.

const id = { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false };
const timestamps = {
  created_at: { type: DataTypes.DATE, allowNull: false },
  updated_at: { type: DataTypes.DATE, allowNull: false },
};
const ref = (table: string, onDelete: "CASCADE" | "SET NULL", allowNull: boolean) => ({
  type: DataTypes.BIGINT,
  allowNull,
  references: { model: table, key: "id" },
  onUpdate: "CASCADE",
  onDelete,
});

export async function down({ context }: { context: QI }) {
  // Back as NOT NULL; a default fills the existing rows (the init schema had none).
  if (!(await columnExists(context, "publications", "statistics"))) {
    await context.addColumn("publications", "statistics", { type: DataTypes.JSON, allowNull: false, defaultValue: {} });
  }
  if (!(await columnExists(context, "post_variants", "media_urls"))) {
    await context.addColumn("post_variants", "media_urls", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  }

  if (!(await tableExists(context, "publication_accounts"))) {
    await context.createTable("publication_accounts", {
      id,
      publication_id: ref("publications", "CASCADE", false),
      account_id: ref("accounts", "CASCADE", false),
    });
    await context.addIndex("publication_accounts", ["publication_id", "account_id"], { unique: true });
  }
  if (!(await tableExists(context, "jobs"))) {
    await context.createTable("jobs", {
      id,
      type: { type: DataTypes.ENUM("publish", "dispatch_webhook", "collect_metrics"), allowNull: false },
      publication_id: ref("publications", "CASCADE", false),
      account_id: ref("accounts", "SET NULL", true),
      run_at: { type: DataTypes.DATE, allowNull: false },
      status: {
        type: DataTypes.ENUM("pending", "running", "succeeded", "failed"),
        allowNull: false,
        defaultValue: "pending",
      },
      attempt: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      max_attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
      locked_until: { type: DataTypes.DATE, allowNull: true },
      last_error: { type: DataTypes.TEXT, allowNull: true },
      payload: { type: DataTypes.JSON, allowNull: false },
      ...timestamps,
    });
  }
  if (!(await tableExists(context, "webhook_subscriptions"))) {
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
}
