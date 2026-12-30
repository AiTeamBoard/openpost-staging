import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { WorkflowError, type AgentActor, type UserActor } from "./contracts.js";
import { normalizeFeedbackReport } from "./feedback.js";
import { createWorkflowService } from "./WorkflowServiceImpl.js";

/** v4: publishMode=human, check_feedback / manual tasks, account language/timezone in the task context. */

let db: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const T0 = Date.parse("2026-12-01T10:00:00Z");

async function world() {
  const ownerId = await db.fixtures.user();
  const project = await db.fixtures.project(ownerId, { timezone: "Europe/Moscow" } as never);
  const projectId = String(project.id);
  const fb = await AccountModel.create({
    projectId, name: "Facebook es", socialNetwork: "facebook", category: "social", credentials: {},
    language: "es", timezone: "Europe/Madrid", postTime: "10:00",
  } as never);
  const hn = await AccountModel.create({
    projectId, name: "Hacker News", socialNetwork: "hackernews", category: "social", credentials: {}, publishMode: "human",
  } as never);
  const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  const agent: AgentActor = { type: "agent", workerId: String(w.id), ownerId, allowedProjectIds: [] };
  const svc = createWorkflowService({ now: () => new Date(T0), leaseSeconds: 60 });
  return { projectId, fbId: String(fb.id), hnId: String(hn.id), user, agent, svc };
}

async function expectCode(p: Promise<unknown>, code: WorkflowError["code"]) {
  await expect(p).rejects.toBeInstanceOf(WorkflowError);
  await expect(p).rejects.toMatchObject({ code });
}

describe("v4: publishMode=human", () => {
  it("the agent may not write for a human account", async () => {
    const w = await world();
    await expectCode(
      w.svc.createPublication(w.agent, {
        projectId: w.projectId,
        name: "Show HN",
        variants: [{ accountId: w.hnId, revision: { content: "x" } }],
      }),
      "VALIDATION",
    );
    const pub = await w.svc.createPublication(w.agent, {
      projectId: w.projectId,
      name: "Пост",
      variants: [{ accountId: w.fbId, revision: { content: "hola" } }],
    });
    await expectCode(w.svc.addVariant(w.agent, pub.id, w.hnId, { content: "x" }), "VALIDATION");
  });

  it("a human writes, approves (no publish task) and marks it published", async () => {
    const w = await world();
    const pub = await w.svc.createPublication(w.user, {
      projectId: w.projectId,
      name: "Show HN",
      submit: true,
      variants: [{ accountId: w.hnId, format: "post", revision: { content: "Show HN: RestoApp" } }],
    });
    const v = pub.variants[0];
    expect(v.publishMode).toBe("human");
    const approved = await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    expect(approved.status).toBe("approved");
    expect(approved.openTaskId).toBeNull();
    expect(await AgentTaskModel.count({ where: { variantId: v.id, type: "publish" } })).toBe(0);
    const done = await w.svc.markPublishedManually(w.user, v.id, { externalUrl: "https://news.ycombinator.com/item?id=1" });
    expect(done.status).toBe("published");
  });

  it("a switch to manual publication after approval requires review and cancels agent delivery", async () => {
    const w = await world();
    await AccountModel.update({ publishMode: "agent" }, { where: { id: w.hnId } });
    const pub = await w.svc.createPublication(w.user, {
      projectId: w.projectId,
      name: "HN",
      variants: [{ accountId: w.hnId, format: "post", revision: { content: "text" } }],
    });
    const v = pub.variants[0];
    await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    await AccountModel.update({ publishMode: "human" }, { where: { id: w.hnId } });
    expect(await w.svc.claimTask(w.agent, { types: ["publish"], projectId: w.projectId })).toBeNull();
    const task = await AgentTaskModel.findOne({ where: { variantId: v.id, type: "publish" } });
    expect(task!.status).toBe("cancelled");
    expect((await w.svc.getPublication(w.user, pub.id)).variants[0]).toMatchObject({ status: "pending_review", approvedRevisionId: null, needsHuman: true });
  });
});

describe("v4: manual and check_feedback tasks", () => {
  it("agents never claim manual tasks; a human completes them", async () => {
    const w = await world();
    const task = await w.svc.createTask(w.user, { projectId: w.projectId, type: "manual", title: "Опубликовать на HN", accountIds: [w.hnId] });
    expect(await w.svc.claimTask(w.agent, { projectId: w.projectId })).toBeNull();
    expect(await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["manual"] })).toBeNull();
    const done = await w.svc.completeTask(w.user, task.id, { note: "done" });
    expect(done.status).toBe("done");
  });

  it("check_feedback: context carries the account's language/timezone; the report is normalized", async () => {
    const w = await world();
    await w.svc.createTask(w.user, { projectId: w.projectId, type: "check_feedback", title: "Отзывы", accountIds: [w.fbId] });
    const ctx = await w.svc.claimTask(w.agent, { projectId: w.projectId });
    expect(ctx!.task.type).toBe("check_feedback");
    expect(ctx!.accounts[0]).toMatchObject({ language: "es", timezone: "Europe/Madrid", postTime: "10:00", publishMode: "agent" });
    const done = await w.svc.completeTask(w.agent, ctx!.task.id, {
      junk: 1,
      items: [
        { kind: "review", text: "Muy bien", rating: 5, url: "https://fb.com/r/1" },
        { kind: "comment", text: "¿Precio?", needsReply: true, tone: "question", suggestedReply: "Desde 0 €" },
        { nothing: true },
      ],
    });
    expect(done.result).toMatchObject({ newCount: 2, needsReplyCount: 1 });
    expect((done.result as { items: unknown[] }).items).toHaveLength(2);
    expect(done.result).not.toHaveProperty("junk");
  });

  it("the context falls back to the project timezone", async () => {
    const w = await world();
    await w.svc.createTask(w.user, { projectId: w.projectId, type: "check_feedback", title: "HN", accountIds: [w.hnId] });
    const ctx = await w.svc.claimTask(w.agent, { projectId: w.projectId });
    expect(ctx!.accounts[0]).toMatchObject({ timezone: "Europe/Moscow", language: null, publishMode: "human" });
  });
});

describe("normalizeFeedbackReport", () => {
  it("writes a summary when the agent gave none", () => {
    expect(normalizeFeedbackReport({}).summary).toMatch(/нет/);
    expect(normalizeFeedbackReport({ items: [{ text: "a", needsReply: true }] })).toMatchObject({ newCount: 1, needsReplyCount: 1 });
  });
});
