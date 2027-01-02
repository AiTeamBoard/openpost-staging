/**
 * v28_unify_topics_post_types + audience_routing ordering and backwards-compatibility tests.
 * Verifies:
 * - Migration order: post_type_formats -> v26_post_stats -> v27_account_stats -> v28_unify_topics_post_types -> audience_routing
 * - Disjoint projects keep post_types.id UUIDs 1-to-1, assign colors, migrate prompt/accounts/variant_formats/is_default
 * - Case-insensitive name collisions merge fields and remap content_plans.topic_id & chunks.bindings.topicIds
 * - Plans with both topic_id and post_type_id preserve topic_id and retain post_type account_ids when empty
 * - Legacy post_types table is NOT dropped in v28
 * - Compatibility layer works for GraphQL/MCP/service callers using topicId OR postTypeId
 */
import "reflect-metadata";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { Sequelize } from "sequelize-typescript";
import { DataTypes, QueryTypes } from "sequelize";
import { migrations } from "./index.js";
import { newId } from "../models/ids.js";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { RubricModel } from "../models/Rubric.js";
import { bindingsInput, createChunk, pickChunks } from "../services/chunks.js";
import { createPostType, findPostType, planAccountIds, postTypeDTO, updatePostType } from "../services/postTypes.js";
import { createTopic, deleteTopic, topicDTO, updateTopic } from "../services/topics.js";
import { createWorkflowService } from "../services/workflow/WorkflowServiceImpl.js";
import type { UserActor } from "../services/workflow/contracts.js";

const v28 = migrations.find((m) => m.name === "v28_unify_topics_post_types")!;
const PG_URL = process.env.PG_TEST_URL;

function connect(dialect: "sqlite" | "postgres") {
  if (dialect === "sqlite") return new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  const dialectModule = process.env.PG_MODULE ? createRequire(import.meta.url)(process.env.PG_MODULE) : undefined;
  return new Sequelize(PG_URL!, { dialect: "postgres", logging: false, ...(dialectModule ? { dialectModule } : {}) });
}

const parseJson = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);

