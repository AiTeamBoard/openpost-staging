import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentMcpRouter } from "../../chatgpt/agentRouter.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { resetServices } from "../../services/registry.js";
import { createTestDb } from "../db.js";
import { installTestServices } from "../mcp/helpers.js";

describe("/agent/mcp: standard MCP for worker keys", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: Server;
  let base: string;
  let project: string;
  let fullKey: string;
  let consultKey: string;

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    const { workerKeys } = installTestServices();
    const owner = await db.fixtures.user();
    project = (await db.fixtures.project(owner)).id;
    const asOwner = { type: "user" as const, userId: owner, isAdmin: false };
    fullKey = (await workerKeys.issue(asOwner, { name: "Claude Code" })).key;
    consultKey = (await workerKeys.issue(asOwner, { name: "Раннер бесед", scope: "consult" })).key;
    const app = express();
    app.use(createAgentMcpRouter({ app } as never));
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/agent/mcp`;
  });
  afterAll(async () => {
    server?.close();
    await db.close();
    resetServices();
  });

  const post = (key: string | null, body: unknown, query = "") =>
    fetch(`${base}${query}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(body),
    });
  const rpc = async (key: string, method: string, params: unknown = {}) => (await (await post(key, { jsonrpc: "2.0", id: 1, method, params })).json()) as any;

  it("a full key gets every tool, named for MCP clients", async () => {
    const init = await rpc(fullKey, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.result.serverInfo.name).toBe("openpost");
    const names = (await rpc(fullKey, "tools/list")).result.tools.map((tool: any) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["projects_snapshot", "tasks_create", "tasks_claim", "notes_write", "publish_manual"]));
    for (const name of names) expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    const snapshot = await rpc(fullKey, "tools/call", { name: "projects_snapshot", arguments: { id: project } });
    expect(JSON.parse(snapshot.result.content[0].text).project.id).toBe(project);
  });

  it("a consult key sees and calls only reading and conversations; its instructions carry the rule", async () => {
    const init = await rpc(consultKey, "initialize");
    expect(init.result.instructions).toMatch(/Do NOT change anything/);
    const names = (await rpc(consultKey, "tools/list")).result.tools.map((tool: any) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["projects_snapshot", "consult_next", "consult_reply", "notes_get"]));
    for (const forbidden of ["tasks_create", "notes_write", "content_variants_upsert", "projects_update", "tasks_claim", "consult_ask", "publish_manual"]) {
      expect(names).not.toContain(forbidden);
      expect((await rpc(consultKey, "tools/call", { name: forbidden, arguments: {} })).error.code).toBe(-32602);
    }
  });

  it("no key, a key in the URL or a paused key: 401", async () => {
    expect((await post(null, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await post(null, { jsonrpc: "2.0", id: 1, method: "ping" }, `?key=${fullKey}`)).status).toBe(401);
    expect((await post("opw_wrong", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    await AgentWorkerModel.update({ status: "paused" }, { where: { name: "Claude Code" } });
    expect((await post(fullKey, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });
});
