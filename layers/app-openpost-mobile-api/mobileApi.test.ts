/**
 * The mobile app's connection API against the real app in a child process (tests/e2e/harness.ts):
 * password sign-in with the PoW captcha and the attempt limit, the device token on GraphQL v2, the live
 * stream and media, sign-out and a password change → 401, other people's projects stay hidden, one-time
 * pairing codes from the web (cookie only), signed media links (Range, expiry, one file), CORS for bearer
 * requests only, and no MCP with a device token.
 *
 * Skip with E2E=0 (boots in ~10 s).
 */
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import Puzzle from "crypto-puzzle";
import { Sequelize } from "sequelize";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootApp, type App } from "../../tests/e2e/harness.js";
import { hashPassword } from "../app-openpost/services/AuthService.js";

const ENABLED = process.env.E2E !== "0";
const SIGNED_TTL = 3;
const MCP_ADMIN_KEY = `mobile-test-admin-${Math.random().toString(36).slice(2)}`;

// 1×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

type Envelope<T = any> = { result?: T; error?: { code: string; message: string; retryable: boolean } };

let app: App;
let db: Sequelize;

async function api<T = any>(
  method: string,
  route: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Envelope<T>; headers: Headers }> {
  const res = await fetch(`${app.base}/api/mobile${route}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Envelope<T>, headers: res.headers };
}

async function solveCaptcha(): Promise<string> {
  const { body } = await api<{ task: number[] | null }>("GET", "/auth/challenge");
  if (!body.result?.task) return "";
  return Puzzle.solve(Uint8Array.from(body.result.task) as never);
}

async function signIn(login: string, password: string, device = { name: "Pixel 8", platform: "android" }) {
  const captchaSolution = await solveCaptcha();
  return api("POST", "/auth/login", { body: { login, password, captchaSolution, device } });
}

async function tokenOf(login: string, password: string): Promise<string> {
  const res = await signIn(login, password);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result.token as string;
}

async function gql(token: string, query: string, variables: Record<string, unknown> = {}) {
  const res = await fetch(`${app.base}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  return { status: res.status, body: (await res.json()) as { data?: any; errors?: Array<{ extensions?: { code?: string } }> } };
}

/** As the web does it: the signed-in admin's cookie. */
async function web(method: string, route: string, opts: { body?: unknown; cookie?: boolean; token?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${app.base}/api/mobile/web${route}`, {
    method,
    headers: {
      ...(opts.cookie === false ? {} : { Cookie: app.cookie }),
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Envelope, headers: res.headers };
}

async function upload(token: string, projectId: string, name = "dot.png"): Promise<string> {
  const res = await fetch(`${app.base}/api/media/upload?projectId=${projectId}&name=${name}`, {
    method: "POST",
    headers: { "Content-Type": "image/png", Authorization: `Bearer ${token}` },
    body: PNG,
  });
  expect(res.status).toBe(201);
  return String(((await res.json()) as { id: string }).id);
}

async function setPassword(login: string, password: string) {
  await db.query('UPDATE userap SET "passwordHashed" = ? WHERE login = ?', { replacements: [hashPassword(login, password), login] });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!ENABLED)("mobile API (/api/mobile)", () => {
  let viewerProjectId: string;
  let adminProjectId: string;

  beforeAll(async () => {
    process.env.AP_PASSWORD_SALT ||= "FIXTURE";
    app = await bootApp({
      PUBLISHER: "off",
      CAPTCHA_POW_DIFFICULTY: "20",
      MOBILE_SIGNED_URL_TTL_SECONDS: String(SIGNED_TTL),
      MCP_ADMIN_KEY,
      SECRET: "mobile-test-secret",
      OPENPOST_AI_ENABLED: "false",
    });
    db = new Sequelize({ dialect: "sqlite", storage: path.join(app.tmp, "openpost.sqlite"), logging: false });
    const projects = (await app.gql<{ projects: Array<{ id: string; name: string }> }>("{ projects { id name } }")).projects;
    viewerProjectId = projects.find((p) => p.name === "Viewer Sandbox")!.id;
    adminProjectId = projects.find((p) => p.name === "Маркетинг OpenPost")!.id;
  }, 90_000);

  afterAll(async () => {
    await db?.close();
    await app?.stop();
  });

  it("GET /about answers without a token, with the protocol version", async () => {
    const res = await api("GET", "/about");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-mobile-protocol")).toBe("1");
    expect(res.body.result).toMatchObject({ name: "OpenPost", protocolVersion: 1, postWorkflow: 1, captcha: true, graphql: "/graphql", live: "/graphql/live" });
    expect(typeof res.body.result.version).toBe("string");
    // Additive field: the assistant is off on this server.
    expect(res.body.result.assistant).toBe(false);
  });

  it("the assistant's session: no device token → 401; assistant off → 503 «unavailable», in the asked language", async () => {
    expect((await api("POST", "/assistant/session")).status).toBe(401);
    expect((await api("POST", "/assistant/session", { token: "opm_" + "A".repeat(43) })).status).toBe(401);
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const off = await api("POST", "/assistant/session", { token });
    expect(off.status).toBe(503);
    expect(off.body.error).toMatchObject({ code: "unavailable", retryable: false });
    expect(off.body.error?.message).toContain("выключен");
    const en = await api("POST", "/assistant/session?lang=en", { token });
    expect(en.body.error?.message).toContain("switched off");
    expect(off.headers.get("x-mobile-protocol")).toBe("1");
    expect(JSON.stringify(off.body)).not.toMatch(/adminizer_jwt|eyJ/);

    // The agent's routes behind the same door: closed without a token, 503 with the assistant off.
    expect((await api("GET", "/assistant/agent/status")).status).toBe(401);
    const proxied = await api("GET", "/assistant/agent/status", { token });
    expect(proxied.status).toBe(503);
    expect(proxied.body.error).toMatchObject({ code: "unavailable" });
  }, 30_000);

  it("login needs the captcha and a device; wrong password → invalid_credentials; too many → 429", async () => {
    const noCaptcha = await api("POST", "/auth/login", {
      body: { login: "viewer@openpost.io", password: "viewer", device: { name: "x", platform: "web" } },
    });
    expect(noCaptcha.status).toBe(400);
    expect(noCaptcha.body.error?.code).toBe("captcha_invalid");

    const noDevice = await api("POST", "/auth/login", { body: { login: "viewer@openpost.io", password: "viewer" } });
    expect(noDevice.body.error?.code).toBe("invalid");

    const wrong = await signIn("viewer@openpost.io", "nope");
    expect(wrong.status).toBe(401);
    expect(wrong.body.error).toMatchObject({ code: "invalid_credentials", retryable: false });

    // The limit is per address and login: another login, so the viewer can still sign in below.
    for (let i = 0; i < 10; i += 1) expect((await signIn("ghost@example.com", "x")).status).toBe(401);
    const limited = await signIn("ghost@example.com", "x");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatchObject({ code: "rate_limited", retryable: true });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  }, 60_000);

  it("a device token works for GraphQL v2: currentUser, projects, reviewQueue; others' projects stay hidden", async () => {
    const res = await signIn("viewer@openpost.io", "viewer");
    expect(res.status).toBe(200);
    const { token, user, projects, deviceId } = res.body.result;
    expect(token).toMatch(/^opm_[A-Za-z0-9_-]{43}$/);
    expect(deviceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(user).toMatchObject({ login: "viewer", isAdministrator: false });
    expect(projects.map((p: { name: string }) => p.name)).toEqual(["Viewer Sandbox"]);

    const me = await gql(token, "{ currentUser { id email } }");
    expect(me.body.data.currentUser.email).toBe("viewer@openpost.io");

    const list = await gql(token, "{ projects { id name } }");
    expect(list.body.data.projects.map((p: { id: string }) => p.id)).toEqual([viewerProjectId]);

    const queue = await gql(token, "query($p: ID!) { reviewQueue(projectId: $p) { total groups { publication { id } } } }", { p: viewerProjectId });
    expect(queue.body.errors).toBeUndefined();
    expect(queue.body.data.reviewQueue.total).toBe(0);

    const foreign = await gql(token, "query($p: ID!) { reviewQueue(projectId: $p) { total } }", { p: adminProjectId });
    expect(foreign.body.errors?.[0]?.extensions?.code).toBe("NOT_FOUND");
    const foreignProject = await gql(token, "query($p: ID!) { project(id: $p) { id } }", { p: adminProjectId });
    expect(foreignProject.body.data?.project ?? null).toBeNull();

    const meApi = await api("GET", "/me", { token });
    expect(meApi.status).toBe(200);
    expect(meApi.body.result).toMatchObject({
      user: { login: "viewer" },
      rights: { approve: true, administrator: false },
      device: { id: deviceId, name: "Pixel 8", platform: "android", connectedVia: "password" },
    });
    expect(meApi.body.result.projects.map((p: { id: string }) => p.id)).toEqual([viewerProjectId]);
  }, 30_000);

  it("the live stream (SSE) and media accept the device token; an unknown token → 401", async () => {
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const ctrl = new AbortController();
    const live = await fetch(`${app.base}/graphql/live`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toContain("text/event-stream");
    const reader = live.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: ready");
    ctrl.abort();

    const bogus = "opm_" + "A".repeat(43);
    expect((await fetch(`${app.base}/graphql/live`, { headers: { Authorization: `Bearer ${bogus}` } })).status).toBe(401);
    expect((await gql(bogus, "{ projects { id } }")).status).toBe(401);
    expect((await api("GET", "/me", { token: bogus })).status).toBe(401);

    const mediaId = await upload(token, viewerProjectId);
    const file = await fetch(`${app.base}/media/${mediaId}`, { headers: { Authorization: `Bearer ${token}` } });
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await fetch(`${app.base}/media/${mediaId}`, { headers: { Authorization: `Bearer ${bogus}` } })).status).toBe(401);
  }, 30_000);

  it("signed media links: Range → 206, one file only, tamper-proof, expire, foreign files → 404", async () => {
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const a = await upload(token, viewerProjectId, "a.png");
    const b = await upload(token, viewerProjectId, "b.png");

    const signed = await api("GET", `/media/${a}/url`, { token });
    expect(signed.status).toBe(200);
    const { url, path: signedPath, expiresAt } = signed.body.result;
    expect(url).toBe(`${app.base}${signedPath}`);
    expect(signedPath).toMatch(new RegExp(`^/media/${a}\\?d=[0-9a-f-]{36}&exp=\\d+&sig=[A-Za-z0-9_-]+$`));
    expect(url).not.toContain("opm_");
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const ranged = await fetch(url, { headers: { Range: "bytes=0-9", Origin: "http://localhost:8080" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 0-9/${PNG.length}`);
    expect(ranged.headers.get("access-control-allow-origin")).toBe("*");
    expect(ranged.headers.get("access-control-expose-headers")).toContain("Content-Range");
    expect(Buffer.from(await ranged.arrayBuffer()).equals(PNG.subarray(0, 10))).toBe(true);

    // The same signature on another file, or a changed one.
    expect((await fetch(url.replace(a, b))).status).toBe(401);
    expect((await fetch(url.replace(/sig=./, (m: string) => (m.endsWith("A") ? "sig=B" : "sig=A")))).status).toBe(401);
    expect((await fetch(`${app.base}/media/${a}`)).status).toBe(401);

    // A file of another person's project.
    const adminMedia = await (async () => {
      const res = await fetch(`${app.base}/api/media/upload?projectId=${adminProjectId}&name=admin.png`, {
        method: "POST",
        headers: { "Content-Type": "image/png", Cookie: app.cookie },
        body: PNG,
      });
      return String(((await res.json()) as { id: string }).id);
    })();
    expect((await api("GET", `/media/${adminMedia}/url`, { token })).status).toBe(404);
    expect((await fetch(`${app.base}/media/${adminMedia}`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(404);

    // The live stream for EventSource.
    const liveUrl = await api("GET", "/live/url", { token });
    const ctrl = new AbortController();
    const live = await fetch(liveUrl.body.result.url, { signal: ctrl.signal });
    expect(live.status).toBe(200);
    ctrl.abort();

    await sleep((SIGNED_TTL + 1.2) * 1000);
    expect((await fetch(url, { headers: { Range: "bytes=0-9" } })).status).toBe(401);
  }, 30_000);

  it("variant=play: the light copy when it is ready, else the original; the link lives long enough to watch", async () => {
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const id = await upload(token, viewerProjectId, "clip.png");
    const play = async () => {
      const res = await api("GET", `/media/${id}/url?variant=play`, { token });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.result as { url: string; path: string; variant: string; expiresAt: string };
    };
    const setAv = (kind: string, proxy: unknown) =>
      db.query("UPDATE media_files SET kind = ?, metadata = ? WHERE id = ?", {
        replacements: [kind, JSON.stringify({ av: { status: "done", version: 2, hasVideo: true, proxy } }), id],
      });

    // A picture, a video with no copy, a video whose copy is still being made: the original.
    expect(await play()).toMatchObject({ variant: "original", path: expect.stringMatching(new RegExp(`^/media/${id}\\?d=`)) });
    await setAv("video", null);
    expect((await play()).variant).toBe("original");
    await setAv("video", { status: "building" });
    expect((await play()).variant).toBe("original");

    // The copy is ready: its address, and it answers Range.
    await setAv("video", { status: "ready", width: 540, height: 960, size: 11 });
    const copy = path.join(app.tmp, "media", ".derived", id, "preview.mp4");
    await mkdir(path.dirname(copy), { recursive: true });
    await writeFile(copy, "0123456789a");
    const ready = await play();
    expect(ready.variant).toBe("preview");
    expect(ready.path).toMatch(new RegExp(`^/media/${id}/preview\\?d=`));
    const part = await fetch(ready.url, { headers: { Range: "bytes=2-5" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-type")).toContain("video/mp4");
    expect(await part.text()).toBe("2345");

    // An hour for watching, though the ordinary links of this server live SIGNED_TTL seconds; still one file.
    const left = new Date(ready.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(3_500_000);
    expect(left).toBeLessThanOrEqual(3_600_000);
    expect((await fetch(ready.url.replace("/preview", ""))).status).toBe(401);
    const plain = await api("GET", `/media/${id}/url`, { token });
    expect(plain.body.result.variant).toBe("original");
    expect(new Date(plain.body.result.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(SIGNED_TTL * 1000);

    expect((await api("GET", `/media/${id}/url?variant=nope`, { token })).status).toBe(400);
  }, 30_000);

  it("logout revokes the device: GraphQL, /me and its signed links → 401", async () => {
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const mediaId = await upload(token, viewerProjectId);
    const { url } = (await api("GET", `/media/${mediaId}/url`, { token })).body.result;
    expect((await fetch(url)).status).toBe(200);

    expect((await api("POST", "/auth/logout", { token })).body.result).toEqual({ ok: true });
    expect((await gql(token, "{ projects { id } }")).status).toBe(401);
    expect((await api("GET", "/me", { token })).status).toBe(401);
    expect((await fetch(url)).status).toBe(401);
    expect((await api("POST", "/auth/logout", { token })).status).toBe(401);
  }, 30_000);

  it("push: the device registers its FCM token, it can be replaced and stopped; sign-out takes it with the device; this server has no FCM credentials", async () => {
    expect((await api("GET", "/about")).body.result.push).toBe(false);
    const signedIn = await signIn("viewer@openpost.io", "viewer");
    const token = signedIn.body.result.token as string;
    const deviceId = signedIn.body.result.deviceId as string;
    const stored = async () =>
      ((await db.query("SELECT push_token AS t, push_token_at AS at FROM mobile_devices WHERE id = ?", { replacements: [deviceId], type: "SELECT" })) as Array<{ t: string | null; at: string | null }>)[0];

    // Needs a device token, and a token.
    expect((await api("PUT", "/devices/me/push", { body: { token: "fcm-1" } })).status).toBe(401);
    expect((await api("PUT", "/devices/me/push", { token, body: {} })).status).toBe(400);
    expect((await api("PUT", "/devices/me/push", { token, body: { token: "x".repeat(5000) } })).status).toBe(400);
    expect((await stored()).t).toBeNull();

    // Kept even while the server cannot send yet: push starts working the moment credentials are added.
    expect((await api("PUT", "/devices/me/push", { token, body: { token: "  fcm-1  " } })).body.result).toEqual({ ok: true, enabled: false });
    expect((await stored()).t).toBe("fcm-1");
    expect((await stored()).at).not.toBeNull();
    expect((await api("PUT", "/devices/me/push", { token, body: { token: "fcm-2" } })).status).toBe(200);
    expect((await stored()).t).toBe("fcm-2");

    // Never shown back: not in /me, only that there is one.
    const me = await api("GET", "/me", { token });
    expect(JSON.stringify(me.body)).not.toContain("fcm-2");
    expect(me.body.result.device.push).toBe(true);

    expect((await api("DELETE", "/devices/me/push", { token })).body.result).toEqual({ ok: true });
    expect((await stored()).t).toBeNull();
    expect((await api("GET", "/me", { token })).body.result.device.push).toBe(false);

    await api("PUT", "/devices/me/push", { token, body: { token: "fcm-3" } });
    await api("POST", "/auth/logout", { token });
    expect((await stored())).toBeUndefined();
  }, 30_000);

  it("a password change revokes every device of the person", async () => {
    const t1 = await tokenOf("viewer@openpost.io", "viewer");
    const t2 = await tokenOf("viewer", "viewer");
    expect((await gql(t1, "{ projects { id } }")).status).toBe(200);

    await setPassword("viewer", "viewer-2");
    try {
      expect((await gql(t1, "{ projects { id } }")).status).toBe(401);
      expect((await api("GET", "/me", { token: t2 })).status).toBe(401);
      expect((await signIn("viewer@openpost.io", "viewer")).status).toBe(401);
      const fresh = await tokenOf("viewer@openpost.io", "viewer-2");
      expect((await gql(fresh, "{ projects { id } }")).body.data.projects).toHaveLength(1);
    } finally {
      await setPassword("viewer", "viewer");
    }
  }, 30_000);

  it("pairing: a code from the web (cookie only) connects one device once; a new code retires the old; expired → invalid", async () => {
    // Not with a bearer, not without the web session, not as a form post.
    const anyToken = await tokenOf("viewer@openpost.io", "viewer");
    expect((await web("POST", "/pairing-codes", { cookie: false, token: anyToken, body: {} })).status).toBe(401);
    expect((await web("POST", "/pairing-codes", { cookie: false, body: {} })).status).toBe(401);
    const form = await fetch(`${app.base}/api/mobile/web/pairing-codes`, {
      method: "POST",
      headers: { Cookie: app.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: "a=1",
    });
    expect(form.status).toBe(400);
    expect((await web("POST", "/pairing-codes", { body: {}, headers: { Origin: "http://evil.example" } })).status).toBe(403);

    const made = await web("POST", "/pairing-codes", { body: {} });
    expect(made.status).toBe(200);
    const { code, qr, server, ttlSeconds, expiresAt } = made.body.result;
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(ttlSeconds).toBe(300);
    expect(new Date(expiresAt).getTime() - Date.now()).toBeGreaterThan(290_000);
    const parsed = new URL(qr);
    expect(parsed.protocol).toBe("openpost:");
    expect(parsed.searchParams.get("code")).toBe(code);
    expect(parsed.searchParams.get("server")).toBe(server);
    expect(parsed.searchParams.get("v")).toBe("1");

    const device = { name: "iPad", platform: "ios" };
    // Typed by hand: lower case, no dash.
    const paired = await api("POST", "/auth/pair", { body: { code: code.replace("-", "").toLowerCase(), device } });
    expect(paired.status, JSON.stringify(paired.body)).toBe(200);
    expect(paired.body.result.user).toMatchObject({ login: "admin", isAdministrator: true });
    const token = paired.body.result.token as string;
    expect((await gql(token, "{ projects { id } }")).body.data.projects.length).toBeGreaterThan(1);

    const again = await api("POST", "/auth/pair", { body: { code, device } });
    expect(again.status).toBe(400);
    expect(again.body.error?.code).toBe("invalid_code");

    // «Новый код» retires the previous one.
    const first = (await web("POST", "/pairing-codes", { body: {} })).body.result.code;
    const second = (await web("POST", "/pairing-codes", { body: {} })).body.result.code;
    expect((await api("POST", "/auth/pair", { body: { code: first, device } })).body.error?.code).toBe("invalid_code");

    // Expired.
    await db.query("UPDATE mobile_pairing_codes SET expires_at = ? WHERE used_at IS NULL", {
      replacements: [new Date(Date.now() - 1000).toISOString().replace("T", " ").replace("Z", " +00:00")],
    });
    const [open] = (await db.query("SELECT expires_at FROM mobile_pairing_codes WHERE used_at IS NULL")) as [Array<{ expires_at: string }>, unknown];
    expect(open).toHaveLength(1);
    expect(new Date(open[0].expires_at).getTime()).toBeLessThan(Date.now());
    expect((await api("POST", "/auth/pair", { body: { code: second, device } })).body.error?.code).toBe("invalid_code");

    // The web lists the device and «Отключить» revokes it.
    const listed = await web("GET", "/devices");
    const row = listed.body.result.devices.find((d: { name: string }) => d.name === "iPad");
    expect(row).toMatchObject({ platform: "ios", connectedVia: "pairing" });
    expect(row.connectedAt).toBeTruthy();
    expect(row.lastSeenAt).toBeTruthy();
    expect(JSON.stringify(listed.body)).not.toMatch(/token|hash|stamp/i);
    expect((await web("DELETE", `/devices/${row.id}`, { cookie: false, token })).status).toBe(401);
    expect((await web("DELETE", `/devices/${row.id}`, { body: {} })).body.result).toEqual({ ok: true });
    expect((await gql(token, "{ projects { id } }")).status).toBe(401);
    // Someone else's device is not found.
    const viewerDevice = (await api("GET", "/me", { token: anyToken })).body.result.device.id;
    expect((await web("DELETE", `/devices/${viewerDevice}`, { body: {} })).status).toBe(404);
  }, 60_000);

  it("pairing attempts are limited per address", async () => {
    const device = { name: "x", platform: "web" };
    let last = 0;
    for (let i = 0; i < 25 && last !== 429; i += 1) last = (await api("POST", "/auth/pair", { body: { code: "2222-2222", device } })).status;
    expect(last).toBe(429);
  });

  it("CORS: preflight and bearer requests get it; cookie requests and the web part do not", async () => {
    for (const target of ["/graphql", "/graphql/live", `/media/00000000-0000-7000-8000-000000000001`, "/api/media/upload", "/api/mobile/auth/login"]) {
      const pre = await fetch(`${app.base}${target}`, {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:8080", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type, range" },
      });
      expect(pre.status, target).toBe(204);
      expect(pre.headers.get("access-control-allow-origin")).toBe("*");
      const allowed = pre.headers.get("access-control-allow-headers") ?? "";
      for (const h of ["Authorization", "Content-Type", "Range"]) expect(allowed).toContain(h);
      expect(pre.headers.get("access-control-expose-headers")).toMatch(/Content-Range.*Accept-Ranges.*Content-Length/);
    }
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const bearer = await fetch(`${app.base}/graphql`, {
      method: "POST",
      headers: { Origin: "http://localhost:8080", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "{ projects { id } }" }),
    });
    expect(bearer.headers.get("access-control-allow-origin")).toBe("*");
    const withCookie = await fetch(`${app.base}/graphql`, {
      method: "POST",
      headers: { Origin: "http://localhost:8080", Cookie: app.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "{ projects { id } }" }),
    });
    expect(withCookie.status).toBe(200);
    expect(withCookie.headers.get("access-control-allow-origin")).toBeNull();
    const webPre = await fetch(`${app.base}/api/mobile/web/pairing-codes`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:8080", "Access-Control-Request-Method": "POST" },
    });
    expect(webPre.headers.get("access-control-allow-origin")).toBeNull();
    // Other routes are untouched.
    const mcpPre = await fetch(`${app.base}/mcp`, { method: "OPTIONS", headers: { Origin: "http://localhost:8080", "Access-Control-Request-Method": "POST" } });
    expect(mcpPre.headers.get("access-control-allow-origin")).toBeNull();
  }, 30_000);

  it("a device token is not an agent key: /mcp refuses it, and there are no device or pairing tools", async () => {
    const token = await tokenOf("viewer@openpost.io", "viewer");
    const res = await fetch(`${app.base}/mcp/call/openpost.workers.me`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    const catalog = await fetch(`${app.base}/mcp/search?q=device`, { headers: { Authorization: `Bearer ${MCP_ADMIN_KEY}` } });
    const text = (await catalog.text()).toLowerCase();
    expect(text).not.toMatch(/pair|mobile|opm_/);
  });
});

/**
 * The app's assistant door with the assistant on. The turn itself is tested in app-openpost/test/assistant; here the
 * LLM behind is a stub that refuses the key, so a run ends at once with the agent's own `error` event — enough to
 * prove the whole way: device token → adminizer's session opened by the server → the agent's real routes → SSE back.
 * The credential of adminizer never reaches the device; only people whose group carries the assistant's token get in.
 */
describe.skipIf(!ENABLED)("mobile API: the assistant's door (assistant on)", () => {
  let on: App;
  let onDb: Sequelize;
  let llm: http.Server;

  async function call<T = any>(method: string, route: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const res = await fetch(`${on.base}${route}`, {
      method,
      headers: {
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Envelope<T> & Record<string, any>, headers: res.headers };
  }

  async function deviceToken(login: string, password: string): Promise<string> {
    const { body } = await call<{ task: number[] | null }>("GET", "/api/mobile/auth/challenge");
    const captchaSolution = body.result?.task ? await Puzzle.solve(Uint8Array.from(body.result.task) as never) : "";
    const res = await call("POST", "/api/mobile/auth/login", { body: { login, password, captchaSolution, device: { name: "Pixel 8", platform: "android" } } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.result.token as string;
  }

  const PROXY = "/api/mobile/assistant/agent";

  beforeAll(async () => {
    process.env.AP_PASSWORD_SALT ||= "FIXTURE";
    // An OpenAI-compatible stub that refuses every call: a run fails fast with the provider's message.
    llm = http.createServer((_req, res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stub: bad key", type: "invalid_request_error" } }));
    });
    await new Promise<void>((resolve) => llm.listen(0, "127.0.0.1", resolve));
    on = await bootApp({
      PUBLISHER: "off",
      CAPTCHA_POW_DIFFICULTY: "20",
      SECRET: "mobile-test-secret",
      OPENPOST_AI_ENABLED: "true",
      OPENPOST_AI_API_KEY: "fake-key-not-used",
      OPENPOST_AI_MODEL: "stub-model",
      OPENPOST_AI_BASE_URL: `http://127.0.0.1:${(llm.address() as { port: number }).port}/v1`,
    });
    onDb = new Sequelize({ dialect: "sqlite", storage: path.join(on.tmp, "openpost.sqlite"), logging: false });
  }, 90_000);

  afterAll(async () => {
    await onDb?.close();
    await on?.stop();
    await new Promise((resolve) => llm?.close(resolve));
  });

  it("/about says the server has the assistant", async () => {
    expect((await call("GET", "/api/mobile/about")).body.result.assistant).toBe(true);
  });

  it("the first question: an administrator is let in, and the answer holds no credential", async () => {
    const token = await deviceToken("admin@openpost.io", "password");
    const res = await call("POST", "/api/mobile/assistant/session", { token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const s = res.body.result;
    expect(s).toMatchObject({ transport: "mobile-proxy", model: "openpost-assistant", title: "Ассистент OpenPost", base: PROXY });
    expect(JSON.stringify(s)).not.toMatch(/jwt|cookie|eyJ/i);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  }, 60_000);

  it("the agent's real routes answer through the proxy to the device token alone; nothing else opens them", async () => {
    const token = await deviceToken("admin@openpost.io", "password");
    const status = await call("GET", `${PROXY}/status`, { token });
    expect(status.status, JSON.stringify(status.body)).toBe(200);
    expect(status.headers.get("set-cookie")).toBeNull();
    expect(status.headers.get("cache-control")).toContain("no-store");

    // No token, a forged token, a web cookie alone: the door is closed (and in the envelope).
    expect((await call("GET", `${PROXY}/status`)).status).toBe(401);
    expect((await call("GET", `${PROXY}/status`, { token: "opm_" + "A".repeat(43) })).status).toBe(401);
    const cookieOnly = await fetch(`${on.base}${PROXY}/status`, { headers: { Cookie: on.cookie } });
    expect(cookieOnly.status).toBe(401);

    // Routes the chat does not use stay shut, however they are spelled: the model, the admin pages, a way out by `..`.
    expect((await call("POST", `${PROXY}/model`, { token, body: { model: "x" } })).status).toBe(404);
    expect((await call("GET", `${PROXY}/limits`, { token })).status).toBe(404);
    expect((await call("DELETE", `${PROXY}/status`, { token })).status).toBe(404);
    expect((await call("GET", `${PROXY}/..%2F..%2F..%2Fmodel%2Fuserap`, { token })).status).toBe(404);
    expect((await call("GET", `${PROXY}/conversations/a%2Fb/select`, { token })).status).toBe(404);
    expect((await call("GET", `${PROXY}/status`, { token })).status).toBe(200);
  }, 60_000);

  it("conversations: create, list, select and delete go through as the same person's; the agent's own refusal arrives as it is", async () => {
    const token = await deviceToken("admin@openpost.io", "password");
    const first = await call("POST", `${PROXY}/conversations`, { token, body: {} });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await call("POST", `${PROXY}/conversations`, { token, body: {} });
    const [a, b] = [first.body.conversation.id, second.body.conversation.id] as string[];
    const listed = await call("GET", `${PROXY}/conversations`, { token });
    expect(listed.body.conversations.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining([a, b]));

    // The newest is the active one: the agent refuses to delete it, in its own words (not the envelope's).
    const refused = await call("DELETE", `${PROXY}/conversations/${encodeURIComponent(b)}`, { token });
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toContain("another conversation");

    expect((await call("POST", `${PROXY}/conversations/${encodeURIComponent(a)}/select`, { token, body: {} })).status).toBe(200);
    expect((await call("DELETE", `${PROXY}/conversations/${encodeURIComponent(b)}`, { token })).status).toBe(200);
    const after = await call("GET", `${PROXY}/conversations`, { token });
    expect(after.body.conversations.map((c: { id: string }) => c.id)).not.toContain(b);
    expect((await call("POST", `${PROXY}/conversations/nope/select`, { token, body: {} })).status).toBe(404);
  }, 60_000);

  it("a run: started with JSON or a form, its stream named by the proxy, the events read through it to the end", async () => {
    const token = await deviceToken("admin@openpost.io", "password");
    for (const asForm of [false, true]) {
      const started = asForm
        ? await (async () => {
            const form = new FormData();
            form.append("message", "привет");
            const res = await fetch(`${on.base}${PROXY}/runs`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
            return { status: res.status, body: (await res.json()) as any };
          })()
        : await call("POST", `${PROXY}/runs`, { token, body: { message: "привет" } });
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      const { runId, stream } = started.body;
      expect(stream).toBe(`${PROXY}/runs/${runId}/stream`);

      // The stream is refused without the token — a run id alone is not a key.
      expect((await fetch(`${on.base}${stream}`)).status).toBe(401);

      const res = await fetch(`${on.base}${stream}`, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const text = await res.text();
      expect(text).toContain("event: agent");
      // The stub refuses the key: the agent's own `error` event ends the run, with the provider's words.
      expect(text).toMatch(/"type":"error"/);
      expect(text).toContain("stub: bad key");
    }
  }, 90_000);

  it("a person outside the group «OpenPost users» is refused (403) on both doors until an administrator adds them", async () => {
    const token = await deviceToken("viewer@openpost.io", "viewer");
    for (const route of [["POST", "/api/mobile/assistant/session"], ["GET", `${PROXY}/status`]] as const) {
      const refused = await call(route[0], route[1], { token });
      expect(refused.status, route[1]).toBe(403);
      expect(refused.body.error).toMatchObject({ code: "forbidden", retryable: false });
      expect(refused.body.error?.message).toContain("OpenPost users");
      expect(refused.body.error?.message).toContain("Ассистент");
    }
    const en = await call("GET", `${PROXY}/status?lang=en`, { token });
    expect(en.body.error?.message).toContain("ask an administrator");

    await onDb.query('INSERT INTO groupapuserap ("UserAPId", "GroupAPId", "createdAt", "updatedAt") SELECT u.id, g.id, datetime(), datetime() FROM userap u, groupap g WHERE u.login = ? AND g.name = ?', {
      replacements: ["viewer", "OpenPost users"],
    });
    expect((await call("POST", "/api/mobile/assistant/session", { token })).status).toBe(200);
    expect((await call("GET", `${PROXY}/status`, { token })).status).toBe(200);

    // The proxy opens the assistant's routes only: adminizer's own pages stay closed to the person.
    const admin = await fetch(`${on.base}/admin/model/userap`, { headers: { Authorization: `Bearer ${token}` }, redirect: "manual" });
    expect([301, 302, 303, 307, 401, 403]).toContain(admin.status);
  }, 60_000);

  it("a signed-out device (revoked token) is closed out of both doors: 401", async () => {
    const token = await deviceToken("admin@openpost.io", "password");
    expect((await call("GET", `${PROXY}/status`, { token })).status).toBe(200);
    expect((await call("POST", "/api/mobile/auth/logout", { token })).status).toBe(200);
    expect((await call("POST", "/api/mobile/assistant/session", { token })).status).toBe(401);
    expect((await call("GET", `${PROXY}/status`, { token })).status).toBe(401);
  }, 60_000);

  it("a web cookie alone does not get the app's session (device token only)", async () => {
    const res = await fetch(`${on.base}/api/mobile/assistant/session`, { method: "POST", headers: { Cookie: on.cookie, "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("a browser build may call it: the preflight names the headers the chat sends, and a bearer answer carries CORS", async () => {
    const preflight = await fetch(`${on.base}${PROXY}/runs`, {
      method: "OPTIONS",
      headers: { Origin: "https://app.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type, last-event-id" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect((preflight.headers.get("access-control-allow-headers") ?? "").toLowerCase()).toContain("last-event-id");
    const token = await deviceToken("admin@openpost.io", "password");
    const res = await fetch(`${on.base}${PROXY}/status`, { headers: { Authorization: `Bearer ${token}`, Origin: "https://app.example" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  }, 60_000);
});
