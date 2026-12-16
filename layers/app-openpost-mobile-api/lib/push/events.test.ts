import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../../app-openpost/test/db.js";
import { AccountModel } from "../../../app-openpost/models/Account.js";
import { AgentWorkerModel } from "../../../app-openpost/models/AgentWorker.js";
import type { AgentActor, UserActor } from "../../../app-openpost/services/workflow/contracts.js";
import { createWorkflowService } from "../../../app-openpost/services/workflow/WorkflowServiceImpl.js";
import { migrations as mobileMigrations } from "../../migrations/index.js";
import { MobileDeviceModel } from "../../models/MobileDevice.js";
import {
  composeFeedback,
  composePublishFailed,
  composeQuestion,
  createEventPush,
  ERRORS_CHANNEL,
  eventLink,
  FEEDBACK_CHANNEL,
  installEventPushHooks,
  PUBLISHED_CHANNEL,
  QUESTIONS_CHANNEL,
  type EventPush,
} from "./events.js";
import type { PushMessage, PushProvider } from "./types.js";

describe("event push texts", () => {
  it("say what happened, in the person's language", () => {
    expect(composePublishFailed("ru", "Кофейня", "Меню", ["VK"], "Токен истёк")).toEqual({ title: "Кофейня", body: "Меню: не опубликовано — VK. Токен истёк" });
    expect(composeQuestion("ru", "К", [{ header: "Слайд 6", question: "Какой фон?" }, { header: null, question: "x" }]).body).toBe("Вопрос агента — Слайд 6: Какой фон? (+ещё 1)");
    expect(composeQuestion("en", "K", [{ header: null, question: "Which?" }]).body).toBe("Agent asks — Which?");
    expect(composeFeedback("ru", "К", "VK", "", 3).body).toBe("Отзывы · VK: новых: 3");
  });

  it("the link is the notice door; without a publication it names the task", () => {
    const q = (link: string) => Object.fromEntries(new URLSearchParams(link.split("?")[1]));
    expect(q(eventLink({ server: "https://s", userId: 1, projectId: "p", publicationId: "u", variantId: "v" }))).toEqual({ server: "https://s", user: "1", project: "p", pub: "u", variant: "v" });
    expect(q(eventLink({ server: "https://s", userId: 1, projectId: "p", taskId: "t" }))).toEqual({ server: "https://s", user: "1", project: "p", task: "t" });
  });
});

