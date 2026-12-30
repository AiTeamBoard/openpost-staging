import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@nodeknit/app-mcp";
import { createTestDb } from "../db.js";
import { ADMIN_KEY_CALLER, callerOfAgent, callerOfAssistant, isAssistantCaller } from "../../mcp/access.js";
import { getServices, resetServices, setServices } from "../../services/registry.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import type { Actor, UserActor } from "../../services/workflow/contracts.js";
import { boundToolResult, OpenPostAssistantService } from "../../assistant/OpenPostAssistantService.js";
import { ensureUsersGroup, joinUsersGroup, OPENPOST_USERS_GROUP } from "../../assistant/group.js";
import { registerAssistant } from "../../assistant/register.js";
import { ASSISTANT_TOKEN } from "../../assistant/ids.js";
import { call, callError, installTestServices, serverWithTools, simpleAccess } from "../mcp/helpers.js";

/**
 * The assistant: what it reaches (its person's projects), what it never does (the worker loop, the review verdicts),
 * and the whole turn against a fake OpenAI-compatible LLM (the chat-completions SSE stream).
 */

let db: Awaited<ReturnType<typeof createTestDb>>;
let server: McpServer;
let aliceId: number;
let bobId: number;
let aliceProject: string;
let bobProject: string;
const alice = () => ({ id: aliceId, login: "alice", fullName: "Alice", isAdministrator: false }) as never;

// ------------------------------------------------------------------ the fake LLM

let llmHttp: Server;
let llmUrl: string;
const requests: any[] = [];
/** What the fake LLM answers, request by request. */
let script: Array<{ tool?: { name: string; args: object }; text?: string }> = [];

