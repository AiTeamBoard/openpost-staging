import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { MediaFileModel } from "../models/MediaFile.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { AgentWorkerModel } from "../models/AgentWorker.js";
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
  const account = async (name: string, socialNetwork: string) =>
    String((await AccountModel.create({ projectId, name, socialNetwork, category: "social", credentials: {} })).id);
  const vk = await account("VK", "vk");
  const tg = await account("Telegram", "telegram");
  const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: String(w.id), ownerId, allowedProjectIds: [] };
  const task = await svc.createTask(user, {
    projectId,
    type: "generate",
    title: "Анонс",
    instructions: "Расскажи о версии",
    accountIds: [vk, tg],
    prototypeAccountId: vk,
  });
  return { svc, projectId, vk, tg, user, agent, task };
}

const generated = (projectId: string) =>
  AgentTaskModel.findAll({ where: { projectId, type: "generate" }, order: [["id", "ASC"]] });

describe("prototype", () => {
  it("starts with one platform; a human picks the next ones after approving it", async () => {
    const { svc, projectId, vk, tg, user, agent, task } = await world();
    expect(task.accountIds).toEqual([vk]);
    await svc.claimTask(agent, { projectId });

    await expect(svc.completeTask(agent, task.id)).rejects.toThrow(/taskId/);
    const both = [vk, tg].map((accountId) => ({ accountId, revision: { content: "x" } }));
    await expect(svc.createPublication(agent, { projectId, name: "Анонс", taskId: task.id, variants: both })).rejects.toThrow(/one platform/);
    await expect(svc.createPublication(agent, { projectId, name: "Анонс", variants: both })).rejects.toThrow(/one platform/);

    const pub = await svc.createPublication(agent, { projectId, name: "Анонс", taskId: task.id, variants: [both[0]] });
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).rejects.toThrow(/approved/);
    await svc.completeTask(agent, task.id);
    await expect(svc.continuePrototype(user, pub.id, [tg])).rejects.toThrow(/not approved/);

    const proto = pub.variants[0];
    await svc.approve(user, proto.id, proto.currentRevisionId!);
    // Approval alone starts nothing.
    expect(await generated(projectId)).toHaveLength(1);
    expect((await svc.getPublication(user, pub.id)).prototype).toMatchObject({ approved: true, waitingAccountIds: [tg] });
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).rejects.toThrow(/not chosen/);

    const next = await svc.continuePrototype(user, pub.id, [tg]);
    expect(next.accountIds).toEqual([tg]);
    expect(next.publicationId).toBe(pub.id);
    expect(next.instructions).toContain("Расскажи о версии");
    expect((await svc.getPublication(user, pub.id)).prototype).toMatchObject({ waitingAccountIds: [], queuedAccountIds: [tg] });
    await expect(svc.continuePrototype(user, pub.id, [tg])).rejects.toThrow(/Not waiting/);

    // Revoked before anyone took it: the task is taken back and the platform waits again.
    await svc.revokeApproval(user, proto.id);
    expect((await generated(projectId)).map((r) => r.status)).toEqual(["done", "cancelled"]);
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).rejects.toThrow(/approved/);
    await svc.approve(user, proto.id, proto.currentRevisionId!);
    const retry = await svc.continuePrototype(user, pub.id, [tg]);
    expect((await svc.claimTask(agent, { projectId, types: ["generate"] }))?.task.id).toBe(retry.id);
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).resolves.toMatchObject({ accountId: tg });
  });

  it("is the first account unless named, and must be one of them", async () => {
    const { svc, projectId, vk, tg, user } = await world();
    const task = await svc.createTask(user, { projectId, type: "generate", title: "t", accountIds: [tg, vk] });
    expect(task.accountIds).toEqual([tg]);
    await expect(
      svc.createTask(user, { projectId, type: "generate", title: "t", accountIds: [vk], prototypeAccountId: tg }),
    ).rejects.toThrow(/one of/);
  });

  it("keeps the human's format per platform", async () => {
    const { svc, projectId, vk, tg, user, agent, task: initial } = await world();
    await svc.cancelTask(user, initial.id);
    const create = (variantFormats: unknown) =>
      svc.createTask(user, { projectId, type: "generate", title: "t", accountIds: [vk, tg], variantFormats });
    await expect(create({ [vk]: "video_note" })).rejects.toThrow(/no video_note/);
    const task = await create({ [vk]: "story", [tg]: "short" });
    expect((await svc.claimTask(agent, { projectId }))?.task.id).toBe(task.id);
    const image = await MediaFileModel.create({
      projectId, kind: "image", name: "story.png", mimeType: "image/png", fileUrl: "/story.png", storagePath: "story.png",
    });
    const publish = (format?: "post") =>
      svc.createPublication(agent, { projectId, name: "p", taskId: task.id, variants: [{ accountId: vk, revision: { content: "x", mediaIds: [image.id] }, format }] });
    await expect(publish("post")).rejects.toThrow(/chose the story/);
    const pub = await publish();
    expect(pub.variants[0].format).toBe("story");
    await svc.approve(user, pub.variants[0].id, pub.variants[0].currentRevisionId!);
    await svc.completeTask(agent, task.id);
    const next = await svc.continuePrototype(user, pub.id, [tg]);
    expect((await svc.claimTask(agent, { projectId, types: ["generate"] }))?.task.id).toBe(next.id);
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).resolves.toMatchObject({ format: "short" });
  });
});
