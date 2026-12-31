import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { PostTypeModel } from "../models/PostType.js";
import { accountAudienceInput, createAudience } from "./audiences.js";
import { buildBindingsReport, compareBindingsChange, entityUsage } from "./bindings.js";
import { createChunk, updateChunk } from "./chunks.js";
import { createPostType } from "./postTypes.js";
import type { UserActor } from "./workflow/contracts.js";
import { createWorkflowService } from "./workflow/WorkflowServiceImpl.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.close(); });

describe("A1 bindings report and change simulator", () => {
  it("reports shared post types, distinguishes categories, detects 4->4 swaps, guards chunk bindings and never writes", async () => {
    const ownerId = await db.fixtures.user();
    const { id: projectId } = await db.fixtures.project(ownerId);
    const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
    const resto = await createAudience(projectId, { name: "Resto", language: "ru" });
    const dev = await createAudience(projectId, { name: "Dev", language: "ru" });
    const rAud = await accountAudienceInput(projectId, resto.id);
    const dAud = await accountAudienceInput(projectId, dev.id);

    const tgSocial = await AccountModel.create({ projectId, name: "TG Social", socialNetwork: "telegram", category: "social", credentials: {}, ...rAud });
    const tgCommunity = await AccountModel.create({ projectId, name: "TG Community", socialNetwork: "telegram", category: "community", credentials: {}, ...rAud });
    const vk = await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {}, ...rAud });
    const disabled = await AccountModel.create({ projectId, name: "RuTube", socialNetwork: "rutube", category: "social", isActive: false, credentials: {}, ...rAud });
    const bluesky = await AccountModel.create({ projectId, name: "Bluesky", socialNetwork: "bluesky", category: "social", credentials: {}, ...dAud });
    const ghost = await AccountModel.create({ projectId, name: "NoAud", socialNetwork: "threads", category: "social", credentials: {} });

    const type = await createPostType(projectId, {
      name: "Из индустрии",
      accountIds: [tgSocial.id, tgCommunity.id, vk.id, disabled.id, bluesky.id],
      variantFormats: { [vk.id]: ["post", "short"] },
    });

    const planRu = await ContentPlanModel.create({
      projectId, name: "Из индустрии — ru", brief: "Бриф RU", cron: "0 10 * * 1",
      postTypeId: type.id, excludedAccountIds: [bluesky.id, ghost.id], prototypeAccountId: disabled.id,
    });
    const planEn = await ContentPlanModel.create({
      projectId, name: "Из индустрии — en", brief: "Бриф EN", cron: "0 10 * * 2",
      postTypeId: type.id, excludedAccountIds: [tgCommunity.id],
    });

    const chunk = await createChunk(projectId, {
      name: "Подпись канала", kind: "text", text: "Читаем дальше", auto: true, required: true,
      bindings: { accountIds: [tgSocial.id] },
    }, user);

    // Last-binding guard prevents accidentally turning a restricted auto chunk global.
    await expect(updateChunk(chunk, { bindings: {} })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(updateChunk(chunk, { bindings: {}, allowGlobal: true })).resolves.toBeTruthy();
    await updateChunk(chunk, { bindings: { accountIds: [tgSocial.id] } });

    const svc = createWorkflowService();
    const pub = await svc.createPublication(user, {
      projectId, name: "Анонс", variants: [{ accountId: tgSocial.id, revision: { content: "Текст" } }],
    });
    const tasksBefore = await AgentTaskModel.count({ where: { projectId } });

    const report = await buildBindingsReport(projectId);
    expect(report.summary.accountsWithoutAudience).toBe(1);
    expect(report.issues.some((i) => i.kind === "unavailable_prototype" && i.entityId === planRu.id)).toBe(true);
    expect(report.issues.some((i) => i.kind === "stale_exclusion" && i.entityId === planRu.id)).toBe(true);
    expect(report.issues.some((i) => i.kind === "disabled_in_list" && i.entityId === type.id)).toBe(true);
    const pt = report.postTypes.find((x) => x.id === type.id)!;
    expect(pt.plans.map((p) => p.name).sort()).toEqual(["Из индустрии — en", "Из индустрии — ru"]);
    expect(report.plans.find((p) => p.id === planRu.id)?.accounts.find((a) => a.id === tgCommunity.id)?.category).toBe("community");
    expect(report.plans.find((p) => p.id === planRu.id)?.accounts.find((a) => a.id === tgSocial.id)?.category).toBe("social");
    expect(report.publications.find((p) => p.id === pub.id)?.variants[0]).toMatchObject({ scope: "current", category: "social", audienceName: "Resto" });

    // Replacing 1 of 4 accounts keeps count 4->4 but highlights exact added and removed rows.
    const swapDiff = await compareBindingsChange(projectId, {
      kind: "postType", id: type.id, patch: { accountIds: [tgSocial.id, vk.id, tgCommunity.id, ghost.id] },
    });
    const enSwap = swapDiff.plans.find((p) => p.id === planEn.id)!;
    expect(enSwap.beforeCount).toBe(3);
    expect(enSwap.afterCount).toBe(3);
    expect(enSwap.removed.map((a) => a.id)).toEqual([bluesky.id]);
    expect(enSwap.added.map((a) => a.id)).toEqual([ghost.id]);
    // planRu excludes ghost explicitly, so it does not enter planRu.
    const ruSwap = swapDiff.plans.find((p) => p.id === planRu.id)!;
    expect(ruSwap.added).toEqual([]);
    const planDiff = await compareBindingsChange(projectId, {
      kind: "plan", id: planEn.id, patch: { excludedAccountIds: [tgCommunity.id, bluesky.id] },
    });
    expect(planDiff.plans[0]?.removed.map((a) => a.id)).toEqual([bluesky.id]);

    // Check usage breakdown and confirm read-only behavior (zero tasks created).
    const usage = await entityUsage(projectId, "account", tgSocial.id);
    expect(usage.warnings.some((w) => w.includes("единственная привязка"))).toBe(true);
    expect(usage.currentWork.activeVariantCount).toBe(1);
    expect(await AgentTaskModel.count({ where: { projectId } })).toBe(tasksBefore);
    expect((await PostTypeModel.findByPk(type.id))?.accountIds).toContain(disabled.id);
  });
});
