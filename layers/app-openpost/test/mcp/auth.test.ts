import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import { DataTypes } from "sequelize";
import { McpServer } from "@nodeknit/app-mcp";
import type { Request } from "express";
import { createTestDb } from "../db.js";
import { installMcp } from "../../mcp/install.js";
import { headerOnlyGuard } from "../../mcp/callers.js";
import { OPENPOST_MCP_TOOLS } from "../../mcp/index.js";
import { resolveActorFromRequest } from "../../services/actorFromRequest.js";
import { resetServices } from "../../services/registry.js";
import { installTestServices } from "./helpers.js";

const ADMIN_KEY = "test-admin-key-0123456789";

describe("MCP auth: header-only keys", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: Server;
  let base: string;
  let ownerId: number;
  let adminUserId: number;
  let workerKey: string;
  let workerId: number;
  let projectId: number;

  beforeAll(async () => {
    process.env.MCP_ENABLED = "true";
    process.env.MCP_ADMIN_KEY = ADMIN_KEY;
    process.env.JWT_SECRET = "test-jwt-secret";
    db = await createTestDb();
    // Stand-in for adminizer's UserAP (AuthService reads it from req.appManager.sequelize.models).
    db.sequelize.define(
      "UserAP",
      {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        login: DataTypes.STRING,
        isAdministrator: { type: DataTypes.BOOLEAN, field: "is_administrator" },
      },
      { tableName: "userap", timestamps: false },
    );
    resetServices();
    const { workerKeys } = installTestServices();
    ownerId = await db.fixtures.user();
    adminUserId = await db.fixtures.user({ isAdmin: true });
    projectId = (await db.fixtures.project(ownerId)).id;
    ({ key: workerKey, workerId } = await workerKeys.issue({ type: "user", userId: ownerId, isAdmin: false }, { name: "bot" }));

    // A real express app wired like AppManager + AppMCP: body parser, req.appManager, then app-mcp's
    // /mcp middleware — and installMcp afterwards, as AppOpenPost.mount() runs after app-mcp.
    const app = express();
    const mcp = new McpServer();
    for (const tool of OPENPOST_MCP_TOOLS) mcp.register(tool);
    const appManager = {
      app,
      sequelize: db.sequelize,
      appStorage: { get: (id: string) => (id === "app-mcp" ? { appInstance: { server: mcp } } : undefined) },
    };
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { appManager: unknown }).appManager = appManager;
      next();
    });
    app.use(mcp.middleware("/mcp", appManager as never));
    const mcpLayer = (app as unknown as { _router: { stack: Array<{ handle: unknown }> } })._router.stack.at(-1)!.handle;
    app.get("/other", (req, res) => res.json({ ok: true, query: req.query }));
    expect(installMcp(appManager as never)).toBe(true);
    const handles = (app as unknown as { _router: { stack: Array<{ handle: unknown }> } })._router.stack.map((l) => l.handle);
    // The guard sits in front of app-mcp's middleware although it was installed after it.
    expect(handles.indexOf(headerOnlyGuard)).toBeGreaterThanOrEqual(0);
    expect(handles.indexOf(headerOnlyGuard)).toBeLessThan(handles.indexOf(mcpLayer));

    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server?.close();
    await db.close();
    resetServices();
  });

  const me = (init: RequestInit = {}, query = "") =>
    fetch(`${base}/mcp/call/openpost.workers.me${query}`, {
      method: "POST",
      ...init,
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      body: "{}",
    });

  it("rejects a key in the query string with 401 and points to the Authorization header", async () => {
    for (const query of [`?mcp_key=${ADMIN_KEY}`, `?mcp_key=${workerKey}`, `?key=${workerKey}`, `?token=${workerKey}`]) {
      const res = await me({}, query);
      expect(res.status).toBe(401);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("Authorization: Bearer");
    }
    // Catalogue too, and even with a valid header alongside.
    expect((await fetch(`${base}/mcp?mcp_key=${ADMIN_KEY}`)).status).toBe(401);
    expect((await me({ headers: { authorization: `Bearer ${workerKey}` } }, `?mcp_key=${workerKey}`)).status).toBe(401);
  });

  it("leaves other routes alone", async () => {
    const res = await fetch(`${base}/other?key=abc`);
    expect(res.status).toBe(200);
  });

  it("accepts a worker key as Authorization: Bearer", async () => {
    const res = await me({ headers: { authorization: `Bearer ${workerKey}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { actor: { type: string; workerId: number }; projects: Array<{ id: number }> } };
    expect(body.result.actor).toMatchObject({ type: "agent", workerId });
    expect(body.result.projects.map((p) => p.id)).toEqual([projectId]);
  });

  it("accepts a worker key as X-Mcp-Key (compatibility)", async () => {
    const res = await me({ headers: { "x-mcp-key": workerKey } });
    expect(res.status).toBe(200);
  });

  it("accepts MCP_ADMIN_KEY as Bearer and as X-Mcp-Key", async () => {
    for (const headers of [{ authorization: `Bearer ${ADMIN_KEY}` }, { "x-mcp-key": ADMIN_KEY }] as Array<Record<string, string>>) {
      const res = await me({ headers });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { actor: { type: string }; allProjects: boolean } };
      expect(body.result.actor.type).toBe("system");
      expect(body.result.allProjects).toBe(true);
    }
  });

  it("401 without a key or with a wrong/paused key", async () => {
    expect((await me()).status).toBe(401);
    expect((await me({ headers: { authorization: `Bearer opw_${"x".repeat(43)}` } })).status).toBe(401);
    expect((await me({ headers: { authorization: "Bearer wrong-admin-key" } })).status).toBe(401);
  });

  it("GET /mcp lists the OpenPost groups for a Bearer worker key", async () => {
    const res = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${workerKey}` } });
    const body = (await res.json()) as { groups: Array<{ name: string }>; info: { auth: { status: string } } };
    expect(body.info.auth.status).toBe("authenticated");
    expect(body.groups.map((g) => g.name)).toEqual(
      expect.arrayContaining(["openpost.projects", "openpost.accounts", "openpost.topics", "openpost.plans", "openpost.workers"]),
    );
  });

  describe("resolveActorFromRequest", () => {
    const reqOf = (headers: Record<string, string>, url = "/media/1") =>
      ({ headers, url, originalUrl: url, query: {}, appManager: { sequelize: db.sequelize } }) as unknown as Request;

    it("worker key in Authorization: Bearer or X-Mcp-Key → AgentActor", async () => {
      expect(await resolveActorFromRequest(reqOf({ authorization: `Bearer ${workerKey}` }))).toMatchObject({ type: "agent", workerId, ownerId });
      expect(await resolveActorFromRequest(reqOf({ "x-mcp-key": workerKey }))).toMatchObject({ type: "agent", workerId });
    });

    it("a key in the query string is ignored", async () => {
      for (const name of ["mcp_key", "key", "token"]) {
        const req = reqOf({}, `/media/1?${name}=${workerKey}`);
        (req as unknown as { query: Record<string, string> }).query = { [name]: workerKey };
        expect(await resolveActorFromRequest(req)).toBeNull();
      }
    });

    it("an unknown worker key does not fall back to the session", async () => {
      const token = jwt.sign({ userId: ownerId }, "test-jwt-secret");
      const req = reqOf({ "x-mcp-key": `opw_${"y".repeat(43)}` });
      (req as unknown as { cookies: Record<string, string> }).cookies = { openpost_token: token };
      expect(await resolveActorFromRequest(req)).toBeNull();
    });

    it("JWT (Bearer or cookie) → UserActor with the admin flag", async () => {
      const userToken = jwt.sign({ userId: ownerId }, "test-jwt-secret");
      expect(await resolveActorFromRequest(reqOf({ authorization: `Bearer ${userToken}` }))).toEqual({
        type: "user",
        userId: ownerId,
        isAdmin: false,
      });
      const adminToken = jwt.sign({ userId: adminUserId }, "test-jwt-secret");
      const req = reqOf({});
      (req as unknown as { cookies: Record<string, string> }).cookies = { openpost_token: adminToken };
      expect(await resolveActorFromRequest(req)).toEqual({ type: "user", userId: adminUserId, isAdmin: true });
      expect(await resolveActorFromRequest(reqOf({}))).toBeNull();
    });
  });
});
