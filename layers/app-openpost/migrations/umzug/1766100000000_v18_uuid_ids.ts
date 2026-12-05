import { QueryTypes, type Transaction } from "sequelize";
import { uuid7 } from "../../models/ids.js";

/**
 * v18: every id of OpenPost's own rows becomes a UUIDv7 (users are adminizer's and keep their numbers).
 * Recorded as `app-openpost:v18_uuid_ids` — never rename.
 *
 * - All or nothing: one transaction. Anything unexpected (an `…_id` column this file does not know, a
 *   foreign key pointing nowhere, a number left behind) throws and nothing changes.
 * - `legacy_ids(entity, old_id, new_id)` keeps «number → uuid» for good: former links redirect by it.
 * - New ids start with the row's creation time and grow with the old number, so `ORDER BY id` keeps
 *   the order the rows had.
 * - A soft reference to a deleted row (no foreign key: a revision, a file, an id in JSON) gets a uuid
 *   of its own that matches nothing (`dangling` in `legacy_ids`), so it stays a reference to something
 *   gone instead of turning into «nothing» — an agent key limited to a deleted project must not become
 *   a key for all of them.
 * - Not reversible: go back by restoring the backup taken before the update.
 */

type QI = {
  sequelize: {
    getDialect(): string;
    query(sql: string, options?: Record<string, unknown>): Promise<any>;
    transaction<T>(fn: (t: Transaction) => Promise<T>): Promise<T>;
  };
};

type Run = {
  (sql: string, bind?: unknown[]): Promise<void>;
  rows<T = Record<string, any>>(sql: string, bind?: unknown[]): Promise<T[]>;
};

/** Table → its id columns and the table each points to. */
const TABLES: Record<string, Record<string, string>> = {
  projects: {},
  rubrics: { project_id: "projects" },
  audiences: { project_id: "projects" },
  accounts: { project_id: "projects", audience_id: "audiences" },
  post_types: { project_id: "projects" },
  publications: { project_id: "projects", rubric_id: "rubrics" },
  post_variants: {
    publication_id: "publications",
    account_id: "accounts",
    current_revision_id: "variant_revisions",
    approved_revision_id: "variant_revisions",
    screenshot_media_id: "media_files",
  },
  media_files: { project_id: "projects", variant_id: "post_variants" },
  content_plans: { project_id: "projects", topic_id: "rubrics", post_type_id: "post_types", prototype_account_id: "accounts" },
  agent_workers: {},
  agent_tasks: {
    project_id: "projects",
    plan_id: "content_plans",
    publication_id: "publications",
    variant_id: "post_variants",
    worker_id: "agent_workers",
    assigned_worker_id: "agent_workers",
    created_by_worker_id: "agent_workers",
  },
  variant_revisions: { variant_id: "post_variants", author_worker_id: "agent_workers" },
  review_events: { variant_id: "post_variants", revision_id: "variant_revisions", worker_id: "agent_workers", task_id: "agent_tasks" },
  video_notes: {
    variant_id: "post_variants",
    publication_id: "publications",
    revision_id: "variant_revisions",
    media_id: "media_files",
    asset_media_id: "media_files",
    resolved_revision_id: "variant_revisions",
    author_worker_id: "agent_workers",
  },
  agent_task_logs: { task_id: "agent_tasks", project_id: "projects", worker_id: "agent_workers" },
  agent_task_questions: { task_id: "agent_tasks", project_id: "projects", worker_id: "agent_workers" },
  chunks: { project_id: "projects", current_version_id: "chunk_versions" },
  chunk_versions: { chunk_id: "chunks", created_by_worker_id: "agent_workers" },
};

/** v1 tables that v5 kept because they had rows: their references follow, their own ids stay. */
const LEGACY_TABLES: Record<string, Record<string, string>> = {
  publication_accounts: { publication_id: "publications", account_id: "accounts" },
  jobs: { publication_id: "publications", account_id: "accounts" },
  webhook_subscriptions: { project_id: "projects" },
};

/** `…_id` columns that are not OpenPost rows: adminizer users. */
const USER_COLUMNS = new Set(["owner_id", "user_id", "author_user_id", "created_by_user_id", "approved_by_user_id", "answered_by_user_id"]);

// ---- ids inside JSON --------------------------------------------------------------------------

