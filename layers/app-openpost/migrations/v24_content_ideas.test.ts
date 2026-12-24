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

  run("links each old post to its first generate task; down removes the columns", async () => {
    const sequelize = connect(dialect);
    close = () => sequelize.close();
    if (dialect === "postgres") await sequelize.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    const qi = sequelize.getQueryInterface();
    await qi.createTable("userap", { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, login: { type: DataTypes.STRING, allowNull: true } });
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

    await v24.up({ context: qi });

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

    await v24.down!({ context: qi });
    expect(Object.keys(await qi.describeTable("publications"))).not.toContain("origin_task_id");
    expect(Object.keys(await qi.describeTable("content_plans"))).not.toContain("ideas");
    expect(Object.keys(await qi.describeTable("publications"))).toContain("name");
  });
});
