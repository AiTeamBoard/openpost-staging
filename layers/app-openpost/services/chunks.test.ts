import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { AudienceModel } from "../models/Audience.js";
import { MediaFileModel } from "../models/MediaFile.js";
import { RubricModel } from "../models/Rubric.js";
import { addChunkVersion, createChunk, matchBindings, saveChunk, setCurrentChunkVersion, updateChunk } from "./chunks.js";
import type { AgentActor, UserActor } from "./workflow/contracts.js";
import { createWorkflowService } from "./workflow/WorkflowServiceImpl.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

async function world() {
  const svc = createWorkflowService({ leaseSeconds: 60 });
  const ownerId = await db.fixtures.user();
  const projectId = String((await db.fixtures.project(ownerId)).id);
  const ru = String((await AudienceModel.create({ projectId, name: "Рестораторы", language: "ru" })).id);
  const account = async (name: string, socialNetwork: string, audienceId: string | null = null) =>
    String((await AccountModel.create({ projectId, name, socialNetwork, category: "social", credentials: {}, audienceId })).id);
  const vk = await account("VK", "vk", ru);
  const tg = await account("Telegram", "telegram", ru);
  const x = await account("X", "twitter");
  const announce = String((await RubricModel.create({ projectId, name: "Анонс", formats: [] })).id);
  const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: String(w.id), ownerId, allowedProjectIds: [] };
  const logo = String(
    (
      await MediaFileModel.create({
        projectId,
        name: "logo.png",
        fileUrl: "/media/x",
        mimeType: "image/png",
        size: 10,
        kind: "image",
        source: "user",
        status: "ready",
      } as never)
    ).id,
  );
  return { svc, projectId, ru, vk, tg, x, announce, user, agent, logo };
}

describe("chunks: bindings", () => {
  const target = {
    topicId: "1",
    postTypeId: null,
    accounts: [
      { id: "10", socialNetwork: "vk", audienceId: "5" },
      { id: "11", socialNetwork: "telegram", audienceId: null },
    ],
  };
  const empty = { topicIds: [], postTypeIds: [], audienceIds: [], accountIds: [], networks: [], formats: [] };

  it("all empty = everywhere; task-level lists filter the task; account-level lists pick platforms", () => {
    expect(matchBindings(empty, target)).toEqual({ forAccountIds: null, forFormats: null });
    expect(matchBindings({ ...empty, topicIds: ["2"] }, target)).toBeNull();
    expect(matchBindings({ ...empty, topicIds: ["1"] }, target)).toEqual({ forAccountIds: null, forFormats: null });
    expect(matchBindings({ ...empty, networks: ["vk"] }, target)).toEqual({ forAccountIds: ["10"], forFormats: null });
    expect(matchBindings({ ...empty, audienceIds: ["5"], networks: ["telegram"] }, target)).toBeNull();
    expect(matchBindings({ ...empty, postTypeIds: ["3"] }, target)).toBeNull();
  });

  it("formats: several at once; a platform with another chosen format is out, one not chosen yet gets it with forFormats", () => {
    const withFormats = {
      ...target,
      accounts: [
        { id: "10", socialNetwork: "vk", audienceId: "5", format: "post" as const },
        { id: "11", socialNetwork: "telegram", audienceId: null, format: "video_note" as const },
        { id: "12", socialNetwork: "instagram", audienceId: null, format: null },
      ],
    };
    expect(matchBindings({ ...empty, formats: ["video_note", "short"] }, withFormats)).toEqual({ forAccountIds: ["11", "12"], forFormats: ["video_note", "short"] });
    expect(matchBindings({ ...empty, formats: ["story"], networks: ["vk"] }, withFormats)).toBeNull();
    expect(matchBindings({ ...empty, formats: ["post", "story"] }, withFormats)).toEqual({ forAccountIds: ["10", "12"], forFormats: ["post", "story"] });
  });
});