/** JSON key → the table its value (a number or a list of numbers) points to. */
const KEYS: Record<string, string> = {};
for (const [table, keys] of Object.entries({
  projects: "projectId projectIds",
  accounts: "accountId accountIds forAccountIds restAccountIds waitingAccountIds queuedAccountIds excludedAccountIds prototypeAccountId",
  rubrics: "topicId topicIds rubricId",
  post_types: "postTypeId postTypeIds",
  audiences: "audienceId audienceIds",
  publications: "publicationId publicationIds",
  post_variants: "variantId variantIds prototypeVariantId peerVariantIds adaptFromVariantId sharedWith sharedFrom fromVariantId",
  variant_revisions: "revisionId currentRevisionId approvedRevisionId rejectedRevisionId prototypeRevisionId resolvedRevisionId baseRevisionId",
  media_files: "mediaId mediaIds referenceMediaIds screenshotMediaId assetMediaId",
  agent_tasks: "taskId publishTaskId verifyTaskId unscheduleTaskId cancelledTaskIds",
  content_plans: "planId",
  agent_workers: "workerId assignedWorkerId authorWorkerId createdByWorkerId",
  agent_task_questions: "questionId",
  video_notes: "noteId noteIds videoNoteIds",
  chunks: "chunkId chunkIds",
  chunk_versions: "versionId",
})) {
  for (const key of keys.split(" ")) KEYS[key] = table;
}
/** `{ plan: { id } }`, `{ accounts: [{ id }] }`. */
const OBJECTS: Record<string, string> = {
  project: "projects",
  plan: "content_plans",
  postType: "post_types",
  topic: "rubrics",
  account: "accounts",
  accounts: "accounts",
  audience: "audiences",
  publication: "publications",
  variant: "post_variants",
  task: "agent_tasks",
  chunk: "chunks",
  media: "media_files",
  asset: "media_files",
};
/** Objects keyed by an id. */
const KEYED: Record<string, string> = { variantFormats: "accounts", chunkNotes: "chunks" };

interface JsonColumn {
  table: string;
  column: string;
  /** The whole value is a list of ids of this table, or an object keyed by them. */
  list?: string;
  keyed?: string;
  /** Free-form: written by an agent too — an unknown number there is not ours to replace. */
  loose?: boolean;
}

const JSON_COLUMNS: JsonColumn[] = [
  { table: "post_types", column: "account_ids", list: "accounts" },
  { table: "post_variants", column: "media_ids", list: "media_files" },
  { table: "variant_revisions", column: "media_ids", list: "media_files" },
  { table: "chunk_versions", column: "media_ids", list: "media_files" },
  { table: "content_plans", column: "account_ids", list: "accounts" },
  { table: "content_plans", column: "excluded_account_ids", list: "accounts" },
  { table: "content_plans", column: "chunk_ids", list: "chunks" },
  { table: "content_plans", column: "variant_formats", keyed: "accounts" },
  { table: "agent_tasks", column: "account_ids", list: "accounts" },
  { table: "agent_tasks", column: "payload" },
  { table: "agent_tasks", column: "result", loose: true },
  { table: "agent_tasks", column: "progress", loose: true },
  { table: "agent_workers", column: "allowed_project_ids", list: "projects" },
  { table: "review_events", column: "data" },
  { table: "video_notes", column: "props" },
  { table: "video_notes", column: "thread" },
  { table: "agent_task_logs", column: "data", loose: true },
  { table: "chunks", column: "bindings" },
];

// ---- the migration ----------------------------------------------------------------------------

class Ids {
  private maps = new Map<string, Map<number, string>>();
  readonly dangling: Array<[entity: string, oldId: number, newId: string]> = [];
  private seq = 0;
  private ms = 0;

  /** The next id, never smaller than the previous one: `createdAt` orders, ties go by the call order. */
  next(createdAt: number): string {
    const at = Number.isFinite(createdAt) ? Math.min(createdAt, Date.now()) : 0;
    if (at > this.ms) {
      this.ms = at;
      this.seq = 0;
    } else if (this.seq < 0xfff) {
      this.seq += 1;
    } else {
      this.ms += 1;
      this.seq = 0;
    }
    return uuid7(this.ms, this.seq);
  }

  restart() {
    this.ms = 0;
    this.seq = 0;
  }

  set(entity: string, oldId: number, newId: string) {
    if (!this.maps.has(entity)) this.maps.set(entity, new Map());
    this.maps.get(entity)!.set(oldId, newId);
  }

