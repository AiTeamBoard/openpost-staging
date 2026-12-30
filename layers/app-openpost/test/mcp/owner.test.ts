import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import cookieParser from "cookie-parser";
import express from "express";
import { DataTypes } from "sequelize";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callerOfAgent } from "../../mcp/access.js";
import { OWNER_TOOL_NAMES } from "../../mcp/tools/owner.js";
import { AccountModel } from "../../models/Account.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { createAgentLoginRouter } from "../../routes/agentLogin.js";
import { resolveActorFromRequest } from "../../services/actorFromRequest.js";
import { createLoginCode, LOGIN_CODE_TTL_MS, takeLoginCode } from "../../services/agentLogin.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { UserActor, WorkflowService } from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { createTestDb } from "../db.js";
import { call, callError, serverWithTools } from "./helpers.js";

/** «Действует от моего имени»: verdicts over MCP and the browser sign-in of an agent its owner lets speak for them. */
describe("an agent that acts for its owner", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let workflow: WorkflowService;
  let http: Server;
  let base: string;
  let owner: UserActor;
  let projectId: string;
  let otherProjectId: string;
  let accountId: string;
  const workerKeys = createWorkerKeys();

  beforeAll(async () => {
    process.env.JWT_SECRET = "test-jwt-secret";
    db = await createTestDb();
    db.sequelize.define("UserAP", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      login: DataTypes.STRING,
    }, { tableName: "userap", timestamps: false });
    const access = createProjectAccess();
    workflow = createWorkflowService({ access });
    resetServices();
    setServices({ access, workflow, workerKeys, videoNotes: { list: async () => [] } as never });
    server = serverWithTools();

    // The owner is an administrator: the agent must still stay inside its own projects.
    const userId = await db.fixtures.user({ isAdmin: true });
    owner = { type: "user", userId, isAdmin: true };
    projectId = String((await db.fixtures.project(userId)).id);
    otherProjectId = String((await db.fixtures.project(userId)).id);
    accountId = await account(projectId);

    const app = express();
    app.use(cookieParser());
    app.use((req, _res, next) => {
      (req as unknown as { appManager: unknown }).appManager = { sequelize: db.sequelize };
      next();
    });
    app.use(createAgentLoginRouter());
    app.get("/whoami", async (req, res) => void res.json(await resolveActorFromRequest(req)));
    http = app.listen(0);
    await new Promise((resolve) => http.once("listening", resolve));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    http?.close();
    await db.close();
    resetServices();
  });

  const account = async (project: string) =>
    String((await AccountModel.create({ projectId: project, name: "Telegram", socialNetwork: "telegram", category: "social", credentials: {} })).id);

  /** A variant waiting for review. */
  async function pending(project = projectId, target = accountId) {
    const publication = await workflow.createPublication(owner, {
      projectId: project,
      name: `Пост ${randomUUID()}`,
      variants: [{ accountId: target, revision: { content: "Текст" } }],
    });
    const variant = publication.variants[0]!;
    await workflow.submitForReview(owner, variant.id);
    return { variantId: variant.id, revisionId: (await PostVariantModel.findByPk(variant.id))!.currentRevisionId! };
  }

  async function agent(acts: boolean, allowed: string[] = [projectId]) {
    const { workerId, key } = await workerKeys.issue(owner, { name: "ChatGPT", allowedProjectIds: allowed });
    if (acts) await AgentWorkerModel.update({ actsForOwner: true }, { where: { id: workerId } });
    const actor = (await workerKeys.resolve(key))!;
    return { workerId, key, caller: callerOfAgent(actor) };
  }

  const listed = async (caller: IMcpCaller) => {
    const names: string[] = [];
    for (const tool of (await import("../../mcp/index.js")).OPENPOST_MCP_TOOLS) {
      if (await tool.access!(caller, { caller } as never)) names.push(tool.name);
    }
    return names.filter((name) => OWNER_TOOL_NAMES.has(name));
  };

  const linkOf = async (caller: IMcpCaller, params: Record<string, unknown> = {}) => {
    const link = (await call(server, caller, "openpost.browser.loginLink", params)) as { url: string };
    const url = new URL(link.url, base);
    return `${base}${url.pathname}${url.search}`;
  };

  const whoami = async (cookie: string) => (await (await fetch(`${base}/whoami`, { headers: { cookie } })).json()) as UserActor | null;

  it("without the permission the agent neither sees nor calls anything of the owner's", async () => {
    const { caller } = await agent(false);
    expect(await listed(caller)).toEqual([]);
    const { variantId, revisionId } = await pending();
    for (const [name, params] of [
      ["openpost.review.approve", { variantId, revisionId }],
      ["openpost.browser.loginLink", {}],
    ] as const) {
      expect(await callError(server, caller, name, params)).toBeInstanceOf(Error);
    }
    expect((await PostVariantModel.findByPk(variantId))!.status).toBe("pending_review");
  });

  it("with it approves as the owner, and the journal says through which agent", async () => {
    const { caller, workerId } = await agent(true);
    expect((await listed(caller)).sort()).toEqual([...OWNER_TOOL_NAMES].sort());
    const { variantId, revisionId } = await pending();
    await call(server, caller, "openpost.review.approve", { variantId, revisionId, comment: "ок" });

    const variant = (await PostVariantModel.findByPk(variantId))!;
    expect(variant.approvedByUserId).toBe(owner.userId);
    const event = await ReviewEventModel.findOne({ where: { variantId, action: "approved" } });
    expect(event).toMatchObject({ actorType: "user", userId: owner.userId });
    expect(event!.data).toMatchObject({ delegateWorkerId: workerId });

    await call(server, caller, "openpost.review.revokeApproval", { variantId });
    await call(server, caller, "openpost.review.requestChanges", { variantId, comment: "короче" });
    expect((await PostVariantModel.findByPk(variantId))!.status).toBe("changes_requested");
    const second = await pending();
    await call(server, caller, "openpost.review.reject", { variantId: second.variantId });
    expect((await PostVariantModel.findByPk(second.variantId))!.status).toBe("rejected");
  });

  it("rejects a stale approval and a clip without video even when acting for the owner", async () => {
    const { caller } = await agent(true);
    const { variantId, revisionId } = await pending();
    const clip = await workflow.setVariantFormat(owner, variantId, "short");
    const approve = (id: string) => callError(server, caller, "openpost.review.approve", { variantId, revisionId: id });
    expect((await approve(revisionId)).message).toMatch(/^CONFLICT:/);
    expect((await approve(clip.currentRevisionId!)).message).toMatch(/^VALIDATION:/);
    expect(await PostVariantModel.findByPk(variantId)).toMatchObject({ status: "pending_review", approvedRevisionId: null });
  });

  it("approves only the version that was shown", async () => {
    const { caller } = await agent(true);
    const { variantId } = await pending();
    const error = await callError(server, caller, "openpost.review.approve", { variantId, revisionId: randomUUID() });
    expect(error.message).toMatch(/^CONFLICT:/);
  });

  it("stays inside the agent's projects even when the owner is an administrator", async () => {
    const { caller } = await agent(true);
    const foreign = await pending(otherProjectId, await account(otherProjectId));
    const error = await callError(server, caller, "openpost.review.approve", { ...foreign });
    expect(error.message).toMatch(/^NOT_FOUND:/);
  });

  it("cannot pass the permission on to a key it issues", async () => {
    const { caller } = await agent(true);
    const issued = (await call(server, caller, "openpost.workers.issueKey", { name: "helper" })) as { worker: { id: string; actsForOwner: boolean } };
    expect(issued.worker.actsForOwner).toBe(false);
  });

  it("signs a browser in once, as the owner within the agent's projects", async () => {
    const { caller, workerId } = await agent(true);
    const url = await linkOf(caller, { next: "/agents" });
    // A link checker's HEAD leaves the code for the browser.
    expect((await fetch(url, { method: "HEAD" })).status).toBe(204);
    const res = await fetch(url, { redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/agents");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(await whoami(cookie.split(";")[0]!)).toEqual({
      type: "user", userId: owner.userId, isAdmin: false, via: "delegate", delegate: { workerId, allowedProjectIds: [projectId] },
    });
    expect((await fetch(url, { redirect: "manual" })).status).toBe(400);
  });

  it("ends the browser session when the agent is paused, revoked or loses the permission", async () => {
    for (const change of [{ status: "paused" }, { status: "revoked" }, { actsForOwner: false }]) {
      const { caller, workerId } = await agent(true);
      const res = await fetch(await linkOf(caller), { redirect: "manual" });
      const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
      expect(await whoami(cookie)).not.toBeNull();
      await AgentWorkerModel.update(change as never, { where: { id: workerId } });
      expect(await whoami(cookie), JSON.stringify(change)).toBeNull();
    }
  });

  it("drops a link that was not used in time, and refuses another site as the next page", async () => {
    const now = Date.now();
    const { code } = createLoginCode("w", null, now);
    expect(takeLoginCode(code, now + LOGIN_CODE_TTL_MS)).toBeNull();
    const { caller } = await agent(true);
    for (const next of ["https://evil.example/", "//evil.example"]) {
      expect((await callError(server, caller, "openpost.browser.loginLink", { next })).message).toMatch(/^VALIDATION:/);
    }
  });
});
