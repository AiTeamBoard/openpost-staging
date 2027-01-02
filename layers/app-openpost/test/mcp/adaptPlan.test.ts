import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { AudienceModel } from "../../models/Audience.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { VideoNoteModel } from "../../models/VideoNote.js";
import { adaptPublication, buildAdaptPlan, pickSourceVariant, selectedItems } from "../../services/adaptPlan.js";
import { addChunkVersion, createChunk } from "../../services/chunks.js";
import { createLocalDiskStorage } from "../../services/media/LocalDiskStorage.js";
import { createMediaService } from "../../services/media/MediaServiceImpl.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createVideoNotesService } from "../../services/video/notes.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { UserActor } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { fakeScheduler } from "./helpers.js";

describe("adding a platform: what is carried over", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let user: UserActor;
  let projectId: string;
  const ids: Record<string, string> = {};
  const workflow = () => createWorkflowService({ access: createProjectAccess() });

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    const access = createProjectAccess();
    const storage = createLocalDiskStorage("/tmp/op-adapt-plan-unused");
    setServices({ access, workflow: createWorkflowService({ access }), storage, media: createMediaService({ storage, access }), videoNotes: createVideoNotesService({ access }), scheduler: fakeScheduler() });
    const ownerId = await db.fixtures.user();
    user = { type: "user", userId: ownerId, isAdmin: false };
    projectId = String((await db.fixtures.project(ownerId)).id);
    const ru = String((await AudienceModel.create({ projectId, name: "Рестораторы", language: "ru" })).id);
    const en = String((await AudienceModel.create({ projectId, name: "Restaurateurs", language: "en" })).id);
    const acc = async (name: string, net: string, audienceId: string, language: string) =>
      String((await AccountModel.create({ projectId, name, socialNetwork: net, category: "social", credentials: {}, audienceId, language })).id);
    ids.tgRu = await acc("Telegram ru", "telegram", ru, "ru");
    ids.vkRu = await acc("VK ru", "vk", ru, "ru");
    ids.fbEn = await acc("Facebook en", "facebook", en, "en");
    ids.ru = ru;
    ids.video = String((await MediaFileModel.create({ projectId, name: "ru.mp4", fileUrl: "/media/x", mimeType: "video/mp4", size: 10, kind: "video", source: "agent", status: "ready", storagePath: `${projectId}/ru.mp4`, metadata: {} } as never)).id);
  });
  afterAll(async () => {
    resetServices();
    await db.close();
  });

  it("the greeting chunk of the ru video does not reach en when it is bound to ru; edits are translated", async () => {
    const pub = await workflow().createPublication(user, { projectId, name: "Шортс", variants: [
      { accountId: ids.tgRu, format: "short", revision: { content: "Привет", mediaIds: [ids.video] } },
      { accountId: ids.vkRu, format: "short", revision: { content: "Привет", mediaIds: [ids.video] } },
    ] } as never);
    const tg = pub.variants.find((v) => v.accountId === ids.tgRu)!;
    for (const variant of pub.variants) await workflow().approve(user, variant.id, variant.currentRevisionId!);

    const greeting = await createChunk(projectId, { name: "Знакомство", kind: "prompt", text: "Приветствие", bindings: { audienceIds: [ids.ru] } }, user);
    const logo = await createChunk(projectId, { name: "Логотип", kind: "prompt", text: "Логотип в конце", auto: true }, user);
    const { videoNotes } = (await import("../../services/registry.js")).getServices();
    const chunkEdit = await videoNotes.add(user, tg.id, { kind: "chunk", startSec: 0, props: { chunkId: String(greeting.id) } });
    const comment = await videoNotes.add(user, tg.id, { kind: "comment", startSec: 12, endSec: 17, text: "Больше галочек" });
    const own = await videoNotes.add(user, tg.id, { kind: "comment", startSec: 3, text: "Только для телеграма", shared: false });
    await VideoNoteModel.update({ status: "done" }, { where: { id: [chunkEdit.id, comment.id, own.id] } });

    const plan = await buildAdaptPlan({ publicationId: pub.id, accountId: ids.fbEn, format: "short" });
    expect(plan.language).toBe("en");
    expect(plan.source).toMatchObject({ approved: true, language: "ru" });
    const by = Object.fromEntries(plan.items.map((i) => [i.key, i]));
    // chunk bound to the ru audience: skipped, grey, with a reason
    expect(by[`chunk:${greeting.id}`]).toMatchObject({ include: false });
    expect(by[`chunk:${greeting.id}`].reason).toContain("Рестораторы");
    // an unbound auto chunk: on
    expect(by[`chunk:${logo.id}`]).toMatchObject({ include: true });
    // an edit made for ru: on, translated
    expect(by[`edit:${comment.id}`]).toMatchObject({ include: true, translate: true, fromLanguage: "ru" });
    // an edit only for one platform: off
    expect(by[`edit:${own.id}`]).toMatchObject({ include: false });

    // the person turns the greeting on and the comment off
    const picked = selectedItems(plan, [`chunk:${greeting.id}`], [`edit:${comment.id}`]).map((i) => i.key);
    expect(picked).toContain(`chunk:${greeting.id}`);
    expect(picked).not.toContain(`edit:${comment.id}`);

    const request = { publicationId: pub.id, accountId: ids.fbEn, format: "short", sourceVariantId: plan.source!.variantId };
    await addChunkVersion(logo, { text: "Обновлённый логотип" }, user);
    await expect(adaptPublication(workflow(), user, { ...request, expectedPlanVersion: plan.version })).rejects.toMatchObject({ code: "CONFLICT" });
    const current = await buildAdaptPlan(request);
    expect(current.version).not.toBe(plan.version);
    const done = await adaptPublication(workflow(), user, { ...request, expectedPlanVersion: current.version, include: [`chunk:${greeting.id}`], exclude: [`edit:${comment.id}`] });
    expect(done.task.instructions).toContain("Знакомство");
    expect(done.task.instructions).toContain("Адаптируй под аудиторию");
    expect(done.task.instructions).not.toContain("Больше галочек\" [перевести]");
    expect(done.task.instructions).toContain("Не применяй");
    expect(JSON.stringify(done.task)).toContain(String(greeting.id));
  });

  it("flags a chunk whose version changed since the source variant was generated", async () => {
    const chunk = await createChunk(projectId, { name: "Реклама сайта", kind: "prompt", text: "restoapp.org", auto: true }, user);
    const pub = await workflow().createPublication(user, { projectId, name: "Видео", variants: [
      { accountId: ids.tgRu, format: "short", revision: { content: "Текст", mediaIds: [ids.video] } },
    ] } as never);
    const tg = pub.variants[0];
    const { AgentTaskModel } = await import("../../models/AgentTask.js");
    await AgentTaskModel.create({
      projectId, type: "revise", status: "done", title: "Сборка", publicationId: pub.id, variantId: tg.id, runAt: new Date(),
      accountIds: [ids.tgRu], payload: { chunks: [{ chunkId: String(chunk.id), versionId: String(chunk.currentVersionId), source: "auto" }] },
    } as never);

    const before = await buildAdaptPlan({ publicationId: pub.id, accountId: ids.fbEn, format: "short" });
    const itemBefore = before.items.find((i) => i.key === `chunk:${chunk.id}`)!;
    expect(itemBefore.include).toBe(true);
    expect(itemBefore.reason ?? "").not.toContain("обновилась версия");

    await addChunkVersion(chunk, { text: "restoapp.org (маленький блок)" }, user);

    const after = await buildAdaptPlan({ publicationId: pub.id, accountId: ids.fbEn, format: "short" });
    const itemAfter = after.items.find((i) => i.key === `chunk:${chunk.id}`)!;
    expect(itemAfter.include).toBe(true);
    expect(itemAfter.reason).toContain("обновилась версия чанка");
    expect(itemAfter.note).toContain("обновилась версия чанка");
    expect(after.version).not.toBe(before.version);
  });

  it("the base is the closest approved variant", () => {
    const v = (id: string, status: string, language: string, format: string) => ({ id, accountId: id, status, format, name: id, language });
    const all = [v("a", "draft", "ru", "short"), v("b", "approved", "ru", "post"), v("c", "published", "en", "short"), v("d", "scheduled", "ru", "short")];
    expect(pickSourceVariant(all, "ru", "short", "a")!.id).toBe("d");
    expect(pickSourceVariant(all, "en", "short", "a")!.id).toBe("c");
    expect(pickSourceVariant([v("a", "draft", "ru", "short")], "ru", "short", "a")!.id).toBe("a");
  });
});
