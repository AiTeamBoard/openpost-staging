import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { accountAudienceInput, createAudience } from "./audiences.js";
import { resolveAudienceSelection, selectionDiff } from "./audienceRouting.js";
import { buildPublicationSnapshot, computePostProgress, excludePostOutput, restorePostOutput, saveEditorialBase } from "./postRules.js";
import { createPostType, planAccountIds, resolvePlanSelection } from "./postTypes.js";
import { createPlanScheduler } from "./scheduler/PlanSchedulerImpl.js";
import { createProjectAccess } from "./workflow/access.js";
import type { UserActor } from "./workflow/contracts.js";
import { createWorkflowService } from "./workflow/WorkflowServiceImpl.js";
import { migrations } from "../migrations/index.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.close(); });

describe("A2 audience routing, Stage 3 snapshot, Stage 4 editorial base, Stage 5 exclusions", () => {
  it("evaluates multi-row rules, never expands empty rules, flags ambiguous YouTube and picks up new accounts automatically", async () => {
    const ownerId = await db.fixtures.user();
    const { id: projectId } = await db.fixtures.project(ownerId);
    const restoRu = await createAudience(projectId, { name: "Resto RU", language: "ru" });
    const restoEn = await createAudience(projectId, { name: "Resto EN", language: "en" });
    const devEn = await createAudience(projectId, { name: "Dev EN", language: "en" });

    const mk = async (name: string, socialNetwork: string, audienceId: string, extra: Partial<AccountModel> = {}) =>
      AccountModel.create({
        projectId, name, socialNetwork, category: "social", credentials: {},
        ...(await accountAudienceInput(projectId, audienceId)), ...extra,
      });

    const tgRu = await mk("TG RU", "telegram", restoRu.id);
    await mk("TG Community", "telegram", restoRu.id, { category: "community" });
    const vkRu = await mk("VK RU", "vk", restoRu.id);
    await mk("RuTube Off", "rutube", restoRu.id, { isActive: false });
    const ytEn = await mk("YT Resto", "youtube", restoEn.id);
    const devBluesky = await mk("Bluesky Dev", "bluesky", devEn.id);
    await mk("YT Dev", "youtube", devEn.id);

    const routing = (rules: Array<{ audienceIds?: string[]; categories?: Array<"social" | "community">; networks?: string[] }>, extra = {}) =>
      resolveAudienceSelection({
        accounts: [],
        ...extra,
      });
    void routing;

    // Empty rules never expand to the whole project.
    const typeEmpty = await createPostType(projectId, { name: "Empty", selectionMode: "rules", audienceRules: [] });
    const planEmpty = await ContentPlanModel.create({
      projectId, name: "Empty Plan", brief: "b", cron: "0 10 * * 1", postTypeId: typeEmpty.id,
    });
    expect(await planAccountIds(planEmpty)).toEqual([]);

    // Multi-row rule: Resto RU social OR (Dev EN AND bluesky).
    const type = await createPostType(projectId, {
      name: "Как это работает внутри",
      selectionMode: "rules",
      audienceRules: [
        { audienceIds: [restoRu.id], categories: ["social"] },
        { audienceIds: [devEn.id], networks: ["bluesky"] },
      ],
      networkFormats: { vk: ["post", "short"], telegram: ["post"] },
      excludedAccountIds: [],
    });
    const plan = await ContentPlanModel.create({
      projectId, name: "RU + Dev Bluesky", brief: "b", cron: "0 10 * * 1", postTypeId: type.id,
    });
    const first = await resolvePlanSelection(plan);
    expect(first.included.map((a) => a.accountId).sort()).toEqual([tgRu.id, vkRu.id, devBluesky.id].sort());
    expect(first.outputCount).toBe(4); // TG post + VK post + VK short + Bluesky post

    // Adding a new active account in Resto RU / social enters automatically without editing type or plan.
    const newFb = await mk("FB RU", "facebook", restoRu.id);
    const second = await resolvePlanSelection(plan);
    expect(second.included.map((a) => a.accountId)).toContain(newFb.id);
    const diff = selectionDiff(first.included.map((a) => a.accountId), second.included);
    expect(diff.added.map((a) => a.accountId)).toEqual([newFb.id]);

    // YouTube without explicit format requires decision ("Нужен формат").
    const planEn = await ContentPlanModel.create({
      projectId, name: "EN", brief: "b", cron: "0 10 * * 2", selectionMode: "rules",
      audienceRules: [{ audienceIds: [restoEn.id], categories: ["social"] }],
    });
    const enResolved = await resolvePlanSelection(planEn);
    expect(enResolved.included).toEqual([]);
    expect(enResolved.needsDecision.map((x) => x.accountId)).toEqual([ytEn.id]);
    expect(enResolved.needsDecision[0]?.issue).toContain("Нужен формат");

    // Manual-only selection produces only a reminder task via scheduler.
    const manualFb = await mk("Manual FB", "facebook", restoEn.id, { publishMode: "human", category: "listing" });
    const planManual = await ContentPlanModel.create({
      projectId, name: "Manual Only", brief: "b", cron: "0 10 * * 3", selectionMode: "rules",
      audienceRules: [{ audienceIds: [restoEn.id], categories: ["listing"] }],
    });
    const scheduler = createPlanScheduler({ workflow: () => createWorkflowService(), access: () => createProjectAccess() });
    const run = await scheduler.runNow({ type: "user", userId: ownerId, isAdmin: false }, planManual.id);
    const createdTask = await AgentTaskModel.findByPk(run.taskId);
    expect(createdTask?.type).toBe("manual");
    expect(createdTask?.accountIds).toEqual([manualFb.id]);
  });

  it("handles Stage 3 snapshot, Stage 4 editorial base and Stage 5 exact exclusion counters", async () => {
    const ownerId = await db.fixtures.user();
    const { id: projectId } = await db.fixtures.project(ownerId);
    const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
    const aud = await createAudience(projectId, { name: "ES", language: "es" });
    const audFields = await accountAudienceInput(projectId, aud.id);
    const tg = await AccountModel.create({ projectId, name: "TG", socialNetwork: "telegram", category: "social", credentials: {}, ...audFields });
    const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {}, ...audFields });

    const snap = buildPublicationSnapshot({
      planId: null,
      postTypeId: null,
      postTypeName: "Обзор",
      included: [
        { accountId: tg.id, name: "TG", socialNetwork: "telegram", category: "social", audienceId: aud.id, audienceName: "ES", language: "es", publishMode: "agent", formats: ["post"], reason: "r" },
        { accountId: vk.id, name: "VK", socialNetwork: "vk", category: "social", audienceId: aud.id, audienceName: "ES", language: "es", publishMode: "agent", formats: ["post", "short"], reason: "r" },
      ],
      mediaPresets: ["text", "image"],
      chunkVersions: [{ chunkId: "c1", versionId: "v1", required: true }],
    });
    const pub = await PublicationModel.create({
      projectId, name: "Испанский выпуск", planSnapshot: snap as unknown as Record<string, unknown>, postExclusions: [],
    });
    await PostVariantModel.bulkCreate([
      { publicationId: pub.id, accountId: tg.id, format: "post", content: "tg", status: "published", mediaIds: [], automationFlags: {} },
      { publicationId: pub.id, accountId: vk.id, format: "post", content: "vk", status: "published", mediaIds: [], automationFlags: {} },
    ]);

    // Stage 4: editorial base without Telegram does not alter required output count.
    const base = await saveEditorialBase(pub, { language: "es", content: "Base editorial sin Telegram", mediaIds: [] }, user);
    expect(base.language).toBe("es");

    let variants = await PostVariantModel.findAll({ where: { publicationId: pub.id } });
    expect(computePostProgress(pub, variants)).toMatchObject({ totalRequired: 3, doneCount: 2, excludedCount: 0, complete: false, label: "Вышло 2 из 3" });

    // Exclusion without reason fails.
    await expect(excludePostOutput(pub, { accountId: vk.id, format: "short", reason: "   " }, user)).rejects.toMatchObject({ code: "VALIDATION" });

    // Exclude VK short -> 2/2 complete + 1 excluded; duplicate is idempotent.
    await excludePostOutput(pub, { accountId: vk.id, format: "short", reason: "Без клипа в этом выпуске" }, user);
    await excludePostOutput(pub, { accountId: vk.id, format: "short", reason: "Повтор" }, user);
    expect(computePostProgress(pub, variants)).toMatchObject({
      totalRequired: 2, doneCount: 2, excludedCount: 1, complete: true,
      label: "План выполнен · Вышло 2 из 2 · Исключено 1",
    });

    // Restore VK short -> 2/3 again, history preserved.
    await restorePostOutput(pub, { accountId: vk.id, format: "short" }, user);
    const restored = computePostProgress(pub, variants);
    expect(restored).toMatchObject({ totalRequired: 3, doneCount: 2, excludedCount: 0, complete: false, label: "Вышло 2 из 3" });
    expect(restored.exclusionHistory).toHaveLength(1);
    expect(restored.exclusionHistory[0]?.active).toBe(false);

    // Excluding all outputs never marks success.
    await excludePostOutput(pub, { accountId: tg.id, format: "post", reason: "Отмена" }, user);
    await excludePostOutput(pub, { accountId: vk.id, format: "post", reason: "Отмена" }, user);
    await excludePostOutput(pub, { accountId: vk.id, format: "short", reason: "Отмена" }, user);
    expect(computePostProgress(pub, variants)).toMatchObject({ totalRequired: 0, allExcluded: true, complete: false, label: "Нет обязательных выходов" });

    // Confirm migration metadata exists cleanly.
    expect(migrations.some((m) => m.name === "audience_routing")).toBe(true);
    variants = await PostVariantModel.findAll({ where: { publicationId: pub.id } });
    expect(variants).toHaveLength(2);
  });
});
