import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import type { AgentActor, UserActor } from "./workflow/contracts.js";
import { createWorkflowService } from "./workflow/WorkflowServiceImpl.js";
import { prototypeOf } from "./prototype.js";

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
  const projectId = Number((await db.fixtures.project(ownerId)).id);
  const account = async (name: string, socialNetwork: string) =>
    Number((await AccountModel.create({ projectId, name, socialNetwork, category: "social", credentials: {} })).id);
  const vk = await account("VK", "vk");
  const tg = await account("Telegram", "telegram");
  const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: Number(w.id), ownerId, allowedProjectIds: [] };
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

const rest = (projectId: number) =>
  AgentTaskModel.findAll({ where: { projectId, type: "generate" }, order: [["id", "ASC"]] }).then((rows) => rows.slice(1));

describe("prototype", () => {
  it("holds the other platforms until a human approves it", async () => {
    const { svc, projectId, vk, tg, user, agent, task } = await world();
    expect(task.accountIds).toEqual([vk]);
    await svc.claimTask(agent, { projectId });

    await expect(svc.completeTask(agent, task.id)).rejects.toThrow(/taskId/);
    const both = [vk, tg].map((accountId) => ({ accountId, revision: { content: "x" } }));
    await expect(svc.createPublication(agent, { projectId, name: "Анонс", taskId: task.id, variants: both })).rejects.toThrow(/prototype/);

    const pub = await svc.createPublication(agent, { projectId, name: "Анонс", taskId: task.id, variants: [both[0]] });
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).rejects.toThrow(/not approved/);
    await svc.completeTask(agent, task.id);
    expect(await rest(projectId)).toHaveLength(0);

    const proto = pub.variants[0];
    await svc.approve(user, proto.id, proto.currentRevisionId!);
    const [next] = await rest(projectId);
    expect(next.accountIds).toEqual([tg]);
    expect(Number(next.publicationId)).toBe(pub.id);
    expect(next.instructions).toContain("Расскажи о версии");
    expect(prototypeOf(next.payload)).toBeNull();

    // Revoked before anyone took the rest: it is taken back, and comes again with the next approval.
    await svc.revokeApproval(user, proto.id);
    await next.reload();
    expect(next.status).toBe("cancelled");
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).rejects.toThrow(/not approved/);
    await svc.approve(user, proto.id, proto.currentRevisionId!);
    expect((await rest(projectId)).map((r) => r.status)).toEqual(["cancelled", "pending"]);
    await expect(svc.addVariant(agent, pub.id, tg, { content: "y" })).resolves.toMatchObject({ accountId: tg });
  });

  it("must be one of the task's accounts", async () => {
    const { svc, projectId, vk, tg, user } = await world();
    await expect(
      svc.createTask(user, { projectId, type: "generate", title: "t", accountIds: [vk], prototypeAccountId: tg }),
    ).rejects.toThrow(/one of/);
  });
});