  get(entity: string, oldId: number): string | undefined {
    return this.maps.get(entity)?.get(oldId);
  }

  /** The uuid of a referenced row; a deleted one gets (once) a uuid that matches nothing. */
  of(entity: string, oldId: number): string {
    let id = this.get(entity, oldId);
    if (!id) {
      id = uuid7(Date.now(), 0);
      this.set(entity, oldId, id);
      this.dangling.push([entity, oldId, id]);
    }
    return id;
  }
}

/** A stored number (or numeric string) that can be an id; anything else (0, null, text) is not one. */
function oldIdOf(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function one(ids: Ids, entity: string, value: unknown, loose: boolean): unknown {
  const old = oldIdOf(value);
  if (old === null) return value;
  return loose ? (ids.get(entity, old) ?? value) : ids.of(entity, old);
}

function list(ids: Ids, entity: string, value: unknown[], loose: boolean): unknown[] {
  return value.map((v) => (v && typeof v === "object" ? walk(ids, v, loose) : one(ids, entity, v, loose)));
}

function keyed(ids: Ids, entity: string, value: Record<string, unknown>, loose: boolean): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [String(one(ids, entity, k, loose)), v]));
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Replaces every id the key names say is one. Loose values stop at `items` (platform comments and ids). */
function walk(ids: Ids, value: unknown, loose: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => walk(ids, v, loose));
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (loose && key === "items") {
      out[key] = v;
    } else if (KEYS[key]) {
      out[key] = Array.isArray(v) ? list(ids, KEYS[key], v, loose) : one(ids, KEYS[key], v, loose);
    } else if (KEYED[key] && isObject(v)) {
      out[key] = keyed(ids, KEYED[key], v, loose);
    } else if (OBJECTS[key] && (isObject(v) || Array.isArray(v))) {
      const entry = (item: unknown) => {
        if (!isObject(item)) return walk(ids, item, loose);
        const inner = walk(ids, item, loose) as Record<string, unknown>;
        return "id" in inner ? { ...inner, id: one(ids, OBJECTS[key], inner.id, loose) } : inner;
      };
      out[key] = Array.isArray(v) ? v.map(entry) : entry(v);
    } else {
      out[key] = walk(ids, v, loose);
    }
  }
  return out;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** «(правка #12)» in a chunk note: of a task's payload or of its journal entry. */
function rewriteNoteRefs(ids: Ids, value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\(правка #(\d+)\)/g, (all, n) => (ids.get("video_notes", Number(n)) ? `(правка #${ids.get("video_notes", Number(n))})` : all));
  if (Array.isArray(value)) return value.map((v) => rewriteNoteRefs(ids, v));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewriteNoteRefs(ids, v)]));
}

/**
 * The instructions of a revise task with edits name rows as «#12» (services/video/notes.ts): note
 * lines, «(правка #12)», «картинка #7», the chunk of a chunk edit and the other variants shared edits
 * apply to. The agent answers by those ids, so they follow. Numbers of rows that are gone stay.
 */