describe("agent events → push (through the real workflow)", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let sent: PushMessage[];
  let push: EventPush;
  let uninstall: () => void;
  let tokenSeq = 0;
  let adminId: number;

  const provider: PushProvider = {
    name: "fake",
    configured: () => true,
    send: async (m) => {
      sent.push(m);
      return { success: true, messageId: "m" };
    },
  };

  beforeAll(async () => {
    db = await createTestDb();
    const qi = db.sequelize.getQueryInterface();
    for (const m of mobileMigrations) await m.up({ context: qi });
    db.sequelize.addModels([MobileDeviceModel] as never);
    adminId = await db.fixtures.user({ isAdmin: true });
    push = createEventPush({
      provider: () => provider,
      delayMs: 60_000,
      adminIds: async () => [adminId],
      personOf: async () => ({ language: "ru" }),
      serverUrl: () => "https://op.example.com",
      log: { warn() {}, error() {} },
    });
    uninstall = installEventPushHooks(push);
  });
  afterAll(async () => {
    uninstall();
    await db.close();
  });
  beforeEach(async () => {
    await push.flush();
    sent = [];
  });

  async function world() {
    const ownerId = await db.fixtures.user();
    const project = await db.fixtures.project(ownerId, { name: "Кофейня" } as never);
    const projectId = String(project.id);
    const vk = await AccountModel.create({ projectId, name: "VK группа", socialNetwork: "vk", category: "social", credentials: {} } as never);
    const w = await AgentWorkerModel.create({ ownerId, name: "bot", keyPrefix: "opw_test", keyHash: randomUUID() });
    const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
    const agent: AgentActor = { type: "agent", workerId: String(w.id), ownerId, allowedProjectIds: [] };
    tokenSeq += 1;
    await MobileDeviceModel.create({ ownerId, name: "Phone", platform: "android", connectedVia: "password", tokenHash: `h-${tokenSeq}`, pushToken: `tok-${tokenSeq}` } as never);
    const svc = createWorkflowService({ leaseSeconds: 60 });
    return { ownerId, projectId, vkId: String(vk.id), user, agent, svc, token: `tok-${tokenSeq}` };
  }

  /** A variant approved by the human, its publish task claimed by the agent. */
  async function publishing(w: Awaited<ReturnType<typeof world>>) {
    const pub = await w.svc.createPublication(w.user, { projectId: w.projectId, name: "Новое меню", submit: true, variants: [{ accountId: w.vkId, revision: { content: "Текст" } }] });
    const v = pub.variants[0];
    await w.svc.approve(w.user, v.id, v.currentRevisionId!);
    const ctx = await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["publish"] });
    expect(ctx!.task.type).toBe("publish");
    return { pub, variantId: v.id, taskId: ctx!.task.id };
  }
  const mine = (w: { token: string }) => sent.filter((m) => m.token === w.token);

  it("an agent's question: loud, on the questions channel, opens the task", async () => {
    const w = await world();
    const task = await w.svc.createTask(w.user, { projectId: w.projectId, type: "update_listing", title: "Обновить карточку", accountIds: [w.vkId] });
    await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["update_listing"] });
    await w.svc.askQuestion(w.agent, task.id, { header: "Фото", question: "Какое фото поставить?", options: [{ label: "A" }, { label: "B" }] } as never);
    await push.flush();
    const [m] = mine(w);
    expect(m.notification).toEqual({ title: "Кофейня", body: "Вопрос агента — Фото: Какое фото поставить?" });
    expect(m.data).toMatchObject({ schemaVersion: "1", appId: "openpost", type: "event", kind: "question", taskId: String(task.id) });
    expect(m.data!.link).toContain(`task=${task.id}`);
    expect(m.android).toMatchObject({ priority: "HIGH", notification: { channelId: QUESTIONS_CHANNEL } });
    expect(Object.values(m.data!).every((v) => typeof v === "string")).toBe(true);
  });

  it("published: quiet, one push per publication", async () => {
    const w = await world();
    const { variantId, taskId, pub } = await publishing(w);
    await w.svc.markPublished(w.agent, variantId, { externalUrl: "https://vk.com/wall-1_1" }, { taskId });
    await push.flush();
    const got = mine(w);
    expect(got).toHaveLength(1); // the publish task's «done» is the same news
    expect(got[0].notification!.body).toBe("Новое меню: опубликовано — VK группа");
    expect(got[0].data).toMatchObject({ kind: "published", publicationId: String(pub.id), variantId: String(variantId) });
    expect(got[0].android).toMatchObject({ priority: "NORMAL", notification: { channelId: PUBLISHED_CHANNEL } });
  });

  it("a failed publication is one loud push, not also «task failed»", async () => {
    const w = await world();
    const { taskId } = await publishing(w);
    await w.svc.failTask(w.agent, taskId, "Токен VK истёк");
    await push.flush();
    const got = mine(w);
    expect(got).toHaveLength(1);
    expect(got[0].notification!.body).toBe("Новое меню: не опубликовано — VK группа. Токен VK истёк");
    expect(got[0].android).toMatchObject({ priority: "HIGH", notification: { channelId: ERRORS_CHANNEL } });
  });

  it("a retry is not news; a task that finally fails is", async () => {
    const w = await world();
    const task = await w.svc.createTask(w.user, { projectId: w.projectId, type: "update_listing", title: "Обновить карточку", accountIds: [w.vkId] });
    await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["update_listing"] });
    await w.svc.failTask(w.agent, task.id, "сайт лежит", { retry: true });
    await push.flush();
    expect(mine(w)).toHaveLength(0);
    await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["update_listing"] });
    await w.svc.failTask(w.agent, task.id, "сайт лежит");
    await push.flush();
    expect(mine(w).map((m) => m.notification!.body)).toEqual(["Задание не выполнено — «Обновить карточку»: сайт лежит"]);
    expect(mine(w)[0].data).toMatchObject({ kind: "task_failed", taskId: String(task.id) });
  });

  it("a finished task: update_listing says «готово»; the human's own manual task does not", async () => {
    const w = await world();
    const task = await w.svc.createTask(w.user, { projectId: w.projectId, type: "update_listing", title: "Обновить карточку", accountIds: [w.vkId] });
    await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["update_listing"] });
    await w.svc.completeTask(w.agent, task.id, {});
    const manual = await w.svc.createTask(w.user, { projectId: w.projectId, type: "manual", title: "Сделать руками", accountIds: [w.vkId] });
    await w.svc.completeTask(w.user, manual.id, {});
    await push.flush();
    expect(mine(w).map((m) => m.notification!.body)).toEqual(["Готово — «Обновить карточку»"]);
  });

  it("check_feedback: a push only when something is new", async () => {
    const w = await world();
    const quiet = await w.svc.createTask(w.user, { projectId: w.projectId, type: "check_feedback", title: "Отзывы", accountIds: [w.vkId] });
    await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["check_feedback"] });
    await w.svc.completeTask(w.agent, quiet.id, { summary: "Ничего нового", items: [] });
    await push.flush();
    expect(mine(w)).toHaveLength(0);

    const task = await w.svc.createTask(w.user, { projectId: w.projectId, type: "check_feedback", title: "Отзывы", accountIds: [w.vkId] });
    await w.svc.claimTask(w.agent, { projectId: w.projectId, types: ["check_feedback"] });
    await w.svc.completeTask(w.agent, task.id, { summary: "2 новых комментария, один вопрос", items: [{ kind: "comment", text: "Цена?" }, { kind: "comment", text: "Круто" }] });
    await push.flush();
    const [m] = mine(w);
    expect(m.notification!.body).toBe("Отзывы · VK группа: 2 новых комментария, один вопрос");
    expect(m.android).toMatchObject({ priority: "NORMAL", notification: { channelId: FEEDBACK_CHANNEL } });
  });
});
