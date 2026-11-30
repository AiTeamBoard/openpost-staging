import "reflect-metadata";
import { Sequelize } from "sequelize-typescript";
import { DataTypes } from "sequelize";
import { migrations } from "../migrations/index.js";
import { ALL_OPENPOST_MODELS } from "../models/openpost.models.js";
import { ProjectModel } from "../models/Project.js";

/**
 * Fresh in-memory SQLite with the real migrations applied (not model sync), plus a minimal
 * `userap` table standing in for adminizer's users. One per test file: `const db = await createTestDb()`.
 */
export async function createTestDb() {
  const sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  const qi = sequelize.getQueryInterface();
  await qi.createTable("userap", {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    login: { type: DataTypes.STRING, allowNull: true },
    is_administrator: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  });
  for (const m of migrations) await m.up({ context: qi });
  sequelize.addModels(ALL_OPENPOST_MODELS as never);

  let userSeq = 0;
  const fixtures = {
    async user(opts: { isAdmin?: boolean } = {}) {
      userSeq += 1;
      await qi.bulkInsert("userap", [{ login: `u${userSeq}`, is_administrator: !!opts.isAdmin }]);
      const [rows] = (await sequelize.query("SELECT max(id) AS id FROM userap")) as [Array<{ id: number }>, unknown];
      return rows[0].id;
    },
    async project(ownerId: number | null, extra: Partial<ProjectModel> = {}) {
      return ProjectModel.create({ name: "Test project", timezone: "Europe/Moscow", settings: {}, ownerId, ...extra } as never);
    },
  };

  return { sequelize, fixtures, close: () => sequelize.close() };
}