describe("chunks: tasks", () => {
  it("a generate task pins the matching chunks' current versions; later versions don't change it", async () => {
    const { svc, projectId, vk, tg, announce, user, agent, logo } = await world();
    const always = await createChunk(projectId, { name: "Тон", kind: "prompt", text: "Без канцелярита" }, user);
    const vkLinks = await createChunk(
      projectId,
      { name: "Ссылки VK", kind: "link", text: "vk.com/club1", bindings: { networks: ["vk"] } },
      user,
    );
    await createChunk(projectId, { name: "Только анонсы", text: "…", bindings: { topicIds: [announce] } }, user);
    const manual = await createChunk(projectId, { name: "Логотип", kind: "logo", auto: false, mediaIds: [logo], usage: "в углу" }, user);
    const archived = await createChunk(projectId, { name: "Старое", text: "…" }, user);
    await updateChunk(archived, { isActive: false });

    const task = await svc.createTask(user, {
      projectId,
      type: "generate",
      title: "Пост",
      accountIds: [vk, tg],
      prototypeAccountId: tg,
      chunkIds: [String(manual.id)],
    });
    expect(task.accountIds).toEqual([tg]);

    await addChunkVersion(always, { text: "Коротко", note: "v2" }, user);
    const ctx = (await svc.claimTask(agent, { projectId }))!;
    expect(ctx.chunks.map((c) => [c.name, c.version, c.latestVersion, c.forAccountIds, c.source])).toEqual([
      ["Тон", 1, 2, null, "auto"],
      ["Логотип", 1, 1, null, "explicit"],
    ]);
    expect(ctx.chunks[0].text).toBe("Без канцелярита");
    expect(ctx.chunks[1].media.map((m) => m.id)).toEqual([logo]);
    expect(ctx.chunkRules).toMatch(/required/);

    // The prototype's next platforms keep its versions and get their own platform chunks.
    const pub = await svc.createPublication(agent, {
      projectId,
      name: "Пост",
      taskId: task.id,
      variants: [{ accountId: tg, revision: { content: "x" } }],
    });
    await svc.completeTask(agent, task.id);
    await svc.approve(user, pub.variants[0].id, pub.variants[0].currentRevisionId!);
    const next = await svc.continuePrototype(user, pub.id, [vk]);
    const nextCtx = await svc.getTask(user, next.id);
    expect(nextCtx.chunks.map((c) => [c.name, c.version, c.forAccountIds])).toEqual([
      ["Тон", 1, null],
      ["Ссылки VK", 1, [vk]],
      ["Логотип", 1, null],
    ]);
    expect(nextCtx.chunks.find((c) => c.chunkId === String(vkLinks.id))?.text).toBe("vk.com/club1");
  });

  it("a format-bound chunk follows the formats the human chose for the task's platforms", async () => {
    const { svc, projectId, vk, tg, user, agent } = await world();
    await expect(createChunk(projectId, { name: "x", text: "…", bindings: { formats: ["reels"] } }, user)).rejects.toThrow(/bindings.formats/);
    const circle = await createChunk(projectId, { name: "Кружок-концовка", kind: "prompt", text: "В конце — «подписывайтесь»", bindings: { formats: ["video_note", "short"] } }, user);
    await svc.createTask(user, { projectId, type: "generate", title: "Пост", accountIds: [vk, tg], prototypeAccountId: tg, variantFormats: { [tg]: "video_note" } });
    const ctx = (await svc.claimTask(agent, { projectId }))!;
    expect(ctx.chunks).toMatchObject([{ chunkId: String(circle.id), forAccountIds: [tg], forFormats: ["video_note", "short"] }]);
    expect(ctx.chunkRules).toMatch(/forFormats/);
  });

  it("revise tasks get no chunks; a deleted chunk stays as a name; chunkIds must be of the project", async () => {
    const { svc, projectId, tg, user } = await world();
    const other = await world();
    const foreign = await createChunk(other.projectId, { name: "Чужой", text: "…" }, other.user);
    await expect(
      svc.createTask(user, { projectId, type: "generate", title: "x", accountIds: [tg], chunkIds: [String(foreign.id)] }),
    ).rejects.toThrow(/not in this project/);

    const chunk = await createChunk(projectId, { name: "Подпись", kind: "text", text: "— Команда" }, user);
    const task = await svc.createTask(user, {
      projectId,
      type: "generate",
      title: "x",
      accountIds: [tg],
      payload: { chunks: [{ chunkId: String(foreign.id), versionId: 1 }] },
    });
    expect((await svc.getTask(user, task.id)).chunks.map((c) => c.name)).toEqual(["Подпись"]);
    await chunk.destroy();
    expect((await svc.getTask(user, task.id)).chunks).toMatchObject([{ deleted: true, name: `#${chunk.id}` }]);
  });

  it("«На доработку» with a chunk: the revise task gets only it, with what to do", async () => {
    const { svc, projectId, tg, user, agent, logo } = await world();
    await createChunk(projectId, { name: "Тон", text: "Без канцелярита" }, user); // auto: not for revise
    const outro = await createChunk(projectId, { name: "Перебивка", kind: "video", auto: false, mediaIds: [logo], usage: "в конце" }, user);
    const task = await svc.createTask(user, { projectId, type: "generate", title: "Ролик", accountIds: [tg] });
    await svc.claimTask(agent, { projectId });
    const pub = await svc.createPublication(agent, { projectId, name: "Ролик", taskId: task.id, variants: [{ accountId: tg, revision: { content: "x" } }] });
    await svc.completeTask(agent, task.id);

    await expect(svc.requestChanges(user, pub.variants[0].id, "", { chunks: [{ chunkId: "00000000-0000-0000-0000-000000000000" }] })).rejects.toThrow(/not in this project/);
    // No comment needed: the chunk and its note are the edit.
    await svc.requestChanges(user, pub.variants[0].id, "", { chunks: [{ chunkId: String(outro.id), note: "Вставь перебивку после 0:15" }] });
    const revise = (await svc.claimTask(agent, { projectId }))!;
    expect(revise.task.type).toBe("revise");
    expect(revise.chunks).toMatchObject([{ name: "Перебивка", note: "Вставь перебивку после 0:15", source: "explicit", media: [{ id: logo }] }]);
    expect(revise.task.instructions).toContain("«Перебивка»: Вставь перебивку после 0:15");
    expect(revise.lastFeedback).toContain("Перебивка");
  });

  it("versions: save makes a version only on a content change; any version can be made current", async () => {
    const { projectId, user, logo } = await world();
    const chunk = await createChunk(projectId, { name: "Шаблон", kind: "template", text: "a" }, user);
    await saveChunk(chunk, { name: "Шаблон анонса", text: "a" }, user);
    expect(chunk.name).toBe("Шаблон анонса");
    const v1 = chunk.currentVersionId;
    await saveChunk(chunk, { text: "a", mediaIds: [logo], note: "файл" }, user);
    expect(chunk.currentVersionId).not.toBe(v1);
    await setCurrentChunkVersion(chunk, 1);
    expect(chunk.currentVersionId).toBe(v1);
    await expect(createChunk(projectId, { name: "Пусто" }, user)).rejects.toThrow(/text or at least one file/);
  });
});
