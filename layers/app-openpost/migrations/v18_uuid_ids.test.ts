/**
 * v18 (numbers → uuids) on a v17 database with a row in every table and every kind of reference.
 * SQLite always; Postgres too when PG_TEST_URL is set (an empty throw-away database: the test
 * drops its schema). PG_MODULE: path of the `pg` package when it is not installed here.
 */
import "reflect-metadata";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sequelize } from "sequelize-typescript";
import { DataTypes, QueryTypes } from "sequelize";
import { migrations } from "./index.js";
import { ALL_OPENPOST_MODELS } from "../models/openpost.models.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { ReviewEventModel } from "../models/ReviewEvent.js";
import { PublicationModel } from "../models/Publication.js";
import { newId } from "../models/ids.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const v18 = migrations.find((m) => m.name === "v18_uuid_ids")!;
/** What a v17 database went through, and what runs on it after v18 — the app's models need the latter. */
const BEFORE_V18 = migrations.filter((m) => m.timestamp < v18.timestamp);
const AFTER_V18 = migrations.filter((m) => m.timestamp > v18.timestamp);
const PG_URL = process.env.PG_TEST_URL;

function connect(dialect: "sqlite" | "postgres") {
  if (dialect === "sqlite") return new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  const dialectModule = process.env.PG_MODULE ? createRequire(import.meta.url)(process.env.PG_MODULE) : undefined;
  return new Sequelize(PG_URL!, { dialect: "postgres", logging: false, ...(dialectModule ? { dialectModule } : {}) });
}

/** The ids the seed uses, per table: numbers far apart so a mix-up between tables shows. */
const SEED: Record<string, number[]> = {
  projects: [1, 2],
  rubrics: [11],
  audiences: [21],
  accounts: [31, 32],
  post_types: [41],
  publications: [51],
  post_variants: [61, 62],
  media_files: [71, 72],
  content_plans: [81],
  agent_workers: [91],
  agent_tasks: [101, 102],
  variant_revisions: [111, 112],
  review_events: [121, 122],
  video_notes: [131],
  agent_task_logs: [141, 142],
  agent_task_questions: [151],
  chunks: [161],
  chunk_versions: [171],
};

