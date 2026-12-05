import "reflect-metadata";
import { afterEach, describe, expect, it } from "vitest";
import { Sequelize } from "sequelize-typescript";
import { DataTypes, QueryTypes } from "sequelize";
import { migrations } from "./index.js";

/** SQLite with the migrations before v5 applied and some v1 data in it. */
async function legacyDb(opts: { withJob: boolean }) {
  const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  const qi = sequelize.getQueryInterface();
  await qi.createTable("userap", { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true } });
  // v18 turns ids into uuids: not part of the v1 database this test builds (it has its own test).
  for (const m of migrations.filter((m) => m.name !== "v5_drop_legacy" && m.name !== "v18_uuid_ids")) await m.up({ context: qi });

  const now = "2026-01-01 10:00:00.000 +00:00";
  const run = (sql: string) => sequelize.query(sql);
  await run(`INSERT INTO projects (id, name, timezone, settings, created_at, updated_at) VALUES (1, 'p', 'UTC', '{}', '${now}', '${now}')`);
  await run(`INSERT INTO accounts (id, project_id, name, social_network, credentials, created_at, updated_at) VALUES (1, 1, 'tg', 'telegram', '{}', '${now}', '${now}')`);
  await run(`INSERT INTO publications (id, project_id, name, status, statistics, created_at, updated_at) VALUES (1, 1, 'pub', 'scheduled', '{}', '${now}', '${now}')`);
  await run(`INSERT INTO post_variants (id, publication_id, account_id, content, comment, media_urls, automation_flags, status, created_at, updated_at)
             VALUES (1, 1, 1, '<p>old</p>', 'c', '[]', '{}', 'approved', '${now}', '${now}'),
                    (2, 1, 1, 'no media', NULL, '[]', '{}', 'pending_review', '${now}', '${now}')`);
  await run(`INSERT INTO media_files (id, project_id, variant_id, name, file_url, mime_type, size, metadata, created_at, updated_at)
             VALUES (7, 1, 1, 'b.jpg', 'x', 'image/jpeg', 1, '{}', '${now}', '${now}'),
                    (5, 1, 1, 'a.jpg', 'x', 'image/jpeg', 1, '{}', '${now}', '${now}')`);
  await run(`INSERT INTO publication_accounts (publication_id, account_id) VALUES (1, 1)`);
  // A variant that already has a v2 revision is left alone.
  await run(`INSERT INTO post_variants (id, publication_id, account_id, content, media_urls, automation_flags, status, created_at, updated_at)
             VALUES (3, 1, 1, 'v2', '[]', '{}', 'draft', '${now}', '${now}')`);
  await run(`INSERT INTO variant_revisions (id, variant_id, number, content, media_ids, author_type, created_at) VALUES (40, 3, 1, 'v2', '[]', 'agent', '${now}')`);
  await run(`UPDATE post_variants SET current_revision_id = 40 WHERE id = 3`);
  await run(`INSERT INTO review_events (variant_id, revision_id, action, actor_type, data, created_at) VALUES (3, 40, 'created', 'agent', '{}', '${now}')`);
  if (opts.withJob) {
    await run(`INSERT INTO jobs (type, publication_id, run_at, status, payload, created_at, updated_at) VALUES ('publish', 1, '${now}', 'pending', '{}', '${now}', '${now}')`);
  }

  const v5 = migrations.find((m) => m.name === "v5_drop_legacy")!;
  const all = <T>(sql: string) => sequelize.query(sql, { type: QueryTypes.SELECT }) as Promise<T[]>;
  const tables = async () => (await all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
  const columns = async (table: string) => Object.keys(await qi.describeTable(table));
  return { sequelize, qi, v5, all, tables, columns };
}

describe("migration v5_drop_legacy", () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => { await close?.(); close = null; });

  it("backfills revision #1, drops empty legacy tables and the NOT NULL legacy columns, keeps the data", async () => {
    const db = await legacyDb({ withJob: true });
    close = () => db.sequelize.close();
    await db.v5.up({ context: db.qi });

    const revs = await db.all<{ variant_id: number; number: number; content: string; media_ids: string; author_type: string; id: number }>(
      "SELECT * FROM variant_revisions ORDER BY variant_id",
    );
    expect(revs.map((r) => [r.variant_id, r.number, r.content, JSON.parse(r.media_ids), r.author_type])).toEqual([
      [1, 1, "<p>old</p>", [5, 7], "system"],
      [2, 1, "no media", [], "system"],
      [3, 1, "v2", [], "agent"],
    ]);
    const variants = await db.all<{ id: number; status: string; current_revision_id: number; media_ids: string }>(
      "SELECT id, status, current_revision_id, media_ids FROM post_variants ORDER BY id",
    );
    expect(variants.map((v) => [v.id, v.status, JSON.parse(v.media_ids)])).toEqual([
      [1, "approved", [5, 7]],
      [2, "pending_review", []],
      [3, "draft", []],
    ]);
    expect(variants[0].current_revision_id).toBe(revs[0].id);
    expect(variants[2].current_revision_id).toBe(40);

    // jobs and publication_accounts have rows: kept; webhook_subscriptions is empty: dropped.
    const tables = await db.tables();
    expect(tables).toContain("jobs");
    expect(tables).toContain("publication_accounts");
    expect(tables).not.toContain("webhook_subscriptions");

    expect(await db.columns("post_variants")).not.toContain("media_urls");
    expect(await db.columns("post_variants")).toEqual(expect.arrayContaining(["comment", "automation_flags", "status"]));
    expect(await db.columns("publications")).not.toContain("statistics");
    expect(await db.columns("publications")).toContain("status");

    // Nothing cascaded away; indexes and foreign keys are still there.
    expect((await db.all("SELECT id FROM review_events")).length).toBe(1);
    expect((await db.all("SELECT id FROM media_files")).length).toBe(2);
    const indexes = (await db.all<{ name: string }>("PRAGMA index_list('post_variants')")).map((i) => i.name);
    expect(indexes).toEqual(expect.arrayContaining(["post_variants_status", "post_variants_status_platform_scheduled_at"]));
    const fks = (await db.all<{ table: string }>("PRAGMA foreign_key_list('post_variants')")).map((f) => f.table).sort();
    expect(fks).toEqual(["accounts", "publications"]);
    expect((await db.all("PRAGMA foreign_key_check")).length).toBe(0);

    // Inserts without the dropped columns work.
    await db.sequelize.query(
      "INSERT INTO publications (project_id, name, created_at, updated_at) VALUES (1, 'new', '2026-01-02', '2026-01-02')",
    );
    await db.sequelize.query(
      "INSERT INTO post_variants (publication_id, account_id, content, created_at, updated_at, automation_flags) VALUES (1, 1, 'x', '2026-01-02', '2026-01-02', '{}')",
    );
  });

  it("drops all three legacy tables when they are empty; down brings the structure back", async () => {
    const db = await legacyDb({ withJob: false });
    close = () => db.sequelize.close();
    await db.sequelize.query("DELETE FROM publication_accounts");
    await db.v5.up({ context: db.qi });
    const tables = await db.tables();
    for (const t of ["jobs", "webhook_subscriptions", "publication_accounts"]) expect(tables).not.toContain(t);

    await db.v5.down({ context: db.qi });
    const back = await db.tables();
    for (const t of ["jobs", "webhook_subscriptions", "publication_accounts"]) expect(back).toContain(t);
    expect(await db.columns("post_variants")).toContain("media_urls");
    expect(await db.columns("publications")).toContain("statistics");
    expect((await db.all("SELECT id FROM post_variants")).length).toBe(3);
  });
});
