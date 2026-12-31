import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { ProjectModel } from "../../models/Project.js";
import { ADMIN_KEY_CALLER, callerOfAgent } from "../../mcp/access.js";
import { OPENPOST_MCP_TOOLS } from "../../mcp/index.js";
import { resetServices } from "../../services/registry.js";
import type { AgentActor } from "../../services/workflow/contracts.js";
import { call, callError, installTestServices, serverWithTools } from "./helpers.js";

type Item = { id: string; [key: string]: unknown };
type List = { items: Item[]; total: number };

describe("OpenPost MCP config tools", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let services: ReturnType<typeof installTestServices>;
  let ownerA: number;
  let ownerB: number;
  let projectA1: string;
  let projectA2: string;
  let projectB: string;
  let agentA: IMcpCaller;
  let agentB: IMcpCaller;
  let restrictedA: IMcpCaller;
  let restrictedActor: AgentActor;

  const agentCaller = async (ownerId: number, allowedProjectIds: string[] = []) => {
    const { key } = await services.workerKeys.issue({ type: "user", userId: ownerId, isAdmin: false }, { name: "bot", allowedProjectIds });
    const actor = (await services.workerKeys.resolve(key))!;
    return { caller: callerOfAgent(actor), actor };
  };

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    services = installTestServices();
    server = serverWithTools();
    ownerA = await db.fixtures.user();
    ownerB = await db.fixtures.user();
    projectA1 = (await db.fixtures.project(ownerA, { name: "A1" })).id;
    projectA2 = (await db.fixtures.project(ownerA, { name: "A2" })).id;
    projectB = (await db.fixtures.project(ownerB, { name: "B" })).id;
    agentA = (await agentCaller(ownerA)).caller;
    agentB = (await agentCaller(ownerB)).caller;
    ({ caller: restrictedA, actor: restrictedActor } = await agentCaller(ownerA, [projectA1]));
  });
  afterAll(async () => {
    await db.close();
    resetServices();
  });
  beforeEach(() => {
    services.scheduler.reschedule.mockClear();
    services.scheduler.runNow.mockClear();
  });

  it("shows no verdict tool to a plain key or the admin key", async () => {
    for (const caller of [agentA, ADMIN_KEY_CALLER]) {
      const names: string[] = [];
      for (const tool of OPENPOST_MCP_TOOLS) if (await tool.access!(caller, { caller } as never)) names.push(tool.name.toLowerCase());
      expect(names.filter((name) => /approv|reject|loginlink|answer/.test(name))).toEqual([]);
    }
    expect(new Set(OPENPOST_MCP_TOOLS.map((tool) => tool.group))).toEqual(
      new Set([
        "openpost.projects",
        "openpost.accounts",
        "openpost.audiences",
        "openpost.topics",
        "openpost.postTypes",
        "openpost.chunks",
        "openpost.plans",
        "openpost.workers",
        // wave 2 (E)
        "openpost.tasks",
        "openpost.content",
        "openpost.review",
        "openpost.stats",
        "openpost.publish",
        "openpost.overview",
        "openpost.help",
        // video review (agent side: read notes, answer them; no add/reopen)
        "openpost.video",
        // the project's notes folder (ChatGPT's plans and thoughts)
        "openpost.notes",
        // conversations of ChatGPT with the project's agent
        "openpost.consult",
        // the browser sign-in of an agent that acts for its owner
        "openpost.browser",
      ]),
    );
    for (const tool of OPENPOST_MCP_TOOLS) {
      expect(tool.mode).toBe("user");
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toMatchObject({ type: "object" });
    }
  });

  it("refuses calls without a worker or admin caller", async () => {
    await expect(server.callTool("openpost.projects.list", {}, {})).rejects.toMatchObject({ status: 401 });
    const stranger: IMcpCaller = { kind: "user", isAdmin: false, user: { id: 5 } };
    expect((await callError(server, stranger, "openpost.projects.list")).status).toBe(401);
  });

  describe("projects", () => {
    it("each owner's agent sees only its owner's projects", async () => {
      const a = (await call(server, agentA, "openpost.projects.list")) as List;
      expect(a.items.map((p) => p.id)).toEqual([projectA1, projectA2]);
      const b = (await call(server, agentB, "openpost.projects.list")) as List;
      expect(b.items.map((p) => p.id)).toEqual([projectB]);
      const admin = (await call(server, ADMIN_KEY_CALLER, "openpost.projects.list")) as List;
      expect(admin.items.map((p) => p.id)).toEqual(expect.arrayContaining([projectA1, projectA2, projectB]));
    });

    it("get/update/delete of another owner's project are refused", async () => {
      expect((await callError(server, agentB, "openpost.projects.get", { id: projectA1 })).status).toBe(403);
      expect((await callError(server, agentB, "openpost.projects.update", { id: projectA1, name: "x" })).status).toBe(403);
      expect((await callError(server, agentB, "openpost.projects.delete", { id: projectA1, confirm: true })).status).toBe(403);
      expect((await ProjectModel.findByPk(projectA1))!.name).toBe("A1");
      expect((await callError(server, agentA, "openpost.projects.get", { id: "00000000-0000-0000-0000-000000000000" })).status).toBe(404);
    });

    it("create stamps the agent's owner; update; delete needs confirm", async () => {
      const created = (await call(server, agentA, "openpost.projects.create", {
        name: "New",
        agentPrompt: "Friendly tone",
        timezone: "Europe/Berlin",
        ownerId: ownerB, // not in the schema; ignored
      })) as Item;
      expect(created).toMatchObject({ name: "New", ownerId: ownerA, agentPrompt: "Friendly tone", timezone: "Europe/Berlin" });
      expect((await callError(server, agentA, "openpost.projects.update", { id: created.id, timezone: "Mars/Base" })).status).toBe(400);
      const updated = (await call(server, agentA, "openpost.projects.update", { id: created.id, description: "About" })) as Item;
      expect(updated.description).toBe("About");
      expect((await callError(server, agentA, "openpost.projects.delete", { id: created.id })).status).toBe(400);
      expect(await call(server, agentA, "openpost.projects.delete", { id: created.id, confirm: true })).toEqual({ deleted: true, id: created.id });
      expect(await ProjectModel.findByPk(created.id)).toBeNull();
    });

    it("a restricted key sees only its projects and cannot create new ones", async () => {
      const list = (await call(server, restrictedA, "openpost.projects.list")) as List;
      expect(list.items.map((p) => p.id)).toEqual([projectA1]);
      expect((await callError(server, restrictedA, "openpost.projects.get", { id: projectA2 })).status).toBe(403);
      expect((await callError(server, restrictedA, "openpost.projects.create", { name: "x" })).status).toBe(403);
      expect((await callError(server, restrictedA, "openpost.accounts.list", { projectId: projectA2 })).status).toBe(403);
    });
  });

  describe("accounts", () => {
    it("CRUD within own projects; never returns credentials", async () => {
      await AccountModel.create({ projectId: projectA1, name: "Legacy", socialNetwork: "telegram", credentials: { token: "SECRET-TOKEN" } } as never);
      const created = (await call(server, agentA, "openpost.accounts.create", {
        projectId: projectA1,
        name: "Dzen",
        socialNetwork: "dzen",
        category: "blog",
        url: "https://dzen.ru/x",
        postingDescription: "Long reads",
        cadence: "weekly",
      })) as Item;
      expect(created).toMatchObject({ projectId: projectA1, category: "blog", url: "https://dzen.ru/x", isActive: true });

      const list = (await call(server, agentA, "openpost.accounts.list", { projectId: projectA1 })) as List;
      const project = (await call(server, agentA, "openpost.projects.get", { id: projectA1 })) as { accounts: Item[] };
      const all = (await call(server, agentA, "openpost.accounts.list")) as List;
      for (const payload of [list, project, all, created]) {
        expect(JSON.stringify(payload)).not.toContain("credentials");
        expect(JSON.stringify(payload)).not.toContain("SECRET-TOKEN");
      }
      expect(list.items.length).toBe(2);

      const updated = (await call(server, agentA, "openpost.accounts.update", { id: created.id, isActive: false, cadence: null })) as Item;
      expect(updated).toMatchObject({ isActive: false, cadence: null });
      expect(JSON.stringify(updated)).not.toContain("credentials");
      expect((await callError(server, agentA, "openpost.accounts.update", { id: created.id, category: "nope" })).status).toBe(400);
    });

    it("isolates owners", async () => {
      const own = (await call(server, agentA, "openpost.accounts.create", { projectId: projectA1, name: "VK", socialNetwork: "vk" })) as Item;
      expect((await callError(server, agentB, "openpost.accounts.create", { projectId: projectA1, name: "x", socialNetwork: "vk" })).status).toBe(403);
      expect((await callError(server, agentB, "openpost.accounts.update", { id: own.id, name: "hijack" })).status).toBe(403);
      expect((await callError(server, agentB, "openpost.accounts.delete", { id: own.id })).status).toBe(403);
      const bList = (await call(server, agentB, "openpost.accounts.list")) as List;
      expect(bList.items.find((a) => a.id === own.id)).toBeUndefined();
      expect(await call(server, agentA, "openpost.accounts.delete", { id: own.id })).toEqual({ deleted: true, id: own.id });
    });
  });

  describe("topics", () => {
    it("CRUD and isolation", async () => {
      const topic = (await call(server, agentA, "openpost.topics.create", {
        projectId: projectA1,
        name: "Case study",
        prompt: "Tell a customer story",
        expectedOutput: "800 words",
        formats: ["article", "image"],
        color: "#ff0000",
      })) as Item;
      expect(topic).toMatchObject({ name: "Case study", formats: ["article", "image"], expectedOutput: "800 words" });
      expect((await callError(server, agentA, "openpost.topics.create", { projectId: projectA1, name: "x", formats: ["podcast"] })).status).toBe(400);
      expect((await callError(server, agentB, "openpost.topics.update", { id: topic.id, name: "x" })).status).toBe(403);
      const listB = (await call(server, agentB, "openpost.topics.list")) as List;
      expect(listB.items.find((t) => t.id === topic.id)).toBeUndefined();
      const updated = (await call(server, agentA, "openpost.topics.update", { id: topic.id, formats: ["text"] })) as Item;
      expect(updated.formats).toEqual(["text"]);
      expect(await call(server, agentA, "openpost.topics.delete", { id: topic.id })).toEqual({ deleted: true, id: topic.id });
    });
  });

  describe("plans", () => {
    it("create validates cron and references, then reschedules", async () => {
      const account = (await call(server, agentA, "openpost.accounts.create", { projectId: projectA1, name: "Blog", socialNetwork: "website", category: "blog" })) as Item;
      const topic = (await call(server, agentA, "openpost.topics.create", { projectId: projectA1, name: "Expert" })) as Item;
      const foreignAccount = (await call(server, agentB, "openpost.accounts.create", { projectId: projectB, name: "B", socialNetwork: "vk" })) as Item;
      const otherProjectTopic = (await call(server, agentA, "openpost.topics.create", { projectId: projectA2, name: "Other" })) as Item;

      const base = { projectId: projectA1, name: "Blog weekly", cron: "0 10 * * 1", brief: "Expert article" };
      expect((await callError(server, agentA, "openpost.plans.create", { ...base, cron: "every monday" })).status).toBe(400);
      expect((await callError(server, agentA, "openpost.plans.create", { ...base, accountIds: [foreignAccount.id] })).status).toBe(400);
      expect((await callError(server, agentA, "openpost.plans.create", { ...base, topicId: otherProjectTopic.id })).status).toBe(400);
      expect((await callError(server, agentB, "openpost.plans.create", base)).status).toBe(403);
      expect(services.scheduler.reschedule).not.toHaveBeenCalled();

      const plan = (await call(server, agentA, "openpost.plans.create", {
        ...base,
        accountIds: [account.id],
        topicId: topic.id,
        formats: ["article"],
      })) as Item & { nextRuns: string[] };
      expect(plan).toMatchObject({ projectId: projectA1, accountIds: [account.id], topicId: topic.id, isActive: true, formats: ["article"] });
      expect(plan.nextRuns).toHaveLength(3);
      expect(services.scheduler.reschedule).toHaveBeenCalledWith(plan.id);
      expect(services.scheduler.preview).toHaveBeenCalledWith("0 10 * * 1", "Europe/Moscow", 3);

      services.scheduler.reschedule.mockClear();
      const updated = (await call(server, agentA, "openpost.plans.update", { id: plan.id, cron: "30 9 * * *", isActive: false })) as Item;
      expect(updated).toMatchObject({ cron: "30 9 * * *", isActive: false });
      expect(services.scheduler.reschedule).toHaveBeenCalledWith(plan.id);
      expect((await callError(server, agentB, "openpost.plans.update", { id: plan.id, name: "x" })).status).toBe(403);

      expect(await call(server, agentA, "openpost.plans.runNow", { id: plan.id })).toMatchObject({ planId: plan.id, taskId: "00000000-0000-0000-0000-000000000000" });
      expect((await callError(server, agentB, "openpost.plans.runNow", { id: plan.id })).status).toBe(403);
      expect(services.scheduler.runNow).toHaveBeenCalledTimes(1);

      // Deleting an account drops it from the plans.
      await call(server, agentA, "openpost.accounts.delete", { id: account.id });
      expect((await ContentPlanModel.findByPk(plan.id))!.accountIds).toEqual([]);

      const listB = (await call(server, agentB, "openpost.plans.list")) as List;
      expect(listB.items.find((p) => p.id === plan.id)).toBeUndefined();
      expect(await call(server, agentA, "openpost.plans.delete", { id: plan.id })).toEqual({ deleted: true, id: plan.id });
    });
  });

  describe("workers", () => {
    it("me shows the worker and its projects", async () => {
      const me = (await call(server, restrictedA, "openpost.workers.me")) as {
        actor: { type: string; allowedProjectIds: string[] };
        projects: Item[];
        worker: Record<string, unknown>;
      };
      expect(me.actor).toMatchObject({ type: "agent", allowedProjectIds: [projectA1] });
      expect(me.projects.map((p) => p.id)).toEqual([projectA1]);
      expect(me.worker).not.toHaveProperty("keyHash");
    });

    it("list shows the owner's workers without key hashes", async () => {
      const a = (await call(server, agentA, "openpost.workers.list")) as List;
      expect(a.items.length).toBeGreaterThanOrEqual(2);
      expect(a.items.every((w) => w.ownerId === ownerA)).toBe(true);
      expect(JSON.stringify(a)).not.toContain("keyHash");
      expect((await callError(server, agentA, "openpost.workers.list", { ownerId: ownerB })).status).toBe(403);
    });

    it("issueKey: once, for the same owner, never wider than the issuer", async () => {
      const issued = (await call(server, restrictedA, "openpost.workers.issueKey", { name: "helper" })) as { key: string; worker: Item };
      expect(issued.key).toMatch(/^opw_/);
      expect(issued.worker).toMatchObject({ ownerId: ownerA, allowedProjectIds: [projectA1], status: "active" });
      expect(JSON.stringify(issued.worker)).not.toContain(issued.key);
      expect((await callError(server, restrictedA, "openpost.workers.issueKey", { name: "h", allowedProjectIds: [projectA2] })).status).toBe(403);
      expect((await callError(server, agentA, "openpost.workers.issueKey", { name: "h", ownerId: ownerB })).status).toBe(403);

      const helper = callerOfAgent((await services.workerKeys.resolve(issued.key))!);
      const list = (await call(server, helper, "openpost.projects.list")) as List;
      expect(list.items.map((p) => p.id)).toEqual([projectA1]);
      expect(restrictedActor.workerId).not.toBe(issued.worker.id);

      expect((await callError(server, ADMIN_KEY_CALLER, "openpost.workers.issueKey", { name: "h" })).status).toBe(400);
      const byAdmin = (await call(server, ADMIN_KEY_CALLER, "openpost.workers.issueKey", { name: "h", ownerId: ownerB })) as { worker: Item };
      expect(byAdmin.worker.ownerId).toBe(ownerB);
    });
  });
});
