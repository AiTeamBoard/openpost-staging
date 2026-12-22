import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { callerOfAgent } from "../../mcp/access.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { AgentActor, PublicationDTO, TaskContext, UserActor, WorkflowService } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { execLabel, normalizeCapabilities, normalizeExec } from "../../services/exec.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

describe("exec: the runner reports harness · model · effort, OpenPost records it", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let workflow: WorkflowService;
  let user: UserActor;
  let agentActor: AgentActor;
  let agent: IMcpCaller;
  let projectId: string;
  let accountId: string;

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    const access = createProjectAccess();
    workflow = createWorkflowService({ access });
    const workerKeys = createWorkerKeys();
    setServices({ access, workflow, workerKeys, scheduler: fakeScheduler() } as never);
    server = serverWithTools();
    const ownerId = await db.fixtures.user();
    user = { type: "user", userId: ownerId, isAdmin: false };
    projectId = String((await db.fixtures.project(ownerId)).id);
    accountId = String((await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} })).id);
    agentActor = (await workerKeys.resolve((await workerKeys.issue(user, { name: "smm-content" })).key))!;
    agent = callerOfAgent(agentActor);
  });

  afterAll(async () => {
    await db.close();
    resetServices();
  });

  it("validates and labels a profile", () => {
    expect(normalizeExec(null)).toBeNull();
    expect(normalizeExec({ harness: " ", model: "" })).toBeNull();
    expect(normalizeExec({ harness: "Claude", model: "opus", effort: "high" })).toEqual({ harness: "claude", model: "opus", effort: "high" });
    expect(() => normalizeExec({ effort: "huge" })).toThrow(/effort/);
    expect(() => normalizeExec({ harness: "claude code" })).toThrow(/harness/);
    expect(execLabel({ harness: "claude", model: "opus", effort: "high" })).toBe("Claude Code · Opus · Глубоко");
    // Unknown ids are shown as is, not rejected.
    expect(execLabel({ harness: "my-acp", model: "x-1", effort: null })).toBe("my-acp · x-1");
    expect(normalizeCapabilities([{ harness: "codex", models: ["gpt-5.6", "gpt-5.6"], efforts: ["low"] }])).toEqual([
      { harness: "codex", models: ["gpt-5.6"], efforts: ["low"] },
    ]);
  });

  it("announce stores the runner and what it can run", async () => {
    const res = (await call(server, agent, "openpost.workers.announce", {
      runner: { name: "smm-content", host: "laptop", version: "1.2", defaultExec: { harness: "claude", model: "sonnet" } },
      capabilities: [{ harness: "claude", models: ["opus", "sonnet"], efforts: ["low", "medium", "high"] }, { harness: "codex" }],
    })) as { worker: { runner: { name: string; defaultExec: unknown }; capabilities: Array<{ harness: string }> } };
    expect(res.worker.runner.name).toBe("smm-content");
    expect(res.worker.runner.defaultExec).toEqual({ harness: "claude", model: "sonnet", effort: null });
    expect(res.worker.capabilities.map((c) => c.harness)).toEqual(["claude", "codex"]);
    const me = (await call(server, agent, "openpost.workers.me")) as { worker: { runner: { host: string } } };
    expect(me.worker.runner.host).toBe("laptop");
    expect((await callError(server, agent, "openpost.workers.announce", { runner: { name: "x" }, capabilities: [{ harness: "Bad Key" }] })).status).toBe(400);
    const catalog = (await call(server, agent, "openpost.workers.catalog")) as { harnesses: Array<{ key: string }> };
    expect(catalog.harnesses.map((h) => h.key)).toEqual(["claude", "codex", "agy"]);
  });

  it("plan records the exec on the task and the log; revisions of the task inherit it; a new claim resets it", async () => {
    const task = await workflow.createTask(user, { projectId, type: "generate", title: "Post", accountIds: [accountId] });
    const ctx = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(ctx.task.id).toBe(task.id);
    expect(ctx.task.exec).toBeNull();

    await call(server, agent, "openpost.tasks.plan", {
      taskId: task.id,
      message: "Пишу пост",
      stages: [{ key: "write", title: "Текст" }],
      exec: { harness: "claude", model: "opus", effort: "high" },
    });
    expect((await workflow.getTask(user, task.id)).task.exec).toEqual({ harness: "claude", model: "opus", effort: "high" });

    const publication = (await call(server, agent, "openpost.content.publications.create", {
      taskId: task.id,
      name: "Winter",
      variants: [{ accountId, content: "Hello" }],
    })) as PublicationDTO;
    const variantId = publication.variants[0].id;
    const [first] = await workflow.listRevisions(user, variantId);
    expect(first.exec).toEqual({ harness: "claude", model: "opus", effort: "high" });

    // A fallback mid-task: progress with another exec is logged and used from then on.
    await call(server, agent, "openpost.tasks.progress", { taskId: task.id, message: "Лимит, перехожу на sonnet", exec: { harness: "claude", model: "sonnet" } });
    const log = await workflow.listTaskLog(user, task.id);
    expect(log.filter((e) => e.data?.exec).map((e) => (e.data!.exec as { model: string }).model)).toEqual(["opus", "sonnet"]);

    // An explicit exec on the revision wins over the task's.
    await call(server, agent, "openpost.content.variants.upsert", {
      variantId,
      taskId: task.id,
      content: "Hello 2",
      exec: { harness: "codex", model: "gpt-5.6", effort: "low" },
    });
    const revisions = await workflow.listRevisions(user, variantId);
    expect(revisions[1].exec).toEqual({ harness: "codex", model: "gpt-5.6", effort: "low" });

    // A human's revision has none.
    await workflow.addRevision(user, variantId, { content: "Human edit" });
    expect((await workflow.listRevisions(user, variantId)).at(-1)!.exec).toBeNull();

    await call(server, agent, "openpost.tasks.complete", { taskId: task.id }).catch(() => undefined);
  });

  it("a new claim starts a new attempt with nothing reported", async () => {
    const task = await workflow.createTask(user, { projectId, type: "generate", title: "Retry me", accountIds: [accountId] });
    expect(((await call(server, agent, "openpost.tasks.claim")) as TaskContext).task.id).toBe(task.id);
    await call(server, agent, "openpost.tasks.plan", { taskId: task.id, message: "go", stages: [{ key: "a", title: "A" }], exec: { model: "opus" } });
    await call(server, agent, "openpost.tasks.release", { taskId: task.id });
    const again = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(again.task.id).toBe(task.id);
    expect(again.task.exec).toBeNull();
    await call(server, agent, "openpost.tasks.release", { taskId: task.id });
    await workflow.cancelTask(user, task.id).catch(() => undefined);
  });

  it("rejects a malformed exec in plan", async () => {
    const task = await workflow.createTask(user, { projectId, type: "generate", title: "Post 2", accountIds: [accountId] });
    const ctx = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(ctx.task.id).toBe(task.id);
    const err = await callError(server, agent, "openpost.tasks.plan", {
      taskId: task.id,
      message: "x",
      stages: [{ key: "a", title: "A" }],
      exec: { effort: "turbo" },
    });
    expect(err.status).toBe(400);
  });
});
