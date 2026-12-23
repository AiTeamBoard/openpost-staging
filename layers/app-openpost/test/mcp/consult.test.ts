import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import type { Model } from "sequelize";
import { callerOfAgent } from "../../mcp/access.js";
import { OPENPOST_MCP_TOOLS } from "../../mcp/index.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { ConsultMessageModel, ConsultThreadModel } from "../../models/Consult.js";
import { CONSULT_LIMITS, CONSULT_RULES, postHumanMessage, resetConsultListeners, setConsultPollMs } from "../../services/consult.js";
import { resetServices } from "../../services/registry.js";
import { createTestDb } from "../db.js";
import { call, callError, installTestServices, serverWithTools } from "./helpers.js";

type Thread = { id: string; state: string; agent: { name: string } | null; agentsOnline: number; lastSeq: number; status: string };
type Ask = { thread: Thread; askedSeq: number; replies: Array<{ seq: number; from: string; text: string }> };
type Next = { thread: Thread; rules: string; sessionId: string | null; messages: Array<{ seq: number; from: string; text: string }>; pending: Array<{ from: string; text: string }> } | null;

describe("consult: ChatGPT talks to the project's agent", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let services: ReturnType<typeof installTestServices>;
  let owner: number;
  let project: string;
  let otherProject: string;
  let chatgpt: IMcpCaller;
  let chatgpt2: IMcpCaller;
  let runner: IMcpCaller;
  let runner2: IMcpCaller;
  let strangerRunner: IMcpCaller;

  const key = async (ownerId: number, name: string, scope: "consult" | null = null) => {
    const { key: k } = await services.workerKeys.issue({ type: "user", userId: ownerId, isAdmin: false }, { name, scope });
    return callerOfAgent((await services.workerKeys.resolve(k))!);
  };

  beforeAll(async () => {
    setConsultPollMs(20);
    db = await createTestDb();
    resetServices();
    services = installTestServices();
    server = serverWithTools();
    owner = await db.fixtures.user();
    const other = await db.fixtures.user();
    project = (await db.fixtures.project(owner, { name: "Кофейня" } as never)).id;
    otherProject = (await db.fixtures.project(other)).id;
    chatgpt = await key(owner, "ChatGPT");
    chatgpt2 = await key(owner, "ChatGPT 2");
    runner = await key(owner, "Раннер бесед", "consult");
    runner2 = await key(owner, "Раннер 2", "consult");
    strangerRunner = await key(other, "Чужой раннер", "consult");
  });
  afterAll(async () => {
    setConsultPollMs(700);
    await db.close();
    resetServices();
  });
  beforeEach(async () => {
    resetConsultListeners();
    await ConsultThreadModel.destroy({ where: {} });
  });

  it("a consult key reads the project and answers conversations, and nothing else — hidden and refused", async () => {
    await call(server, runner, "openpost.projects.snapshot", { id: project });
    await call(server, runner, "openpost.notes.list", { projectId: project });
    for (const [name, params] of [
      ["openpost.tasks.create", { projectId: project, title: "x" }],
      ["openpost.notes.write", { projectId: project, path: "a.md", content: "x" }],
      ["openpost.projects.update", { id: project, name: "x" }],
      ["openpost.consult.ask", { projectId: project, message: "x" }],
      ["openpost.tasks.claim", {}],
      ["openpost.workers.issueKey", { name: "x" }],
    ] as const) {
      // Hidden from the key (app-mcp answers «not found») and refused by the tool itself if called anyway.
      expect((await callError(server, runner, name, params as Record<string, unknown>)).message, name).toMatch(/not found/);
      const tool = OPENPOST_MCP_TOOLS.find((t) => t.name === name)!;
      await expect(tool.handler(params, { caller: runner, appManager: {} } as never), name).rejects.toMatchObject({ status: 403 });
    }
    const visible = (await server.listToolsFor(runner)).map((tool) => tool.name);
    expect(visible).toContain("openpost.consult.next");
    expect(visible).not.toContain("openpost.tasks.create");
    expect(visible).not.toContain("openpost.content.variants.upsert");
    // A full key still sees everything.
    expect((await server.listToolsFor(chatgpt)).map((tool) => tool.name)).toContain("openpost.tasks.create");
  });

  it("nobody online: the question waits, ChatGPT hears worker_offline at once", async () => {
    const started = Date.now();
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Что сейчас в работе?", waitSeconds: 10 })) as Ask;
    expect(Date.now() - started).toBeLessThan(3000);
    expect(asked.thread.state).toBe("worker_offline");
    expect(asked.replies).toEqual([]);
  });

  it("a runner whose connection dropped stops being online at once, not when its long poll ends", async () => {
    const socket = { destroyed: false };
    const next = OPENPOST_MCP_TOOLS.find((t) => t.name === "openpost.consult.next")!;
    const polling = next.handler({ waitSeconds: 30 }, { caller: runner, appManager: {}, req: { socket } } as never);
    await new Promise((r) => setTimeout(r, 100));
    expect(((await call(server, chatgpt, "openpost.consult.list", { projectId: project })) as { agentsOnline: number }).agentsOnline).toBe(1);

    const started = Date.now();
    socket.destroyed = true; // the runner was killed
    expect(await polling).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Ты тут?", waitSeconds: 10 })) as Ask;
    expect(asked.thread.state).toBe("worker_offline");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("ask → next (with history and rules) → reply → get; the session id is kept", async () => {
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Почему пост не вышел?", waitSeconds: 0 })) as Ask;
    const next = (await call(server, runner, "openpost.consult.next", { waitSeconds: 0 })) as Next;
    expect(next!.thread.id).toBe(asked.thread.id);
    expect(next!.rules).toBe(CONSULT_RULES);
    expect(next!.pending).toEqual([expect.objectContaining({ from: "chatgpt", text: "Почему пост не вышел?" })]);
    expect(next!.sessionId).toBeNull();

    // Taken: ChatGPT sees «thinking».
    const thinking = (await call(server, chatgpt, "openpost.consult.get", { threadId: asked.thread.id, afterSeq: asked.askedSeq })) as { thread: Thread };
    expect(thinking.thread.state).toBe("thinking");

    await call(server, runner, "openpost.consult.reply", { threadId: asked.thread.id, text: "Бот не админ канала.", sessionId: "sess-1" });
    const got = (await call(server, chatgpt, "openpost.consult.get", { threadId: asked.thread.id, afterSeq: asked.askedSeq })) as Ask & { messages: Ask["replies"] };
    expect(got.thread.state).toBe("answered");
    expect(got.thread.agent!.name).toBe("Раннер бесед");
    expect(got.messages).toEqual([expect.objectContaining({ from: "worker", text: "Бот не админ канала." })]);

    await call(server, chatgpt, "openpost.consult.ask", { threadId: asked.thread.id, message: "А как исправить?", waitSeconds: 0 });
    const again = (await call(server, runner, "openpost.consult.next", {})) as Next;
    expect(again!.sessionId).toBe("sess-1");
    expect(again!.messages.map((m) => m.from)).toEqual(["chatgpt", "worker", "chatgpt"]);
    expect(again!.pending.map((m) => m.text)).toEqual(["А как исправить?"]);
  });

  it("consult.ask waits for the answer when an agent is online", async () => {
    await call(server, runner, "openpost.consult.next", {}); // listening, nothing waits
    const asking = call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Сколько постов на проверке?", waitSeconds: 10 }) as Promise<Ask>;
    let next: Next = null;
    for (let i = 0; i < 50 && !next; i += 1) next = (await call(server, runner, "openpost.consult.next", { waitSeconds: 1 })) as Next;
    await call(server, runner, "openpost.consult.reply", { threadId: next!.thread.id, text: "Два." });
    const asked = await asking;
    expect(asked.thread.state).toBe("answered");
    expect(asked.replies.map((r) => r.text)).toEqual(["Два."]);
  });

  it("the asker never gets an answer next to a stale state, however the reply's writes interleave", async () => {
    // Hold the agent's message before and after its insert: both windows a waiting asker could fall into.
    const hold = async (row: Model) => {
      if (row.get("from") === "worker") await new Promise((r) => setTimeout(r, 300));
    };
    ConsultMessageModel.addHook("beforeCreate", "test-hold", hold);
    ConsultMessageModel.addHook("afterCreate", "test-hold", hold);
    try {
      await call(server, runner, "openpost.consult.next", {});
      const asking = call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Что выйдет завтра?", waitSeconds: 10 }) as Promise<Ask>;
      let next: Next = null;
      for (let i = 0; i < 50 && !next; i += 1) next = (await call(server, runner, "openpost.consult.next", { waitSeconds: 1 })) as Next;
      await call(server, runner, "openpost.consult.reply", { threadId: next!.thread.id, text: "Пост про зерно." });
      const asked = await asking;
      expect(asked.replies.map((r) => r.text)).toEqual(["Пост про зерно."]);
      expect(asked.thread.state).toBe("answered");
    } finally {
      ConsultMessageModel.removeHook("beforeCreate", "test-hold");
      ConsultMessageModel.removeHook("afterCreate", "test-hold");
    }
  }, 20_000);

  it("the thread sticks to its agent while it is online; another takes it once that one is gone", async () => {
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Привет", waitSeconds: 0 })) as Ask;
    const first = (await call(server, runner, "openpost.consult.next", {})) as Next;
    await call(server, runner, "openpost.consult.reply", { threadId: first!.thread.id, text: "Здравствуйте" });
    await call(server, chatgpt, "openpost.consult.ask", { threadId: asked.thread.id, message: "Ещё вопрос", waitSeconds: 0 });
    await call(server, runner, "openpost.consult.next", { projectId: otherProject }).catch(() => undefined); // keeps it listening
    expect(await call(server, runner2, "openpost.consult.next", {})).toBeNull();
    expect((await callError(server, runner2, "openpost.consult.reply", { threadId: asked.thread.id, text: "я" })).message).toMatch(/^CONFLICT/);
    resetConsultListeners();
    const taken = (await call(server, runner2, "openpost.consult.next", {})) as Next;
    expect(taken!.thread.id).toBe(asked.thread.id);
  });

  it("other askers and other owners' agents don't see the conversation", async () => {
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Вопрос", waitSeconds: 0 })) as Ask;
    expect((await callError(server, chatgpt2, "openpost.consult.get", { threadId: asked.thread.id })).status).toBe(404);
    expect(((await call(server, chatgpt2, "openpost.consult.list", { projectId: project })) as { items: unknown[] }).items).toEqual([]);
    expect(await call(server, strangerRunner, "openpost.consult.next", {})).toBeNull();
    expect((await callError(server, chatgpt, "openpost.consult.ask", { projectId: otherProject, message: "x" })).status).toBe(403);
  });

  it("limits: message length, open conversations; closed and idle ones take no messages", async () => {
    expect((await callError(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "я".repeat(CONSULT_LIMITS.maxAsk + 1) })).status).toBe(400);
    const ids: string[] = [];
    for (let i = 0; i < CONSULT_LIMITS.maxOpenPerAsker; i += 1) {
      ids.push(((await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: `q${i}`, waitSeconds: 0 })) as Ask).thread.id);
    }
    expect((await callError(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "ещё", waitSeconds: 0 })).message).toMatch(/open conversations/);
    await call(server, chatgpt, "openpost.consult.close", { threadId: ids[0] });
    expect((await callError(server, chatgpt, "openpost.consult.ask", { threadId: ids[0], message: "x" })).message).toMatch(/^CONFLICT/);
    await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "теперь можно", waitSeconds: 0 });

    await ConsultThreadModel.update({ lastActivityAt: new Date(Date.now() - CONSULT_LIMITS.idleMs - 1000) }, { where: { id: ids[1] } });
    const list = (await call(server, chatgpt, "openpost.consult.list", { projectId: project })) as { items: Thread[] };
    expect(list.items.map((t) => t.id)).not.toContain(ids[1]);
    expect((await ConsultThreadModel.findByPk(ids[1]))!.status).toBe("closed");
  });

  it("a person writes into the thread and the agent answers them too; reply needs next first", async () => {
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Вопрос", waitSeconds: 0 })) as Ask;
    expect((await callError(server, runner, "openpost.consult.reply", { threadId: asked.thread.id, text: "x" })).message).toMatch(/^CONFLICT/);
    const first = (await call(server, runner, "openpost.consult.next", {})) as Next;
    await call(server, runner, "openpost.consult.reply", { threadId: first!.thread.id, text: "Ответ" });
    await postHumanMessage({ type: "user", userId: owner, isAdmin: false }, asked.thread.id, "Уточню: речь про Telegram");
    const next = (await call(server, runner, "openpost.consult.next", {})) as Next;
    expect(next!.pending).toEqual([expect.objectContaining({ from: "human", text: "Уточню: речь про Telegram" })]);
  });

  it("a question that comes while the agent answers stays owed; heartbeat keeps the thread", async () => {
    const asked = (await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Первый", waitSeconds: 0 })) as Ask;
    const first = (await call(server, runner, "openpost.consult.next", {})) as Next & { upToSeq: number };
    // While it thinks: no other agent and not itself again.
    expect(await call(server, runner, "openpost.consult.next", {})).toBeNull();
    resetConsultListeners();
    expect(await call(server, runner2, "openpost.consult.next", {})).toBeNull();
    await call(server, runner, "openpost.consult.heartbeat", { threadId: asked.thread.id });
    expect((await callError(server, runner2, "openpost.consult.heartbeat", { threadId: asked.thread.id })).message).toMatch(/^CONFLICT/);

    await call(server, chatgpt, "openpost.consult.ask", { threadId: asked.thread.id, message: "Второй, пока ты думал", waitSeconds: 0 });
    await call(server, runner, "openpost.consult.reply", { threadId: asked.thread.id, text: "Ответ на первый", upToSeq: first!.upToSeq });
    const state = (await call(server, chatgpt, "openpost.consult.get", { threadId: asked.thread.id })) as { thread: Thread };
    expect(state.thread.state).not.toBe("answered");
    const again = (await call(server, runner, "openpost.consult.next", {})) as Next;
    expect(again!.pending.map((m) => m.text)).toEqual(["Второй, пока ты думал"]);
    await call(server, runner, "openpost.consult.reply", { threadId: asked.thread.id, text: "Ответ на второй" });
    expect(((await call(server, chatgpt, "openpost.consult.get", { threadId: asked.thread.id })) as { thread: Thread }).thread.state).toBe("answered");
  });

  it("conversations are not tasks", async () => {
    await call(server, chatgpt, "openpost.consult.ask", { projectId: project, message: "Вопрос", waitSeconds: 0 });
    expect(await AgentTaskModel.count({ where: { projectId: project } })).toBe(0);
  });
});