describe.each(["sqlite", "postgres"] as const)("migration v28_unify_topics_post_types (%s)", { timeout: 90_000 }, (dialect) => {
  const run = it.skipIf(dialect === "postgres" && !PG_URL);
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  }, 60_000);

  async function setupAtV27() {
    const sequelize = connect(dialect);
    close = () => sequelize.close();
    if (dialect === "postgres") await sequelize.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    const qi = sequelize.getQueryInterface();
    await qi.createTable("userap", { id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }, login: { type: DataTypes.STRING, allowNull: true } });

    const preV28 = migrations.filter((m) => m.timestamp < v28.timestamp);
    expect(preV28.slice(-3).map((m) => m.name)).toEqual(["post_type_formats", "v26_post_stats", "v27_account_stats"]);
    for (const m of preV28) await m.up({ context: qi });
    await sequelize.query("INSERT INTO userap (id, login) VALUES (1, 'admin')");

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

    return { sequelize, qi, insert };
  }

  run("preserves UUIDs on disjoint data, merges collisions, keeps legacy table and applies audience_routing on rubrics", async () => {
    const { sequelize, qi, insert } = await setupAtV27();
    const [projDemo, projResto, projMix, acc1, acc2, acc3] = Array.from({ length: 6 }, () => newId());
    await insert("projects", { id: projDemo, owner_id: 1, name: "Demo" });
    await insert("projects", { id: projResto, owner_id: 1, name: "RestoApp" });
    await insert("projects", { id: projMix, owner_id: 1, name: "Mix" });

    // Demo: only rubrics
    const demoRubricId = newId();
    await insert("rubrics", { id: demoRubricId, project_id: projDemo, name: "Новости", color: "#22C55E", prompt: "Демо", formats: JSON.stringify(["text"]) });

    // RestoApp: only post_types
    const restoPtId = newId();
    await insert("post_types", {
      id: restoPtId, project_id: projResto, name: "Из индустрии", description: "Краткий обзор новости",
      account_ids: JSON.stringify([acc1, acc2]),
      variant_formats: JSON.stringify({ [acc1]: ["post", "short"] }),
      is_default: true,
    });
    const restoPlanId = newId();
    await insert("content_plans", {
      id: restoPlanId, project_id: projResto, name: "Из индустрии — ru", cron: "0 10 * * 1",
      post_type_id: restoPtId, topic_id: null, account_ids: JSON.stringify([]), excluded_account_ids: JSON.stringify([acc2]),
    });
    const restoChunkId = newId();
    await insert("chunks", {
      id: restoChunkId, project_id: projResto, name: "Знакомство",
      bindings: JSON.stringify({ topicIds: [], postTypeIds: [restoPtId], audienceIds: [], accountIds: [], networks: [], formats: [] }),
    });

    // Mix: name collision (case-insensitive trim) + dual-bound plan pointing to different rubric/post_type
    const mixRubricId = newId();
    const mixOtherRubricId = newId();
    const mixPtCollideId = newId();
    const mixPtSeparateId = newId();
    await insert("rubrics", { id: mixRubricId, project_id: projMix, name: "Анонс", color: "#EF4444", prompt: "Промпт темы", formats: JSON.stringify(["video"]) });
    await insert("rubrics", { id: mixOtherRubricId, project_id: projMix, name: "Другая тема", formats: JSON.stringify([]) });
    await insert("post_types", {
      id: mixPtCollideId, project_id: projMix, name: "  анонс ", description: "Описание типа",
      account_ids: JSON.stringify([acc1, acc2]), variant_formats: JSON.stringify({ [acc1]: ["post"] }), is_default: true,
    });
    await insert("post_types", {
      id: mixPtSeparateId, project_id: projMix, name: "Отдельный тип", description: "Отдельный",
      account_ids: JSON.stringify([acc2, acc3]), variant_formats: JSON.stringify({}), is_default: false,
    });
    const mixDualPlanId = newId();
    await insert("content_plans", {
      id: mixDualPlanId, project_id: projMix, name: "Двойная привязка", cron: "0 12 * * 1",
      topic_id: mixOtherRubricId, post_type_id: mixPtSeparateId,
      account_ids: JSON.stringify([]), excluded_account_ids: JSON.stringify([acc2]),
    });
    const mixChunkId = newId();
    await insert("chunks", {
      id: mixChunkId, project_id: projMix, name: "Чанк с коллизией",
      bindings: JSON.stringify({ topicIds: [], postTypeIds: [mixPtCollideId], audienceIds: [], accountIds: [], networks: [], formats: [] }),
    });

    const tail = migrations.filter((m) => m.timestamp >= v28.timestamp && m.timestamp <= 1767400000000);
    expect(tail.map((m) => m.name)).toEqual(["v28_unify_topics_post_types", "audience_routing"]);
    for (const m of tail) await m.up({ context: qi });

    // Legacy post_types table must remain for rollback safety.
    const tables = (await qi.showAllTables()).map((t) => (typeof t === "string" ? t : String((t as { tableName?: string }).tableName ?? "")));
    expect(tables).toContain("post_types");

    // audience_routing columns exist on rubrics (and NOT on post_types).
    const rubricCols = await qi.describeTable("rubrics");
    expect(rubricCols.selection_mode).toBeDefined();
    expect(rubricCols.audience_rules).toBeDefined();
    expect(rubricCols.excluded_account_ids).toBeDefined();
    expect(rubricCols.network_formats).toBeDefined();
    expect(rubricCols.media_presets).toBeDefined();
    const postTypeCols = await qi.describeTable("post_types");
    expect(postTypeCols.selection_mode).toBeUndefined();

    // RestoApp: UUID preserved 1-to-1, color set, prompt/accounts/variant_formats/is_default migrated.
    const [restoRubric] = await sequelize.query<Record<string, unknown>>(
      "SELECT id, name, color, prompt, account_ids, variant_formats, is_default FROM rubrics WHERE id = $1",
      { bind: [restoPtId], type: QueryTypes.SELECT },
    );
    expect(restoRubric.name).toBe("Из индустрии");
    expect(String(restoRubric.color)).toMatch(/^#[0-9A-F]{6}$/i);
    expect(restoRubric.prompt).toBe("Краткий обзор новости");
    expect(parseJson(restoRubric.account_ids)).toEqual([acc1, acc2]);
    expect(parseJson(restoRubric.variant_formats)).toEqual({ [acc1]: ["post", "short"] });
    expect(Boolean(restoRubric.is_default)).toBe(true);

    const [restoPlan] = await sequelize.query<{ topic_id: string; post_type_id: string }>(
      "SELECT topic_id, post_type_id FROM content_plans WHERE id = $1",
      { bind: [restoPlanId], type: QueryTypes.SELECT },
    );
    expect(restoPlan.topic_id).toBe(restoPtId);
    expect(restoPlan.post_type_id).toBe(restoPtId);

    const [restoChunk] = await sequelize.query<{ bindings: unknown }>(
      "SELECT bindings FROM chunks WHERE id = $1",
      { bind: [restoChunkId], type: QueryTypes.SELECT },
    );
    expect(parseJson(restoChunk.bindings)).toMatchObject({ topicIds: [restoPtId], postTypeIds: [] });

    // Mix collision: existing rubric kept its ID and merged fields.
    const [merged] = await sequelize.query<Record<string, unknown>>(
      "SELECT id, prompt, account_ids, variant_formats, is_default FROM rubrics WHERE id = $1",
      { bind: [mixRubricId], type: QueryTypes.SELECT },
    );
    expect(merged.prompt).toBe("Промпт темы\n\nОписание типа");
    expect(parseJson(merged.account_ids)).toEqual([acc1, acc2]);
    expect(parseJson(merged.variant_formats)).toEqual({ [acc1]: ["post"] });
    expect(Boolean(merged.is_default)).toBe(true);

    const [mixChunk] = await sequelize.query<{ bindings: unknown }>(
      "SELECT bindings FROM chunks WHERE id = $1",
      { bind: [mixChunkId], type: QueryTypes.SELECT },
    );
    expect(parseJson(mixChunk.bindings)).toMatchObject({ topicIds: [mixRubricId], postTypeIds: [] });

    // Dual-bound plan kept topic_id and copied non-excluded post_type accounts.
    const [dualPlan] = await sequelize.query<{ topic_id: string; account_ids: unknown }>(
      "SELECT topic_id, account_ids FROM content_plans WHERE id = $1",
      { bind: [mixDualPlanId], type: QueryTypes.SELECT },
    );
    expect(dualPlan.topic_id).toBe(mixOtherRubricId);
    expect(parseJson(dualPlan.account_ids)).toEqual([acc3]);

    // Demo rubric untouched.
    const [demo] = await sequelize.query<Record<string, unknown>>(
      "SELECT color, prompt, account_ids FROM rubrics WHERE id = $1",
      { bind: [demoRubricId], type: QueryTypes.SELECT },
    );
    expect(demo.color).toBe("#22C55E");
    expect(demo.prompt).toBe("Демо");
    expect(parseJson(demo.account_ids)).toEqual([]);
  });
});