async function seeded(dialect: "sqlite" | "postgres") {
  const sequelize = connect(dialect);
  if (dialect === "postgres") await sequelize.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  const qi = sequelize.getQueryInterface();
  await qi.createTable("userap", { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, login: { type: DataTypes.STRING, allowNull: true } });
  for (const m of BEFORE_V18) await m.up({ context: qi });
  await sequelize.query("INSERT INTO userap (id, login) VALUES (1, 'admin')");

  let clock = Date.parse("2026-01-01T00:00:00Z");
  /** Inserts a row, filling the NOT NULL columns the test does not care about. */
  const insert = async (table: string, row: Record<string, unknown>) => {
    const info = (await qi.describeTable(table)) as Record<string, { type: string; allowNull: boolean; defaultValue: unknown }>;
    clock += 60_000;
    const full: Record<string, unknown> = { ...row };
    for (const [name, col] of Object.entries(info)) {
      if (name in full) continue;
      if (name === "created_at" || name === "updated_at" || (!col.allowNull && /TIMESTAMP|DATE/i.test(col.type))) full[name] = new Date(clock);
      else if (!col.allowNull && col.defaultValue == null && name !== "id") {
        full[name] = /JSON/i.test(col.type) ? {} : /INT|DOUBLE|FLOAT|NUMERIC/i.test(col.type) ? 0 : /BOOL|TINYINT/i.test(col.type) ? false : "x";
      }
    }
    const names = Object.keys(full);
    const values = names.map((n) => {
      const v = full[n];
      if (v instanceof Date) return v.toISOString().replace("T", " ").replace("Z", " +00:00"); // as Sequelize stores it in SQLite
      return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
    });
    await sequelize.query(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_n, i) => `$${i + 1}`).join(", ")})`, { bind: values });
  };

  await insert("projects", { id: 1, owner_id: 1, name: "RestoApp", timezone: "UTC", settings: { notify: { telegramChatIds: ["12345"] } } });
  await insert("projects", { id: 2, owner_id: 1, name: "Second" });
  await insert("rubrics", { id: 11, project_id: 1, name: "Новинки" });
  await insert("audiences", { id: 21, project_id: 1, name: "RU" });
  await insert("accounts", { id: 31, project_id: 1, audience_id: 21, name: "TG", social_network: "telegram", credentials: { chatId: "777", businessConnectionId: "31" } });
  await insert("accounts", { id: 32, project_id: 1, name: "VK", social_network: "vk" });
  await insert("post_types", { id: 41, project_id: 1, name: "Анонс", account_ids: [31, 32] });
  await insert("publications", { id: 51, project_id: 1, rubric_id: 11, name: "Пост" });
  await insert("post_variants", { id: 61, publication_id: 51, account_id: 31, content: "см. /media/71", media_ids: [71, 72], status: "pending_review" });
  await insert("post_variants", { id: 62, publication_id: 51, account_id: 32, content: "b", media_ids: [], status: "draft" });
  await insert("media_files", { id: 71, project_id: 1, variant_id: 61, name: "v.mp4", kind: "video", file_url: "/media/71", preview_url: "/media/71/frame?t=1.00&w=640", mime_type: "video/mp4", metadata: { av: { status: "done" } }, storage_path: "1/2026-01/a.mp4" });
  await insert("media_files", { id: 72, project_id: 1, name: "i.png", file_url: "/media/72", mime_type: "image/png", storage_path: "1/2026-01/b.png" });
  await insert("content_plans", {
    id: 81, project_id: 1, topic_id: 11, post_type_id: 41, prototype_account_id: 31, name: "план", cron: "0 10 * * 1", brief: "b",
    account_ids: [31, 32], excluded_account_ids: [32], chunk_ids: [161, 999], variant_formats: { "31": "short" },
  });
  await insert("agent_workers", { id: 91, owner_id: 1, name: "agent", key_prefix: "opw_a", key_hash: "h", status: "active", allowed_project_ids: [1, 404] });
  await insert("agent_tasks", {
    id: 101, project_id: 1, plan_id: 81, publication_id: 51, variant_id: 61, worker_id: 91, assigned_worker_id: 91, created_by_worker_id: 91,
    type: "revise", status: "claimed", title: "Доработка", run_at: new Date(clock), account_ids: [31],
    instructions: "Правки на видео (1), ответьте по каждой через openpost.video.notes.resolve:\n#131 0:01 · чанк: используй чанк «лого» (#161, он в `chunks` задания) (правка #131)\nОбщие правки (без пометки) относятся и к вариантам: VK (#62). Всё.\n#5 не правка",
    payload: {
      revisionId: 111, topicId: 11, videoNoteIds: [131], chunkIds: [161], chunkNotes: { "161": "0:01: сюда (правка #131)" },
      chunks: [{ chunkId: 161, versionId: 171, forAccountIds: [31], forFormats: ["short"], source: "explicit" }],
      plan: { id: 81, name: "план", topicId: 11, postTypeId: 41 }, postType: { id: 41, name: "Анонс" },
      prototype: { accountId: 31, restAccountIds: [32] }, prototypeVariantId: 61, variantFormats: { "31": "short" },
      referenceMediaIds: [72], publishTaskId: 102, feedbackCheck: "off", attemptsLimit: 3,
    },
    result: { variantId: 61, revisionId: 112, screenshotMediaId: null, byUserId: 1, items: [{ accountId: 31, url: "https://x" }], postId: 61 },
  });
  await insert("agent_tasks", { id: 102, project_id: 1, publication_id: 51, variant_id: 62, type: "publish", status: "pending", title: "Публикация", run_at: new Date(clock), instructions: "#131 чужой текст", account_ids: [32] });
  await insert("variant_revisions", { id: 111, variant_id: 61, number: 1, content: "a", media_ids: [71], author_type: "agent", author_worker_id: 91, author_user_id: null });
  await insert("variant_revisions", { id: 112, variant_id: 61, number: 2, content: "a2", media_ids: [71, 72], author_type: "user", author_user_id: 1 });
  await sequelize.query("UPDATE post_variants SET current_revision_id = 112, approved_revision_id = 111, approved_by_user_id = 1, screenshot_media_id = 72 WHERE id = 61");
  await insert("review_events", { id: 121, variant_id: 61, revision_id: 111, worker_id: 91, task_id: 101, action: "created", actor_type: "agent", data: {} });
  // Revision 999 (a column without a foreign key) and task 998 (in JSON) are gone: such references must
  // survive as «something that is not there».
  await insert("review_events", { id: 122, variant_id: 61, user_id: 1, action: "changes_requested", actor_type: "user", data: { videoNoteIds: [131], sharedWith: 61, cancelledTaskIds: [101, 998], chunks: [{ chunkId: 161, name: "лого", note: "(правка #131)" }] } });
  await insert("video_notes", {
    id: 131, variant_id: 61, publication_id: 51, revision_id: 111, media_id: 71, asset_media_id: 72, resolved_revision_id: 999, author_worker_id: 91,
    kind: "chunk", start_sec: 1, props: { chunkId: 161, x: 50 }, thread: [{ actorType: "agent", workerId: 91, userId: null, revisionId: 112, text: "ok" }], status: "open", author_type: "agent",
  });
  await insert("agent_task_logs", { id: 141, task_id: 101, project_id: 1, worker_id: 91, attempt: 1, kind: "claimed", level: "info", message: "m", actor_type: "agent", data: { workerId: 91 } });
  await insert("agent_task_logs", { id: 142, task_id: 101, project_id: 1, attempt: 1, kind: "progress", level: "info", message: "m2", actor_type: "agent", data: { questionId: 151, postId: 5 } });
  await insert("agent_task_questions", { id: 151, task_id: 101, project_id: 1, worker_id: 91, question: "?", options: [{ id: "1", label: "да" }], status: "open" });
  await insert("chunks", { id: 161, project_id: 1, name: "лого", current_version_id: 171, bindings: { topicIds: [11], postTypeIds: [41], audienceIds: [21], accountIds: [31], networks: ["vk"], formats: [] } });
  await insert("chunk_versions", { id: 171, chunk_id: 161, number: 1, media_ids: [72], created_by_worker_id: 91, created_by_user_id: 1 });

  const all = <T = Record<string, any>>(sql: string) => sequelize.query(sql, { type: QueryTypes.SELECT, raw: true }) as Promise<T[]>;
  return { sequelize, qi, all };
}

const json = (v: unknown): any => (typeof v === "string" ? JSON.parse(v) : v);

describe.each(["sqlite", "postgres"] as const)("migration v18_uuid_ids (%s)", { timeout: 90_000 }, (dialect) => {
  const run = it.skipIf(dialect === "postgres" && !PG_URL);
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  }, 60_000);

  run("turns every id and reference into the uuid of the same row", async () => {
    const db = await seeded(dialect);
    close = () => db.sequelize.close();
    const before: Record<string, Record<string, any>[]> = {};
    for (const table of Object.keys(SEED)) before[table] = await db.all(`SELECT * FROM ${table} ORDER BY id`);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await v18.up({ context: db.qi });
    expect(warn.mock.calls.flat().join(" ")).toContain("references to deleted rows");
    warn.mockRestore();

    const map = await db.all<{ entity: string; old_id: string | number; new_id: string; dangling: boolean | number }>("SELECT * FROM legacy_ids");
    const M = (entity: string, old: number): string => {
      const row = map.find((r) => r.entity === entity && Number(r.old_id) === old);
      expect(row, `${entity} ${old}`).toBeTruthy();
      return row!.new_id;
    };
    // One new id per row, and exactly the references to deleted rows are marked as such.
    expect(map.filter((r) => !r.dangling)).toHaveLength(Object.values(SEED).flat().length);
    expect(map.filter((r) => r.dangling).map((r) => `${r.entity} ${Number(r.old_id)}`).sort()).toEqual(["agent_tasks 998", "chunks 999", "projects 404", "variant_revisions 999"]);
    for (const r of map) expect(r.new_id).toMatch(UUID);

    // Every table: the same rows in the same order, each `…_id` column pointing where it pointed.
    const USER = new Set(["owner_id", "user_id", "author_user_id", "created_by_user_id", "approved_by_user_id", "answered_by_user_id"]);
    const target: Record<string, string> = {
      project_id: "projects", audience_id: "audiences", rubric_id: "rubrics", publication_id: "publications", account_id: "accounts",
      current_revision_id: "variant_revisions", approved_revision_id: "variant_revisions", screenshot_media_id: "media_files", variant_id: "post_variants",
      topic_id: "rubrics", post_type_id: "post_types", prototype_account_id: "accounts", plan_id: "content_plans", worker_id: "agent_workers",
      assigned_worker_id: "agent_workers", created_by_worker_id: "agent_workers", author_worker_id: "agent_workers", revision_id: "variant_revisions",
      task_id: "agent_tasks", media_id: "media_files", asset_media_id: "media_files", resolved_revision_id: "variant_revisions",
      chunk_id: "chunks", current_version_id: "chunk_versions",
    };
    for (const [table, ids] of Object.entries(SEED)) {
      const rows = await db.all(`SELECT * FROM ${table} ORDER BY id`);
      expect(rows.map((r) => r.id), `${table}: ids, in the old order`).toEqual(ids.map((n) => M(table, n)));
      rows.forEach((row, i) => {
        const was = before[table][i];
        for (const column of Object.keys(was)) {
          if (!column.endsWith("_id")) continue;
          const want = was[column] == null ? null : USER.has(column) ? Number(was[column]) : M(target[column], Number(was[column]));
          expect(USER.has(column) && row[column] != null ? Number(row[column]) : row[column], `${table}.${column} of ${was.id}`).toEqual(want);
        }
      });
    }

    const [type, plan, variant, worker, chunk, version, note] = await Promise.all(
      ["post_types", "content_plans", "post_variants", "agent_workers", "chunks", "chunk_versions", "video_notes"].map(async (t) => (await db.all(`SELECT * FROM ${t} ORDER BY id`))[0]),
    );
    expect(json(type.account_ids)).toEqual([M("accounts", 31), M("accounts", 32)]);
    expect(json(plan.account_ids)).toEqual([M("accounts", 31), M("accounts", 32)]);
    expect(json(plan.excluded_account_ids)).toEqual([M("accounts", 32)]);
    expect(json(plan.chunk_ids)).toEqual([M("chunks", 161), M("chunks", 999)]);
    expect(json(plan.variant_formats)).toEqual({ [M("accounts", 31)]: "short" });
    expect(json(variant.media_ids)).toEqual([M("media_files", 71), M("media_files", 72)]);
    // A key limited to a deleted project must not widen to all projects.
    expect(json(worker.allowed_project_ids)).toEqual([M("projects", 1), M("projects", 404)]);
    expect(json(chunk.bindings)).toEqual({
      topicIds: [M("rubrics", 11)], postTypeIds: [M("post_types", 41)], audienceIds: [M("audiences", 21)], accountIds: [M("accounts", 31)], networks: ["vk"], formats: [],
    });
    expect(json(version.media_ids)).toEqual([M("media_files", 72)]);
    expect(json(note.props)).toEqual({ chunkId: M("chunks", 161), x: 50 });
    expect(json(note.thread)).toEqual([{ actorType: "agent", workerId: M("agent_workers", 91), userId: null, revisionId: M("variant_revisions", 112), text: "ok" }]);
    const revs = await db.all("SELECT media_ids FROM variant_revisions ORDER BY id");
    expect(revs.map((r) => json(r.media_ids))).toEqual([[M("media_files", 71)], [M("media_files", 71), M("media_files", 72)]]);

    const [task, publish] = await db.all("SELECT * FROM agent_tasks ORDER BY id");
    const noteId = M("video_notes", 131);
    expect(json(task.account_ids)).toEqual([M("accounts", 31)]);
    expect(json(task.payload)).toEqual({
      revisionId: M("variant_revisions", 111), topicId: M("rubrics", 11), videoNoteIds: [noteId], chunkIds: [M("chunks", 161)],
      chunkNotes: { [M("chunks", 161)]: `0:01: сюда (правка #${noteId})` },
      chunks: [{ chunkId: M("chunks", 161), versionId: M("chunk_versions", 171), forAccountIds: [M("accounts", 31)], forFormats: ["short"], source: "explicit" }],
      plan: { id: M("content_plans", 81), name: "план", topicId: M("rubrics", 11), postTypeId: M("post_types", 41) },
      postType: { id: M("post_types", 41), name: "Анонс" },
      prototype: { accountId: M("accounts", 31), restAccountIds: [M("accounts", 32)] },
      prototypeVariantId: M("post_variants", 61), variantFormats: { [M("accounts", 31)]: "short" },
      referenceMediaIds: [M("media_files", 72)], publishTaskId: M("agent_tasks", 102), feedbackCheck: "off", attemptsLimit: 3,
    });
    // The agent's own data: known keys follow, platform data and unknown keys stay.
    expect(json(task.result)).toEqual({
      variantId: M("post_variants", 61), revisionId: M("variant_revisions", 112), screenshotMediaId: null, byUserId: 1, items: [{ accountId: 31, url: "https://x" }], postId: 61,
    });
    expect(task.instructions).toBe(
      `Правки на видео (1), ответьте по каждой через openpost.video.notes.resolve:\n#${noteId} 0:01 · чанк: используй чанк «лого» (#${M("chunks", 161)}, он в \`chunks\` задания) (правка #${noteId})\nОбщие правки (без пометки) относятся и к вариантам: VK (#${M("post_variants", 62)}). Всё.\n#5 не правка`,
    );
    expect(publish.instructions).toBe("#131 чужой текст");

    const events = await db.all("SELECT data FROM review_events ORDER BY id");
    expect(json(events[1].data)).toEqual({
      videoNoteIds: [noteId], sharedWith: M("post_variants", 61), cancelledTaskIds: [M("agent_tasks", 101), M("agent_tasks", 998)],
      chunks: [{ chunkId: M("chunks", 161), name: "лого", note: `(правка #${noteId})` }],
    });
    const logs = await db.all("SELECT data FROM agent_task_logs ORDER BY id");
    expect(logs.map((l) => json(l.data))).toEqual([{ workerId: M("agent_workers", 91) }, { questionId: M("agent_task_questions", 151), postId: 5 }]);

    // Settings and credentials are not OpenPost ids.
    const [project] = await db.all("SELECT settings FROM projects ORDER BY id");
    expect(json(project.settings)).toEqual({ notify: { telegramChatIds: ["12345"] } });
    const [account] = await db.all("SELECT credentials FROM accounts ORDER BY id");
    expect(json(account.credentials)).toEqual({ chatId: "777", businessConnectionId: "31" });

    const [video, image] = await db.all("SELECT * FROM media_files ORDER BY id");
    expect(video.file_url).toBe(`/media/${M("media_files", 71)}`);
    expect(video.preview_url).toBe(`/media/${M("media_files", 71)}/frame?t=1.00&w=640`);
    expect(json(video.metadata)).toEqual({ av: { status: "done" }, derivedKey: "71" });
    expect([video.storage_path, image.storage_path]).toEqual(["1/2026-01/a.mp4", "1/2026-01/b.png"]);

    // The app's models read the result, relations and foreign keys work, new rows sort after old ones.
    for (const m of AFTER_V18) await m.up({ context: db.qi });
    db.sequelize.addModels(ALL_OPENPOST_MODELS as never);
    const loaded = (await PostVariantModel.findByPk(M("post_variants", 61), { include: [{ model: PublicationModel, as: "publication" }] }))!;
    expect(loaded.publication!.projectId).toBe(M("projects", 1));
    expect((await AgentTaskModel.findByPk(M("agent_tasks", 101)))!.variantId).toBe(loaded.id);
    const fresh = await ReviewEventModel.create({ variantId: loaded.id, action: "commented", actorType: "user", data: {} } as never);
    const journal = await ReviewEventModel.findAll({ order: [["id", "ASC"]] });
    expect(journal.map((e) => e.id)).toEqual([M("review_events", 121), M("review_events", 122), fresh.id]);
    await expect(PostVariantModel.create({ publicationId: newId(), content: "x" } as never)).rejects.toThrow();
    await PublicationModel.destroy({ where: { id: M("publications", 51) } });
    expect(await PostVariantModel.count()).toBe(0); // ON DELETE CASCADE survived
  });

  run("changes nothing when it meets something it does not know", async () => {
    const db = await seeded(dialect);
    close = () => db.sequelize.close();
    await db.qi.addColumn("publications", "mystery_id", { type: DataTypes.BIGINT, allowNull: true });
    await expect(v18.up({ context: db.qi })).rejects.toThrow("unknown id column publications.mystery_id");
    await db.qi.removeColumn("rubrics", "color").catch(() => undefined);
    expect((await db.all("SELECT id FROM projects ORDER BY id")).map((r) => Number(r.id))).toEqual([1, 2]);
    expect(Object.keys(await db.qi.describeTable("publications"))).toContain("mystery_id");
    await expect(db.all("SELECT * FROM legacy_ids")).rejects.toThrow();
  });

  run("rolls everything back when it fails half way", async () => {
    const db = await seeded(dialect);
    close = () => db.sequelize.close();
    // A table in the way of the SQLite rebuild / a view that blocks the Postgres type change.
    await db.sequelize.query(dialect === "sqlite" ? "CREATE TABLE chunk_versions__v18 (x INTEGER)" : "CREATE VIEW blocker AS SELECT id FROM chunk_versions");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(v18.up({ context: db.qi })).rejects.toThrow();
    vi.restoreAllMocks();
    for (const [table, ids] of Object.entries(SEED)) {
      expect((await db.all(`SELECT id FROM ${table} ORDER BY id`)).map((r) => Number(r.id)), table).toEqual(ids);
    }
    await expect(db.all("SELECT * FROM legacy_ids")).rejects.toThrow();
  });
});
