import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { createConsultRunner, openPostClient, turnPrompt, type Harness } from "../../../../devtools/consultRunner.js";
import { createAgentMcpRouter } from "../../chatgpt/agentRouter.js";
import { callerOfAgent } from "../../mcp/access.js";
import { CONSULT_RULES, resetConsultListeners, setConsultPollMs } from "../../services/consult.js";
import { resetServices } from "../../services/registry.js";
import { createTestDb } from "../db.js";
import { call, installTestServices, serverWithTools } from "../mcp/helpers.js";

describe("consult runner (fake harness, real HTTP)", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let http: Server;
  let base: string;
  let mcp: McpServer;
  let project: string;
  let chatgpt: IMcpCaller;
  let consultKey: string;
  let notesDir: string;
  const opened: Array<{ sessionId: string | null; systemPrompt: string }> = [];
  const prompts: string[] = [];

  const harness: Harness = {
    open({ sessionId, systemPrompt }) {
      opened.push({ sessionId, systemPrompt });
      let alive = true;
      return {
        get alive() {
          return alive;
        },
        async send(text) {
          prompts.push(text);
          const last = text.split("\n").pop()!;
          return { text: `Смотрю проект: ${last}`, sessionId: "sess-42" };
        },
        close() {
          alive = false;
        },
      };
    },
  };

  beforeAll(async () => {
    setConsultPollMs(20);
    db = await createTestDb();
    resetServices();
    const { workerKeys } = installTestServices();
    mcp = serverWithTools();
    const owner = await db.fixtures.user();
    project = (await db.fixtures.project(owner, { name: "Кофейня" } as never)).id;
    const asOwner = { type: "user" as const, userId: owner, isAdmin: false };
    chatgpt = callerOfAgent((await workerKeys.resolve((await workerKeys.issue(asOwner, { name: "ChatGPT" })).key))!);
    consultKey = (await workerKeys.issue(asOwner, { name: "Раннер", scope: "consult" })).key;
    const app = express();
    app.use(createAgentMcpRouter({ app } as never));
    http = app.listen(0);
    await new Promise((resolve) => http.once("listening", resolve));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    notesDir = mkdtempSync(path.join(tmpdir(), "consult-notes-"));
  });
  afterAll(async () => {
    setConsultPollMs(700);
    http?.close();
    rmSync(notesDir, { recursive: true, force: true });
    await db.close();
    resetServices();
    resetConsultListeners();
  });

  const settle = async (runner: { busy: number }) => {
    for (let i = 0; i < 200 && runner.busy; i += 1) await new Promise((r) => setTimeout(r, 10));
  };

  it("takes a question, answers with the rule in front of it, keeps one session per conversation", async () => {
    const runner = createConsultRunner({ client: openPostClient(base, consultKey), harness, waitSeconds: 0, log: () => undefined });
    const asked = (await call(mcp, chatgpt, "openpost.consult.ask", { projectId: project, message: "Что сейчас в работе?", waitSeconds: 0 })) as any;
    expect(await runner.step()).not.toBeNull();
    await settle(runner);

    expect(opened).toHaveLength(1);
    expect(opened[0]!.sessionId).toBeNull();
    expect(opened[0]!.systemPrompt).toContain("«Кофейня»");
    expect(prompts[0]!.startsWith(CONSULT_RULES)).toBe(true);
    expect(prompts[0]).toContain("[ChatGPT — ChatGPT]\nЧто сейчас в работе?");

    const got = (await call(mcp, chatgpt, "openpost.consult.get", { threadId: asked.thread.id, afterSeq: asked.askedSeq })) as any;
    expect(got.thread.state).toBe("answered");
    expect(got.messages[0].text).toBe("Смотрю проект: Что сейчас в работе?");

    await call(mcp, chatgpt, "openpost.consult.ask", { threadId: asked.thread.id, message: "А что упало?", waitSeconds: 0 });
    await runner.step();
    await settle(runner);
    expect(opened).toHaveLength(1); // the same warm session
    expect(prompts[1]!.startsWith(CONSULT_RULES)).toBe(true); // the rule again, every time
    runner.stop();

    // A new runner (after a restart) resumes the saved session.
    const again = createConsultRunner({ client: openPostClient(base, consultKey), harness, waitSeconds: 0, log: () => undefined });
    resetConsultListeners();
    await call(mcp, chatgpt, "openpost.consult.ask", { threadId: asked.thread.id, message: "И ещё", waitSeconds: 0 });
    await again.step();
    await settle(again);
    expect(opened.at(-1)!.sessionId).toBe("sess-42");
    again.stop();
  });

  it("a failing harness still answers, so ChatGPT is not left waiting", async () => {
    const broken: Harness = {
      open: () => ({ alive: true, send: async () => Promise.reject(new Error("rate limited")), close: () => undefined }),
    };
    const runner = createConsultRunner({ client: openPostClient(base, consultKey), harness: broken, waitSeconds: 0, log: () => undefined });
    resetConsultListeners();
    const asked = (await call(mcp, chatgpt, "openpost.consult.ask", { projectId: project, message: "Ты тут?", waitSeconds: 0 })) as any;
    await runner.step();
    await settle(runner);
    const got = (await call(mcp, chatgpt, "openpost.consult.get", { threadId: asked.thread.id, afterSeq: asked.askedSeq })) as any;
    expect(got.messages[0].text).toMatch(/не смог ответить: rate limited/);
    runner.stop();
  });

  it("mirrors the notes into the folder, one way", async () => {
    await call(mcp, chatgpt, "openpost.notes.write", { projectId: project, path: "chatgpt/план.md", content: "# План" });
    const runner = createConsultRunner({ client: openPostClient(base, consultKey), harness, projectId: project, notesDir, log: () => undefined });
    expect(await runner.mirrorNotes()).toBe(1);
    const file = path.join(notesDir, "chatgpt", "план.md");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# План");
  });

  it("the prompt names who wrote each message", () => {
    const text = turnPrompt({
      thread: { id: "t", projectId: "p", title: null }, project: null, sessionId: null, rules: "RULES", upToSeq: 2, messages: [],
      pending: [{ seq: 1, from: "chatgpt", text: "a", author: null }, { seq: 2, from: "human", text: "b", author: "Анна" }],
    });
    expect(text).toBe("RULES\n---\n[ChatGPT]\na\n\n[Человек в OpenPost — Анна]\nb");
  });
});
