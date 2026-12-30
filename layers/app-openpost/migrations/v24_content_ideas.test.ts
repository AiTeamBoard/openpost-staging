/**
 * v24 on a v23 database with posts already in it: old plans keep writing one post per run, old posts
 * learn which run they came from. SQLite always; Postgres too when PG_TEST_URL is set (an empty
 * throw-away database: the test drops its schema).
 */
import "reflect-metadata";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { Sequelize } from "sequelize-typescript";
import { DataTypes, QueryTypes } from "sequelize";
import { migrations } from "./index.js";
import { newId } from "../models/ids.js";

const v24 = migrations.find((m) => m.name === "v24_content_ideas")!;
const PG_URL = process.env.PG_TEST_URL;

function connect(dialect: "sqlite" | "postgres") {
  if (dialect === "sqlite") return new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  const dialectModule = process.env.PG_MODULE ? createRequire(import.meta.url)(process.env.PG_MODULE) : undefined;
  return new Sequelize(PG_URL!, { dialect: "postgres", logging: false, ...(dialectModule ? { dialectModule } : {}) });
}

describe.each(["sqlite", "postgres"] as const)("migration v24_content_ideas (%s)", { timeout: 90_000 }, (dialect) => {
  const run = it.skipIf(dialect === "postgres" && !PG_URL);
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  }, 60_000);

  async function emptyDatabase() {
    const sequelize = connect(dialect);
    close = () => sequelize.close();
    if (dialect === "postgres") await sequelize.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    const qi = sequelize.getQueryInterface();
    await qi.createTable("userap", { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, login: { type: DataTypes.STRING, allowNull: true } });
    return { sequelize, qi };
  }

  run("installs ideas, delegation and post formats together on an empty database", async () => {
    const { qi } = await emptyDatabase();
    for (const migration of migrations) await migration.up({ context: qi });
    expect((await qi.describeTable("content_plans")).ask_ideas.allowNull).toBe(false);
    expect((await qi.describeTable("agent_workers")).acts_for_owner.allowNull).toBe(false);
    expect((await qi.describeTable("post_types")).variant_formats.allowNull).toBe(false);
    expect((await qi.describeTable("publications")).format_plan.allowNull).toBe(true);
  });

  run.each(["v23", "v23 + post_type_formats"])("upgrades %s without losing formats or run history", async (baseline) => {
    const formats = migrations.find((m) => m.name === "post_type_formats")!;
    const permissions = migrations.find((m) => m.name === "v25_acts_for_owner")!;
    const tail = migrations.filter((m) => m.timestamp >= v24.timestamp && m.timestamp <= formats.timestamp);
    expect(tail.map((m) => m.name)).toEqual([v24.name, permissions.name, formats.name]);
    const local = baseline !== "v23";
    const { sequelize, qi } = await emptyDatabase();
    for (const m of migrations.filter((m) => m.timestamp < v24.timestamp)) await m.up({ context: qi });
    await sequelize.query("INSERT INTO userap (id, login) VALUES (1, 'admin')");

    /** Inserts a row, filling the NOT NULL columns the test does not care about. */
    const insert = async (table: string, row: Record<string, unknown>) => {
      const info = (await qi.describeTable(table)) as Record<string, { type: string; allowNull: boolean; defaultValue: unknown }>;
      const full: Record<string, unknown> = { ...row };
      for (const [name, col] of Object.entries(info)) {
        if (name in full) continue;
        if (name === "created_at" || name === "updated_at" || (!col.allowNull && /TIMESTAMP|DATE/i.test(col.type))) full[name] = "2026-01-01 00:00:00.000 +00:00";
        else if (!col.allowNull && col.defaultValue == null) {
          full[name] = /JSON/i.test(col.type) ? "{}" : /INT|DOUBLE|FLOAT|NUMERIC/i.test(col.type) ? 0 : /BOOL|TINYINT/i.test(col.type) ? false : "x";
        }
      }
      const names = Object.keys(full);
      await sequelize.query(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_n, i) => `$${i + 1}`).join(", ")})`, { bind: names.map((n) => full[n]) });
    };
    const [project, plan, first, later, written, byHand] = Array.from({ length: 6 }, () => newId());
    await insert("projects", { id: project, owner_id: 1, name: "P" });
    await insert("content_plans", { id: plan, project_id: project, name: "план", cron: "0 10 * * 1" });
    await insert("publications", { id: written, project_id: project, name: "из плана" });
    await insert("publications", { id: byHand, project_id: project, name: "от руки" });
    const task = { project_id: project, publication_id: written, type: "generate", status: "done", title: "t" };
    // The later run is inserted first: the order is by creation time, not by insertion.
    await insert("agent_tasks", { ...task, id: later, plan_id: null, created_at: "2026-02-01 00:00:00.000 +00:00" });
    await insert("agent_tasks", { ...task, id: first, plan_id: plan, created_at: "2026-01-01 00:00:00.000 +00:00" });

    // The local branch already recorded post_type_formats in Umzug before v24 and v25 arrived.
    const typeId = newId();
    const accountId = newId();
    await insert("post_types", { id: typeId, project_id: project, name: "Posts" });
    await insert("agent_workers", { id: newId(), owner_id: 1, name: "Agent" });
    const savedFormats = { [accountId]: ["post", "short"] };
    const savedPlan = { postTypeId: typeId, formats: savedFormats };
    if (local) {
      await formats.up({ context: qi });
      await sequelize.query("UPDATE post_types SET variant_formats = $1", { bind: [JSON.stringify(savedFormats)] });
      await sequelize.query("UPDATE publications SET format_plan = $1 WHERE id = $2", { bind: [JSON.stringify(savedPlan), written] });
    }
    for (const m of tail) {
      if (!local || m !== formats) await m.up({ context: qi });
    }
    const json = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;
    const [type] = await sequelize.query<{ variant_formats: unknown }>("SELECT variant_formats FROM post_types", { type: QueryTypes.SELECT });
    const [post] = await sequelize.query<{ format_plan: unknown }>("SELECT format_plan FROM publications WHERE id = $1", {
      bind: [written], type: QueryTypes.SELECT,
    });
    expect(json(type.variant_formats)).toEqual(local ? savedFormats : {});
    expect(json(post.format_plan)).toEqual(local ? savedPlan : null);
    const [worker] = await sequelize.query<{ acts_for_owner: boolean | number }>("SELECT acts_for_owner FROM agent_workers", { type: QueryTypes.SELECT });
    expect(Boolean(worker.acts_for_owner)).toBe(false);
    expect((await qi.describeTable("oauth_grants")).acts_for_owner.allowNull).toBe(false);

    const rows = await sequelize.query<{ id: string; plan_id: string | null; origin_task_id: string | null }>(
      "SELECT id, plan_id, origin_task_id FROM publications",
      { type: QueryTypes.SELECT },
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, [r.plan_id, r.origin_task_id]]))).toEqual({
      [written]: [plan, first],
      [byHand]: [null, null],
    });
    const [saved] = await sequelize.query<{ ideas: number; picks: number; ask_ideas: boolean | number }>("SELECT ideas, picks, ask_ideas FROM content_plans", {
      type: QueryTypes.SELECT,
    });
    expect([Number(saved.ideas), Number(saved.picks), Boolean(saved.ask_ideas)]).toEqual([1, 1, true]);

    await permissions.down!({ context: qi });
    await v24.down!({ context: qi });
    expect(Object.keys(await qi.describeTable("publications"))).not.toContain("origin_task_id");
    expect(Object.keys(await qi.describeTable("content_plans"))).not.toContain("ideas");
    expect(Object.keys(await qi.describeTable("publications"))).toContain("name");
  });
});