function rewriteInstructions(ids: Ids, text: string, noteIds: Set<string>): string {
  const swap = (entity: string, raw: string) => ids.get(entity, Number(raw)) ?? raw;
  return String(rewriteNoteRefs(ids, text))
    .replace(/^#(\d+)(?= )/gm, (all, n) => (noteIds.has(swap("video_notes", n)) ? `#${swap("video_notes", n)}` : all))
    .replace(/картинка #(\d+)/g, (_m, n) => `картинка #${swap("media_files", n)}`)
    .replace(/\(#(\d+)(?=, он в)/g, (_m, n) => `(#${swap("chunks", n)}`)
    .replace(/(относятся и к вариантам: )([^\n]*)/g, (_m, head: string, rest: string) => head + rest.replace(/\(#(\d+)\)/g, (_x, n) => `(#${swap("post_variants", n)})`));
}

async function columnsOf(run: Run, dialect: string, table: string): Promise<string[]> {
  if (dialect === "postgres") {
    const rows = await run.rows<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position",
      [table],
    );
    return rows.map((r) => r.column_name);
  }
  return (await run.rows<{ name: string }>(`PRAGMA table_info(\`${table}\`)`)).map((r) => r.name);
}

/** Postgres: drop the foreign keys, turn the columns into text, let `rewrite` fill them, then uuid. */
async function postgres(run: Run, columns: Map<string, string[]>, rewrite: () => Promise<void>) {
  const fks = await run.rows<{ table: string; name: string; def: string }>(
    `SELECT c.conrelid::regclass::text AS "table", c.conname AS name, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c
      WHERE c.contype = 'f' AND c.connamespace = current_schema()::regnamespace
        AND c.confrelid::regclass::text = ANY (string_to_array($1, ','))`,
    [Object.keys(TABLES).join(",")],
  );
  for (const fk of fks) await run(`ALTER TABLE ${fk.table} DROP CONSTRAINT "${fk.name}"`);
  for (const [table, names] of columns) {
    for (const column of names) {
      if (column === "id") await run(`ALTER TABLE "${table}" ALTER COLUMN id DROP DEFAULT`);
      await run(`ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE text USING "${column}"::text`);
    }
  }
  await rewrite();
  for (const [table, names] of columns) {
    // The cast refuses anything that is still a number: that aborts the whole migration.
    for (const column of names) await run(`ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE uuid USING "${column}"::uuid`);
  }
  for (const fk of fks) await run(`ALTER TABLE ${fk.table} ADD CONSTRAINT "${fk.name}" ${fk.def}`);
  for (const table of Object.keys(TABLES)) await run(`DROP SEQUENCE IF EXISTS "${table}_id_seq"`);
}

/** SQLite cannot change a column type: every table is rebuilt from its own CREATE statement. */
async function sqlite(run: Run, columns: Map<string, string[]>, rewrite: () => Promise<void>) {
  for (const [table, names] of columns) {
    const [{ sql }] = await run.rows<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = $1", [table]);
    const indexes = await run.rows<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = $1 AND sql IS NOT NULL", [table]);
    let create = sql;
    for (const column of names) {
      const definition = new RegExp(`([\`"]${column}[\`"] )(BIGINT|INTEGER)( PRIMARY KEY)?( AUTOINCREMENT)?`);
      if (!definition.test(create)) throw new Error(`v18: cannot find the definition of ${table}.${column} in: ${sql}`);
      create = create.replace(definition, (_m, head, _type, primary) => `${head}TEXT${primary ?? ""}`);
    }
    const temp = `${table}__v18`;
    create = create.replace(/^CREATE TABLE [`"]?[a-z_]+[`"]?/i, `CREATE TABLE \`${temp}\``);
    await run(create);
    const all = (await columnsOf(run, "sqlite", table)).map((c) => `\`${c}\``).join(", ");
    await run(`INSERT INTO \`${temp}\` (${all}) SELECT ${all} FROM \`${table}\``);
    await run(`DROP TABLE \`${table}\``);
    await run(`ALTER TABLE \`${temp}\` RENAME TO \`${table}\``);
    for (const index of indexes) await run(index.sql);
  }
  await rewrite();
}

async function migrate(run: Run, dialect: string) {
  const ids = new Ids();

  // 1. The schema is what this file thinks it is.
  const tables: Record<string, Record<string, string>> = { ...TABLES };
  for (const [table, refs] of Object.entries(LEGACY_TABLES)) {
    if ((await columnsOf(run, dialect, table).catch(() => [])).length) tables[table] = refs;
  }
  const columns = new Map<string, string[]>();
  for (const [table, refs] of Object.entries(tables)) {
    const present = await columnsOf(run, dialect, table);
    if (!present.length) throw new Error(`v18: table ${table} is missing`);
    for (const column of present) {
      if (/_id$/.test(column) && !refs[column] && !USER_COLUMNS.has(column)) throw new Error(`v18: unknown id column ${table}.${column}`);
    }
    const missing = Object.keys(refs).filter((c) => !present.includes(c));
    if (missing.length) throw new Error(`v18: ${table} has no column ${missing.join(", ")}`);
    columns.set(table, [...(table in TABLES ? ["id"] : []), ...Object.keys(refs)]);
  }

  // 2. A new id for every row.
  await run(
    `CREATE TABLE legacy_ids (entity VARCHAR(32) NOT NULL, old_id BIGINT NOT NULL, new_id ${dialect === "postgres" ? "uuid" : "TEXT"} NOT NULL,
      dangling BOOLEAN NOT NULL DEFAULT FALSE, PRIMARY KEY (entity, old_id))`,
  );
  const insertMap = async (rows: Array<[string, number, string]>, dangling: boolean) => {
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const values = chunk.map((_r, n) => `($${n * 3 + 1}, $${n * 3 + 2}, $${n * 3 + 3}, ${dangling ? "TRUE" : "FALSE"})`).join(", ");
      await run(`INSERT INTO legacy_ids (entity, old_id, new_id, dangling) VALUES ${values}`, chunk.flat());
    }
  };
  for (const table of Object.keys(TABLES)) {
    const rows = await run.rows<{ id: string | number; created_at: unknown }>(`SELECT id, created_at FROM ${table} ORDER BY id`);
    ids.restart();
    const pairs: Array<[string, number, string]> = rows.map((row) => {
      const raw = row.created_at;
      const created = typeof raw === "number" ? raw : raw instanceof Date ? raw.getTime() : new Date(String(raw)).getTime();
      const id = ids.next(created);
      ids.set(table, Number(row.id), id);
      return [table, Number(row.id), id];
    });
    await insertMap(pairs, false);
  }

  // 3. A foreign key must resolve; collect the soft references to deleted rows before anything moves.
  const fkColumns = new Set<string>();
  if (dialect === "postgres") {
    const rows = await run.rows<{ table: string; column: string }>(
      `SELECT c.conrelid::regclass::text AS "table", a.attname AS "column" FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.connamespace = current_schema()::regnamespace`,
    );
    for (const r of rows) fkColumns.add(`${r.table}.${r.column}`);
  } else {
    for (const table of Object.keys(tables)) {
      for (const r of await run.rows<{ from: string }>(`PRAGMA foreign_key_list(\`${table}\`)`)) fkColumns.add(`${table}.${r.from}`);
    }
  }
  const soft: Array<[string, number, string]> = [];
  for (const [table, refs] of Object.entries(tables)) {
    for (const [column, target] of Object.entries(refs)) {
      const rows = await run.rows<{ ref: string | number }>(`SELECT DISTINCT ${column} AS ref FROM ${table} WHERE ${column} IS NOT NULL`);
      for (const { ref } of rows) {
        const old = Number(ref);
        if (ids.get(target, old)) continue;
        if (fkColumns.has(`${table}.${column}`)) throw new Error(`v18: ${table}.${column} = ${old} points to no row of ${target}`);
        // `0` and friends were never ids; they still need a uuid-shaped value that matches nothing.
        soft.push([target, old, ids.of(target, old)]);
      }
    }
  }
  await insertMap(soft, true);
  const savedSoft = ids.dangling.length;

  // 4. Column types and values.
  const rewrite = async () => {
    for (const [table, refs] of Object.entries(tables)) {
      for (const column of columns.get(table)!) {
        const target = column === "id" ? table : refs[column];
        await run(
          // `old_id = CAST(…)`, not the other way round: so the primary key of legacy_ids is used.
          `UPDATE ${table} SET ${column} = (SELECT CAST(m.new_id AS TEXT) FROM legacy_ids m WHERE m.entity = '${target}' AND m.old_id = CAST(${table}.${column} AS BIGINT))
            WHERE ${column} IS NOT NULL`,
        );
        if (dialect !== "postgres") {
          const [{ n }] = await run.rows<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${column} IS NOT NULL AND length(${column}) <> 36`);
          if (Number(n)) throw new Error(`v18: ${n} value(s) of ${table}.${column} were not converted`);
        }
      }
    }
  };
  // The UPDATE above would turn an unresolved reference into NULL: step 3 guarantees there is none.
  if (dialect === "postgres") await postgres(run, columns, rewrite);
  else await sqlite(run, columns, rewrite);

  // 5. Ids inside JSON.
  for (const spec of JSON_COLUMNS) {
    const rows = await run.rows<{ id: string; value: unknown }>(`SELECT id, ${spec.column} AS value FROM ${spec.table} WHERE ${spec.column} IS NOT NULL`);
    for (const row of rows) {
      const value = parseJson(row.value);
      const loose = !!spec.loose;
      let next: unknown;
      if (spec.list) next = Array.isArray(value) ? list(ids, spec.list, value, loose) : value;
      else if (spec.keyed) next = isObject(value) ? keyed(ids, spec.keyed, value, loose) : value;
      else next = walk(ids, value, loose);
      if (spec.column === "payload" || spec.column === "data") next = rewriteNoteRefs(ids, next);
      if (JSON.stringify(next) === JSON.stringify(value)) continue;
      await run(`UPDATE ${spec.table} SET ${spec.column} = $1 WHERE id = $2`, [JSON.stringify(next), row.id]);
    }
  }

  // 6. Ids inside text: task instructions, media links.
  for (const task of await run.rows<{ id: string; instructions: string; payload: unknown }>("SELECT id, instructions, payload FROM agent_tasks WHERE instructions IS NOT NULL")) {
    const payload = parseJson(task.payload);
    const noteIds = isObject(payload) && Array.isArray(payload.videoNoteIds) ? new Set(payload.videoNoteIds.map(String)) : null;
    if (!noteIds?.size) continue;
    const next = rewriteInstructions(ids, task.instructions, noteIds);
    if (next !== task.instructions) await run("UPDATE agent_tasks SET instructions = $1 WHERE id = $2", [next, task.id]);
  }
  const oldOf = new Map<string, number>();
  for (const r of await run.rows<{ old_id: string; new_id: string }>("SELECT old_id, new_id FROM legacy_ids WHERE entity = 'media_files'")) {
    oldOf.set(String(r.new_id), Number(r.old_id));
  }
  for (const m of await run.rows<{ id: string; file_url: string | null; preview_url: string | null; metadata: unknown }>(
    "SELECT id, file_url, preview_url, metadata FROM media_files",
  )) {
    const url = (v: string | null) => v && v.replace(/^\/media\/(\d+)(?=$|[/?])/, (all, n) => (ids.get("media_files", Number(n)) ? `/media/${ids.get("media_files", Number(n))}` : all));
    const meta = parseJson(m.metadata);
    // Derived files (frames, filmstrip, playback copy) stay where they are: `.derived/<old number>/`.
    const metadata = { ...(isObject(meta) ? meta : {}), derivedKey: String(oldOf.get(String(m.id))) };
    await run("UPDATE media_files SET file_url = $1, preview_url = $2, metadata = $3 WHERE id = $4", [url(m.file_url), url(m.preview_url), JSON.stringify(metadata), m.id]);
  }

  const late = ids.dangling.slice(savedSoft);
  await insertMap(late, true);
  if (ids.dangling.length) {
    const count = new Map<string, number>();
    for (const [entity] of ids.dangling) count.set(entity, (count.get(entity) ?? 0) + 1);
    console.warn(
      `[app-openpost:v18_uuid_ids] references to deleted rows kept as ids that match nothing: ${[...count].map(([e, n]) => `${e} ×${n}`).join(", ")} (legacy_ids.dangling)`,
    );
  }

  if (dialect !== "postgres") {
    const broken = await run.rows("PRAGMA foreign_key_check");
    if (broken.length) throw new Error(`v18: foreign key check failed: ${JSON.stringify(broken.slice(0, 5))}`);
  }
}

export async function up({ context }: { context: QI }) {
  const sequelize = context.sequelize;
  const dialect = sequelize.getDialect();
  const runner = (transaction?: Transaction): Run => {
    const exec = (sql: string, bind?: unknown[], type?: QueryTypes) =>
      sequelize.query(sql, { transaction, ...(bind?.length ? { bind } : {}), ...(type ? { type } : {}), raw: true });
    const run = (async (sql: string, bind?: unknown[]) => {
      await exec(sql, bind);
    }) as Run;
    run.rows = async <T>(sql: string, bind?: unknown[]) => (await exec(sql, bind, QueryTypes.SELECT)) as T[];
    return run;
  };

  if (dialect === "postgres") {
    await sequelize.transaction((t) => migrate(runner(t), dialect));
    return;
  }
  // SQLite: dropping a table with foreign keys on would cascade into the rows that reference it, and
  // the switch only works outside a transaction — so the transaction is by hand, on one connection.
  const run = runner();
  const [{ foreign_keys: before }] = await run.rows<{ foreign_keys: number }>("PRAGMA foreign_keys");
  await run("PRAGMA foreign_keys = OFF");
  try {
    await run("BEGIN IMMEDIATE");
    try {
      await migrate(run, dialect);
      await run("COMMIT");
    } catch (e) {
      await run("ROLLBACK");
      throw e;
    }
  } finally {
    await run(`PRAGMA foreign_keys = ${Number(before) ? "ON" : "OFF"}`);
  }
}

export async function down() {
  throw new Error("v18_uuid_ids cannot be undone: restore the database backup taken before the update.");
}