describe("unified topics compatibility layer", () => {
  it("supports topicId and legacy postTypeId across CRUD, live plans, formatPlan and chunks", async () => {
    const db = await createTestDb();
    try {
      const ownerId = await db.fixtures.user();
      const { id: projectId } = await db.fixtures.project(ownerId);
      const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
      const tg = await AccountModel.create({ projectId, name: "TG", socialNetwork: "telegram", category: "social", credentials: {} });
      const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} });
      const yt = await AccountModel.create({ projectId, name: "YT", socialNetwork: "youtube", category: "social", credentials: {} });

      // Created via legacy postTypes alias -> lives in rubrics.
      const created = await createPostType(projectId, {
        name: "Анонс",
        description: "Короткий анонс",
        accountIds: [tg.id, vk.id],
        variantFormats: { [vk.id]: ["post", "short"] },
      });
      expect(await RubricModel.findByPk(created.id)).not.toBeNull();
      expect(topicDTO(created)).toMatchObject({ prompt: "Короткий анонс", description: "Короткий анонс", isDefault: true });
      expect(postTypeDTO(created)).toMatchObject({ description: "Короткий анонс", accountIds: [tg.id, vk.id], isDefault: true });

      // Live plan linked via topicId inherits rubric account changes.
      const plan = await ContentPlanModel.create({
        projectId, name: "Live plan", brief: "b", cron: "0 10 * * 1",
        topicId: created.id, excludedAccountIds: [tg.id],
      });
      expect(await planAccountIds(plan)).toEqual([vk.id]);
      await updateTopic(created, { accountIds: [tg.id, vk.id, yt.id] });
      expect(await planAccountIds(plan)).toEqual([vk.id, yt.id]);

      // Legacy prompt-only rubric keeps plan's own accountIds.
      const legacyRubric = await createTopic(projectId, { name: "Только промпт", prompt: "Инструкция" });
      const ownPlan = await ContentPlanModel.create({
        projectId, name: "Own accounts", brief: "b", cron: "0 10 * * 2",
        topicId: legacyRubric.id, accountIds: [tg.id],
      });
      expect(await planAccountIds(ownPlan)).toEqual([tg.id]);

      // Chunks merge legacy bindings.postTypeIds into topicIds.
      const normalized = await bindingsInput(projectId, { postTypeIds: [created.id] });
      expect(normalized.topicIds).toEqual([created.id]);
      expect(normalized.postTypeIds).toEqual([]);
      const chunk = await createChunk(projectId, {
        name: "Подпись", kind: "text", text: "CTA", auto: true, required: true,
        bindings: { postTypeIds: [created.id] },
      }, user);
      const pins = await pickChunks(projectId, { topicId: created.id, postTypeId: null, accountIds: [vk.id] });
      expect(pins.map((p) => p.chunkId)).toContain(chunk.id);

      // createPublication with topicId builds formatPlan and saves rubricId.
      const wf = createWorkflowService();
      const createdPub = await wf.createPublication(user, {
        projectId, name: "Новый пост", topicId: created.id,
        variants: [{ accountId: vk.id, revision: { content: "Текст" } }],
      });
      const pub = await wf.getPublication(user, createdPub.id);
      expect(pub.topicId).toBe(created.id);
      expect(pub.formatPlan?.name).toBe("Анонс");
      expect(pub.formatPlan?.targets).toEqual([
        { accountId: vk.id, format: "post" },
        { accountId: vk.id, format: "short" },
      ]);

      // Legacy postType lookup and update work identically.
      const found = await findPostType(projectId, created.id);
      await updatePostType(found, { description: "Обновлено" });
      expect((await RubricModel.findByPk(created.id))?.prompt).toBe("Обновлено");

      // Deleting rubric detaches plan while preserving its resolved accounts.
      await deleteTopic(found);
      await plan.reload();
      expect(plan.topicId).toBeNull();
      expect(plan.accountIds).toEqual([vk.id, yt.id]);
    } finally {
      await db.close();
    }
  });
});
