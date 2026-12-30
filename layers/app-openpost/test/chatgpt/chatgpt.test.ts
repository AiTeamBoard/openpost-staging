import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import cookieParser from "cookie-parser";
import { DataTypes } from "sequelize";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isAllowedRedirect } from "../../chatgpt/oauth.js";
import { createChatgptRouter } from "../../chatgpt/router.js";
import { toolListFor } from "../../chatgpt/tools.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { OauthGrantModel } from "../../models/OauthGrant.js";
import { assertRemoteUrl, isPublicAddress, openRemoteFile } from "../../services/media/remoteFile.js";
import { resetServices } from "../../services/registry.js";
import { createTestDb } from "../db.js";
import { installTestServices } from "../mcp/helpers.js";

const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const VERIFIER = "v".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

describe("ChatGPT: OAuth and MCP", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: Server;
  let base: string;
  let userId: number;
  let mine: string;
  let mineToo: string;
  let foreign: string;
  let clientId: string;
  const savedPublicUrl = process.env.PUBLIC_URL;

  beforeAll(async () => {
    process.env.SECRET = "test-secret";
    process.env.JWT_SECRET = "test-jwt-secret";
    delete process.env.PUBLIC_URL;
    db = await createTestDb();
    db.sequelize.define("UserAP", {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      login: DataTypes.STRING,
    }, { tableName: "userap", timestamps: false });
    resetServices();
    installTestServices();
    userId = await db.fixtures.user();
    const other = await db.fixtures.user();
    mine = String((await db.fixtures.project(userId, { name: "<b>Кофе</b>" } as never)).id);
    mineToo = String((await db.fixtures.project(userId)).id);
    foreign = String((await db.fixtures.project(other)).id);

    const app = express();
    const appManager = { app, sequelize: db.sequelize };
    app.use(express.json(), express.urlencoded({ extended: true }), cookieParser());
    app.use((req, _res, next) => {
      (req as unknown as { appManager: unknown }).appManager = appManager;
      next();
    });
    app.use(createChatgptRouter(appManager as never));
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server?.close();
    await db.close();
    resetServices();
    if (savedPublicUrl !== undefined) process.env.PUBLIC_URL = savedPublicUrl;
  });

  const cookie = (id = userId) => `openpost_token=${jwt.sign({ userId: id }, "test-jwt-secret")}`;
  const register = (uris: unknown) =>
    fetch(`${base}/oauth/register`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: uris }),
    });
  const authorizeUrl = (extra: Record<string, string> = {}) =>
    `${base}/oauth/authorize?${new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: "S256",
      state: "s-1", resource: `${base}/chatgpt/mcp`, ...extra,
    })}`;
  const consent = async () => {
    const page = await (await fetch(authorizeUrl(), { headers: { cookie: cookie() } })).text();
    return { page, request: /name="request" value="([^"]+)"/.exec(page)![1]! };
  };
  const submit = (fields: string[][], id = userId) =>
    fetch(`${base}/oauth/authorize`, { method: "POST", redirect: "manual", headers: { cookie: cookie(id) }, body: new URLSearchParams(fields) });
  const token = async (fields: Record<string, string>) => {
    const res = await fetch(`${base}/oauth/token`, { method: "POST", body: new URLSearchParams({ client_id: clientId, ...fields }) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const codeFor = async (scope: string[][]) => {
    const res = await submit([["request", (await consent()).request], ["decision", "allow"], ...scope]);
    expect(res.status).toBe(303);
    return new URL(res.headers.get("location")!);
  };
  const exchange = (code: string, extra: Record<string, string> = {}) =>
    token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...extra });
  const connect = async (scope: string[][] = [["scope", "selected"], ["projects", mine]]) =>
    (await exchange((await codeFor(scope)).searchParams.get("code")!)).body;
  const post = (access: string | null, body: unknown) =>
    fetch(`${base}/chatgpt/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(access ? { authorization: `Bearer ${access}` } : {}) },
      body: JSON.stringify(body),
    });
  const rpc = async (access: string, method: string, params: unknown = {}) =>
    ((await (await post(access, { jsonrpc: "2.0", id: 1, method, params })).json()) as any);

  beforeEach(async () => {
    clientId = ((await (await register([REDIRECT])).json()) as any).client_id;
  });

  it("points an unauthorized client at the metadata", async () => {
    const res = await post(null, { jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(res.status).toBe(401);
    const url = /resource_metadata="([^"]+)"/.exec(res.headers.get("www-authenticate")!)![1]!;
    const resource = (await (await fetch(url)).json()) as any;
    expect(resource.resource).toBe(`${base}/chatgpt/mcp`);
    const meta = (await (await fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json()) as any;
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
    expect(meta.issuer).toBe(base);
  });

  it("registers only ChatGPT callbacks", async () => {
    expect((await register([REDIRECT])).status).toBe(201);
    expect(isAllowedRedirect("https://chatgpt.com/connector/oauth/abc_1-2")).toBe(true);
    for (const bad of [
      "https://evil.example/cb", "https://chatgpt.com.evil.example/connector/oauth/a", "http://chatgpt.com/connector/oauth/a",
      "https://chatgpt.com/connector/oauth/../../g/x", "https://chatgpt.com/other", "https://u@chatgpt.com/connector/oauth/a",
    ]) expect((await register([bad])).status).toBe(400);
    expect((await register([REDIRECT, "https://evil.example/cb"])).status).toBe(400);
  });

  it("never redirects for an unknown client or address, asks to sign in, requires PKCE", async () => {
    const get = (extra: Record<string, string>, headers = {}) => fetch(authorizeUrl(extra), { redirect: "manual", headers });
    expect((await get({ client_id: "forged.x" })).status).toBe(400);
    expect((await get({ redirect_uri: "https://chatgpt.com/connector/oauth/other" })).status).toBe(400);
    expect((await get({})).headers.get("location")).toMatch(/^\/login\?next=%2Foauth%2Fauthorize/);
    const plain = new URL((await get({ code_challenge_method: "plain" }, { cookie: cookie() })).headers.get("location")!);
    expect(plain.searchParams.get("error")).toBe("invalid_request");
    expect(plain.searchParams.get("state")).toBe("s-1");
    const target = new URL((await get({ resource: "https://other.example/mcp" }, { cookie: cookie() })).headers.get("location")!);
    expect(target.searchParams.get("error")).toBe("invalid_target");
  });

  it("consent lists own projects, escaped, and refuses foreign, empty or someone else's form", async () => {
    const { page, request } = await consent();
    expect(page).toContain("&lt;b&gt;Кофе&lt;/b&gt;");
    expect(page).not.toContain(foreign);
    const allow = [["request", request], ["decision", "allow"], ["scope", "selected"]];
    expect((await submit(allow)).status).toBe(400);
    expect((await submit([...allow, ["projects", foreign]])).status).toBe(400);
    expect((await submit([...allow, ["projects", mine]], userId + 1)).status).toBe(400);
    const denied = new URL((await submit([["request", request], ["decision", "deny"]])).headers.get("location")!);
    expect(denied.searchParams.get("error")).toBe("access_denied");
  });

  it("the connection is its own agent limited to the chosen projects", async () => {
    const back = await codeFor([["scope", "selected"], ["projects", mine]]);
    expect(back.searchParams.get("state")).toBe("s-1");
    expect(back.searchParams.get("iss")).toBe(base);
    const { status, body } = await exchange(back.searchParams.get("code")!);
    expect(status).toBe(200);

    const init = await rpc(body.access_token, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect((await post(body.access_token, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await rpc(body.access_token, "tools/list")).result.tools).toHaveLength(toolListFor(false).length);

    const list = await rpc(body.access_token, "tools/call", { name: "projects_list", arguments: {} });
    expect(JSON.parse(list.result.content[0].text).items.map((item: any) => item.id)).toEqual([mine]);
    const closed = await rpc(body.access_token, "tools/call", { name: "projects_get", arguments: { id: mineToo } });
    expect(closed.result.isError).toBe(true);
    for (const name of ["workers_issueKey", "tasks_claim", "openpost.projects.delete", "notes_delete", "notes_restore", "consult_next", "consult_reply", "publish_manual"]) {
      expect((await rpc(body.access_token, "tools/call", { name })).error.code).toBe(-32602);
    }
    const note = await rpc(body.access_token, "tools/call", { name: "notes_write", arguments: { projectId: mine, path: "plan.md", content: "# План" } });
    expect(JSON.parse(note.result.content[0].text)).toMatchObject({ path: "chatgpt/plan.md", version: 1 });
    const foreignNote = await rpc(body.access_token, "tools/call", { name: "notes_write", arguments: { projectId: mineToo, path: "a.md", content: "x" } });
    expect(foreignNote.result.isError).toBe(true);
    const snapshot = await rpc(body.access_token, "tools/call", { name: "projects_snapshot", arguments: { id: mine } });
    expect(JSON.parse(snapshot.result.content[0].text).notes.latest[0].path).toBe("chatgpt/plan.md");
    const consult = await rpc(body.access_token, "tools/call", { name: "consult_ask", arguments: { projectId: mine, message: "Что в работе?", waitSeconds: 0 } });
    expect(JSON.parse(consult.result.content[0].text).thread).toMatchObject({ state: "worker_offline", projectId: mine });
    const all = await connect([["scope", "all"]]);
    const everything = await rpc(all.access_token, "tools/call", { name: "projects_list" });
    expect(JSON.parse(everything.result.content[0].text).items.map((item: any) => item.id).sort()).toEqual([mine, mineToo].sort());
  });

  it("the box on the consent screen gives the connection the owner's tools, and nothing else does", async () => {
    const plain = await connect();
    const listed = async (access: string) => ((await rpc(access, "tools/list")).result.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(await listed(plain.access_token)).not.toContain("review_approve");
    const refused = await rpc(plain.access_token, "tools/call", { name: "browser_loginLink" });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toContain("от моего имени");

    const trusted = await connect([["scope", "selected"], ["projects", mine], ["actsForOwner", "on"]]);
    expect(await listed(trusted.access_token)).toEqual(expect.arrayContaining(["review_approve", "review_requestChanges", "browser_loginLink"]));
    const init = await rpc(trusted.access_token, "initialize");
    expect(init.result.instructions).toContain("act in their name");
    const link = await rpc(trusted.access_token, "tools/call", { name: "browser_loginLink" });
    expect(JSON.parse(link.result.content[0].text).url).toContain(`${base}/auth/agent?code=`);
  });

  it("an agent's own sign-in cannot connect another application", async () => {
    await connect([["scope", "all"], ["actsForOwner", "on"]]);
    const worker = (await AgentWorkerModel.findOne({ where: { actsForOwner: true }, order: [["createdAt", "DESC"]] }))!;
    const session = `openpost_token=${jwt.sign({ userId, agent: String(worker.id) }, "test-jwt-secret")}`;
    const res = await fetch(authorizeUrl(), { headers: { cookie: session }, redirect: "manual" });
    expect(res.status).toBe(403);
  });

  it("a code needs its verifier and works once; a replay ends the connection", async () => {
    const code = (await codeFor([["scope", "all"]])).searchParams.get("code")!;
    expect((await exchange(code, { code_verifier: "w".repeat(64) })).status).toBe(400);
    const first = await exchange(code);
    expect(first.status).toBe(200);
    expect((await exchange(code)).status).toBe(400);
    expect((await post(first.body.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });

  it("rotates refresh tokens, forgives a quick retry, ends the connection on a late reuse", async () => {
    const first = await connect();
    const use = (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token });
    const second = await use(first.refresh_token);
    expect(second.status).toBe(200);
    expect((await post(first.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    const retried = await use(first.refresh_token);
    expect(retried.status).toBe(200);
    const third = await use(retried.body.refresh_token);
    expect(third.status).toBe(200);
    await OauthGrantModel.update({ refreshedAt: new Date(Date.now() - 3600_000) }, { where: {} });
    expect((await use(retried.body.refresh_token)).status).toBe(400);
    expect((await post(third.body.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });

  it("pausing or revoking the agent stops ChatGPT at once", async () => {
    const tokens = await connect();
    const ping = async () => (await post(tokens.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status;
    const worker = (await AgentWorkerModel.findOne({ order: [["id", "DESC"]] }))!;
    expect(await ping()).toBe(200);
    await worker.update({ status: "paused" });
    expect(await ping()).toBe(403);
    await worker.update({ status: "revoked" });
    expect(await ping()).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status).toBe(400);
  });

  it("an expired access token is refused", async () => {
    const tokens = await connect();
    await OauthGrantModel.update({ accessExpiresAt: new Date(Date.now() - 1000) }, { where: {} });
    expect((await post(tokens.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
  });

  it("tool list: safe names, hints, file input", () => {
    const all = toolListFor(true);
    for (const tool of all) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(tool.annotations.readOnlyHint).toBe(/_(list|get|readiness|history|snapshot)$/.test(tool.name) || tool.name.startsWith("consult_"));
    }
    const media = all.find((tool) => tool.name === "content_media_import")!;
    expect(media._meta).toMatchObject({ "openai/fileParams": ["file"] });
  });
});

describe("remote files", () => {
  it("refuses our own network", async () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "2002:7f00:1::", "x"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress("1.1.1.1")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
    for (const url of ["http://example.com/a.png", "https://127.0.0.1/a", "https://[::1]/a", "https://2130706433/a", "https://example.com:8443/a", "https://u:p@example.com/a", "file:///etc/passwd"]) {
      expect(() => assertRemoteUrl(url), url).toThrow();
    }
    await expect(openRemoteFile("https://localhost/a.png")).rejects.toThrow("Could not download");
  });
});