function sse(res: express.Response, chunks: object[]) {
  res.setHeader("content-type", "text/event-stream");
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function fakeLlm() {
  const app = express();
  app.use(express.json({ limit: "5mb" }));
  app.get("/v1/models", (_req, res) => res.json({ data: [{ id: "fake-model" }] }));
  app.post("/v1/chat/completions", (req, res) => {
    requests.push(req.body);
    const step = script.shift() ?? { text: "Done." };
    const base = { id: `c${requests.length}`, object: "chat.completion.chunk", created: 1, model: "fake-model" };
    const usage = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 };
    if (step.tool) {
      return sse(res, [
        { ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { ...base, choices: [], usage },
      ]);
    }
    return sse(res, [
      { ...base, choices: [{ index: 0, delta: { role: "assistant", content: step.text }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...base, choices: [], usage },
    ]);
  });
  return app;
}

beforeAll(async () => {
  db = await createTestDb();
  resetServices();
  installTestServices();
  const access = simpleAccess();
  setServices({ workflow: createWorkflowService({ access }) });
  server = serverWithTools();
  aliceId = await db.fixtures.user();
  bobId = await db.fixtures.user();
  aliceProject = String((await db.fixtures.project(aliceId, { name: "Alice Coffee" })).id);
  bobProject = String((await db.fixtures.project(bobId, { name: "Bob Bakery" })).id);

  llmHttp = fakeLlm().listen(0);
  await new Promise<void>((resolve) => llmHttp.once("listening", () => resolve()));
  llmUrl = `http://127.0.0.1:${(llmHttp.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => llmHttp.close(() => resolve()));
  await db.close();
  resetServices();
});

describe("what the assistant reaches", () => {
  it("is marked as the assistant, and only that caller is", () => {
    expect(isAssistantCaller(callerOfAssistant({ id: aliceId, login: "alice" }))).toBe(true);
    expect(isAssistantCaller(ADMIN_KEY_CALLER)).toBe(false);
    expect(isAssistantCaller(null)).toBe(false);
  });

  it("sees its person's projects only", async () => {
    const result = (await call(server, callerOfAssistant({ id: aliceId, login: "alice" }), "openpost.projects.list")) as { items: Array<{ id: string }> };
    expect(result.items.map((p) => String(p.id))).toEqual([aliceProject]);
  });

  it("an administrator's assistant sees every project", async () => {
    const result = (await call(server, callerOfAssistant({ id: aliceId, login: "root", isAdministrator: true }), "openpost.projects.list")) as { items: Array<{ id: string }> };
    expect(result.items.map((p) => String(p.id)).sort()).toEqual([aliceProject, bobProject].sort());
  });

  it("cannot reach another person's project by id", async () => {
    const error = await callError(server, callerOfAssistant({ id: aliceId, login: "alice" }), "openpost.projects.get", { id: bobProject });
    // The test stand-in for ProjectAccess answers FORBIDDEN, the real one NOT_FOUND (so a project's existence does not leak): either is a refusal.
    expect(error.message).toMatch(/^(FORBIDDEN|NOT_FOUND):/);
    expect(error.message).not.toContain("Bob Bakery");
  });
});

describe("what the assistant never does", () => {
  const WORKER_ONLY = [
    "openpost.tasks.claim", "openpost.tasks.heartbeat", "openpost.tasks.plan", "openpost.tasks.progress", "openpost.tasks.ask",
    "openpost.tasks.question", "openpost.tasks.complete", "openpost.tasks.fail", "openpost.tasks.release",
    "openpost.publish.done", "openpost.publish.scheduled", "openpost.publish.failed", "openpost.publish.manual",
    "openpost.workers.me", "openpost.workers.issueKey", "openpost.workers.announce",
  ];

  it("has no worker-loop tool in its catalogue, while a worker and the admin key keep them", async () => {
    const assistant = callerOfAssistant({ id: aliceId, login: "alice" });
    const worker = callerOfAgent((await getServices().workerKeys.resolve((await getServices().workerKeys.issue({ type: "user", userId: aliceId, isAdmin: false }, { name: "bot" })).key))!);
    const names = async (caller: Parameters<typeof server.listToolsFor>[0]) => (await server.listToolsFor(caller)).map((tool) => tool.name);
    const forAssistant = await names(assistant);
    const forWorker = await names(worker);
    const forAdminKey = await names(ADMIN_KEY_CALLER);
    for (const name of WORKER_ONLY) {
      expect(forAssistant, name).not.toContain(name);
      expect(forWorker, name).toContain(name);
      expect(forAdminKey, name).toContain(name);
    }
    // Everything else an agent can do is still there.
    expect(forAssistant).toContain("openpost.projects.list");
    expect(forAssistant).toContain("openpost.review.submit");
  });

  it("cannot call a worker-loop tool, even by its exact name", async () => {
    const error = await callError(server, callerOfAssistant({ id: aliceId, login: "alice" }), "openpost.tasks.claim", {});
    expect(error.message).toMatch(/not found/i);
    const manualError = await callError(server, callerOfAssistant({ id: aliceId, login: "alice" }), "openpost.publish.manual", {});
    expect(manualError.message).toMatch(/not found/i);
  });

  it("has no tool that approves, rejects or answers for a person", async () => {
    // Such tools exist only for an agent its owner lets act in their name (mcp/tools/owner.ts), never for the assistant.
    const names = (await server.listToolsFor(callerOfAssistant({ id: aliceId, login: "alice" }))).map((tool) => tool.name.toLowerCase());
    expect(names.filter((name) => /approve|reject|revoke|requestchanges|answer|markpublished|loginlink/.test(name))).toEqual([]);
  });

  it("is refused by every human-only workflow method, even when a tool is added for it later", async () => {
    const workflow = getServices().workflow;
    const assistant: UserActor = { type: "user", userId: aliceId, isAdmin: false, via: "assistant" };
    const person: UserActor = { type: "user", userId: aliceId, isAdmin: false };
    const id = "00000000-0000-0000-0000-000000000000";
    const verdicts: Array<[string, (actor: Actor) => Promise<unknown>]> = [
      ["approve", (a) => workflow.approve(a as UserActor, id, id)],
      ["requestChanges", (a) => workflow.requestChanges(a as UserActor, id, "no")],
      ["reject", (a) => workflow.reject(a as UserActor, id)],
      ["revokeApproval", (a) => workflow.revokeApproval(a as UserActor, id)],
      ["markPublishedManually", (a) => workflow.markPublishedManually(a as UserActor, id, { externalUrl: "https://example.com/p" })],
      ["answerQuestion", (a) => workflow.answerQuestion(a as UserActor, id, { selected: [] } as never)],
    ];
    for (const [name, run] of verdicts) {
      await expect(run(assistant), `${name} as the assistant`).rejects.toThrow(/Only a human can do this/);
      // The same call as the person gets past the guard (and fails on the made-up id instead).
      await expect(run(person), `${name} as the person`).rejects.not.toThrow(/Only a human can do this/);
    }
  });
});

describe("tool results are bounded for the model", () => {
  it("cuts a long list and a long string", () => {
    const bounded = boundToolResult({ items: Array.from({ length: 200 }, (_, i) => ({ i })), text: "x".repeat(100_000) }) as any;
    expect(JSON.stringify(bounded).length).toBeLessThan(60_000);
    expect(JSON.stringify(bounded)).toContain("truncated");
  });
});

describe("access through adminizer groups", () => {
  const makeGroupModel = (existing?: { tokens: unknown }) => {
    const rows: any[] = existing ? [{ name: OPENPOST_USERS_GROUP.name, tokens: existing.tokens, update(patch: any) { Object.assign(this, patch); return Promise.resolve(); } }] : [];
    return {
      rows,
      findOne: async ({ where }: any) => rows.find((r) => r.name === where.name) ?? null,
      create: async (values: any) => {
        const row = { ...values, update(patch: any) { Object.assign(this, patch); return Promise.resolve(); } };
        rows.push(row);
        return row;
      },
    };
  };

  it("creates the group «OpenPost users» with the assistant's token", async () => {
    const model = makeGroupModel();
    await ensureUsersGroup(model);
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0].tokens).toEqual([ASSISTANT_TOKEN]);
  });

  it("adds the token to an existing group without taking away what an administrator added", async () => {
    const model = makeGroupModel({ tokens: JSON.stringify(["access-to-adminpanel"]) });
    await ensureUsersGroup(model);
    expect(model.rows[0].tokens).toEqual(["access-to-adminpanel", ASSISTANT_TOKEN]);
    await ensureUsersGroup(model);
    expect(model.rows[0].tokens).toEqual(["access-to-adminpanel", ASSISTANT_TOKEN]);
  });

  it("puts a new person into the group through adminizer's user model, and never throws", async () => {
    const model = makeGroupModel();
    model.rows.push({ id: 7, name: OPENPOST_USERS_GROUP.name, tokens: [ASSISTANT_TOKEN], update: async () => undefined });
    const updates: any[] = [];
    const manager = (users: unknown) => ({
      appStorage: { get: () => ({ appInstance: { adminizer: { modelHandler: { internal: () => ({ get: () => users }) } } } }) },
      sequelize: { models: { GroupAP: model } },
    }) as never;

    await joinUsersGroup(manager({ updateOne: async (...args: unknown[]) => void updates.push(args) }), 42);
    expect(updates).toEqual([[{ where: { id: 42 } }, { groups: [7] }]]);

    await expect(joinUsersGroup(manager({ updateOne: async () => { throw new Error("db is down"); } }), 42)).resolves.toBeUndefined();
  });

  it("registers the model and its token only when adminizer has the assistant on", async () => {
    const registered: any = { tokens: [], models: [] };
    const adminizer = {
      config: { aiAssistant: { enabled: true } },
      aiAssistantHandler: { registerModel: (service: any, owner: string) => registered.models.push([service.id, owner]) },
      accessRightsHelper: { registerToken: (token: any) => registered.tokens.push(token.id) },
    };
    const manager = (adminizerInstance: unknown) => ({
      appStorage: { get: (id: string) => (id === "app-adminizer" ? { appInstance: { adminizer: adminizerInstance } } : { appInstance: { server } }) },
      sequelize: { models: {} },
    }) as never;

    expect(await registerAssistant(manager({ ...adminizer, aiAssistantHandler: undefined }))).toBeNull();
    // The registry exists even with the flag off, but every route then answers 503: nothing is registered.
    expect(await registerAssistant(manager({ ...adminizer, config: { aiAssistant: { enabled: false } } }))).toBeNull();
    expect(await registerAssistant(manager({ ...adminizer, config: {} }))).toBeNull();
    expect(registered.models).toEqual([]);
    expect(registered.tokens).toEqual([]);

    const service = await registerAssistant(manager(adminizer));
    expect(service?.id).toBe("openpost-assistant");
    expect(registered.tokens).toEqual([ASSISTANT_TOKEN]);
    expect(registered.models).toEqual([["openpost-assistant", "app-openpost"]]);
  });
});

describe("a turn against the fake LLM", () => {
  const withEnv = async (fn: () => Promise<void>) => {
    const saved = { key: process.env.OPENPOST_AI_API_KEY, url: process.env.OPENPOST_AI_BASE_URL, model: process.env.OPENPOST_AI_MODEL };
    process.env.OPENPOST_AI_API_KEY = "test-key";
    process.env.OPENPOST_AI_BASE_URL = llmUrl;
    delete process.env.OPENPOST_AI_MODEL;
    try {
      await fn();
    } finally {
      for (const [name, value] of [["OPENPOST_AI_API_KEY", saved.key], ["OPENPOST_AI_BASE_URL", saved.url], ["OPENPOST_AI_MODEL", saved.model]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };

  it("finds a tool, calls it as the person, and answers", async () => {
    await withEnv(async () => {
      requests.length = 0;
      script = [
        { tool: { name: "search_tools", args: { query: "list my projects" } } },
        { tool: { name: "call_tool", args: { tool_name: "openpost.projects.list" } } },
        { text: "You have one project: Alice Coffee." },
      ];
      const service = new OpenPostAssistantService({ mcp: () => server, appManager: {} as never });
      expect(service.getConnectionStatus()).toMatchObject({ state: "ready" });

      const events: any[] = [];
      await service.streamReply("What projects do I have?", alice(), (event) => events.push(event));

      // The answer streams out.
      expect(events.filter((e) => e.type === "text.delta").map((e) => e.text).join("")).toContain("Alice Coffee");

      // The system prompt names the person's project, and only theirs.
      const system = JSON.stringify(requests[0].messages.find((m: any) => m.role === "system"));
      expect(system).toContain("Alice Coffee");
      expect(system).not.toContain("Bob Bakery");
      // Every request tells the gateway who is asking.
      expect(requests.every((r) => r.user === `openpost-user-${aliceId}`)).toBe(true);

      // The model got the tool results back: the search found the projects tool, the call returned only Alice's project.
      const toolMessages = requests[requests.length - 1].messages.filter((m: any) => m.role === "tool").map((m: any) => JSON.stringify(m.content));
      expect(toolMessages.some((m: string) => m.includes("openpost.projects.list"))).toBe(true);
      expect(toolMessages.join("")).toContain("Alice Coffee");
      expect(toolMessages.join("")).not.toContain("Bob Bakery");
    });
  }, 30_000);

  it("is told «not found» for a worker-loop tool and keeps going", async () => {
    await withEnv(async () => {
      requests.length = 0;
      script = [
        { tool: { name: "call_tool", args: { tool_name: "openpost.tasks.claim" } } },
        { text: "I cannot take tasks." },
      ];
      const service = new OpenPostAssistantService({ mcp: () => server, appManager: {} as never });
      const events: any[] = [];
      await service.streamReply("Take the next task", alice(), (event) => events.push(event));
      const last = JSON.stringify(requests[requests.length - 1].messages.filter((m: any) => m.role === "tool"));
      expect(last).toMatch(/not found/i);
    });
  }, 30_000);

  it("says it is not connected without a key", () => {
    const saved = process.env.OPENPOST_AI_API_KEY;
    const savedHarness = process.env.OPENHARNESS_API_KEY;
    delete process.env.OPENPOST_AI_API_KEY;
    delete process.env.OPENHARNESS_API_KEY;
    try {
      const service = new OpenPostAssistantService({ mcp: () => server, appManager: {} as never });
      expect(service.isEnabled()).toBe(false);
      expect(service.getConnectionStatus()).toMatchObject({ state: "setup_required" });
    } finally {
      if (saved !== undefined) process.env.OPENPOST_AI_API_KEY = saved;
      if (savedHarness !== undefined) process.env.OPENHARNESS_API_KEY = savedHarness;
    }
  });
});
