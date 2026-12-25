import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { verifyUser } from "adminizer";
import { AUTH_COOKIE_NAME, type AuthUser } from "../../services/AuthService.js";
import { ASSISTANT_TOKEN, OPENPOST_ASSISTANT_ID } from "../../assistant/ids.js";
import {
  ADMINIZER_COOKIE,
  agentBaseOf,
  clearAssistantSession,
  cookiePathOf,
  createAssistantSessionRouter,
  SESSION_PATH,
  SESSION_TTL_SECONDS,
} from "../../assistant/session.js";

/**
 * `POST /api/assistant/session`: the web session is exchanged for a one-hour `adminizer_jwt` scoped to the
 * assistant's routes, and only for a person adminizer lets use the assistant.
 */

const SECRET = "test-adminizer-secret";

interface FakeUser {
  id: number;
  login: string;
  isAdministrator: boolean;
  expires?: string;
  groups?: number[];
}

function fakeAdminizer(opts: { users: FakeUser[]; allowed: (user: FakeUser) => boolean; routePrefix?: string; handler?: boolean; enabled?: boolean }) {
  const checked: Array<{ token: string; id: number }> = [];
  return {
    checked,
    config: { routePrefix: opts.routePrefix ?? "/admin", aiAssistant: { enabled: opts.enabled ?? true } },
    jwtSecret: SECRET,
    aiAssistantHandler:
      opts.handler === false ? undefined : { getModel: (id: string) => (id === OPENPOST_ASSISTANT_ID ? {} : undefined) },
    modelHandler: {
      internal: () => ({ get: () => ({ findOne: async ({ where }: any) => opts.users.find((u) => u.id === where.id) ?? null }) }),
    },
    accessRightsHelper: {
      checkPermission: async (token: string, user: FakeUser) => {
        checked.push({ token, id: user.id });
        return user.isAdministrator || opts.allowed(user);
      },
    },
  };
}

let http: Server;
let baseUrl = "";
let adminizer: ReturnType<typeof fakeAdminizer> | undefined;
let currentUser: AuthUser | null = null;
let secureCookie = false;

beforeAll(async () => {
  const app = express();
  app.use(cookieParser());
  app.use(
    SESSION_PATH,
    createAssistantSessionRouter({
      authenticate: async () => currentUser,
      adminizer: () => adminizer,
      secureCookie,
      now: () => Date.parse("2030-01-01T00:00:00Z"),
    }),
  );
  app.post("/auth/logout", (_req, res) => {
    clearAssistantSession(res, adminizer);
    res.json({ ok: true });
  });
  http = app.listen(0);
  baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterAll(() => {
  http.close();
});

const person = (id: number, login = `user${id}`) => ({ id, login, isAdministrator: false }) as unknown as AuthUser;

function post(headers: Record<string, string> = {}, body: unknown = {}) {
  return fetch(`${baseUrl}${SESSION_PATH}/session`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: `${AUTH_COOKIE_NAME}=web-session`, ...headers },
    body: JSON.stringify(body),
  });
}

describe("assistant session", () => {
  it("is refused to an agent's sign-in: an adminizer session would not end with the agent's permission", async () => {
    currentUser = { ...person(1), delegate: { workerId: "w", allowedProjectIds: [] } };
    adminizer = fakeAdminizer({ users: [{ id: 1, login: "user1", isAdministrator: true }], allowed: () => true });
    const res = await post();
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("is 401 without the web session cookie, even with a bearer", async () => {
    currentUser = person(1);
    adminizer = fakeAdminizer({ users: [{ id: 1, login: "user1", isAdministrator: false }], allowed: () => true });
    const res = await fetch(`${baseUrl}${SESSION_PATH}/session`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer opm_device" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect((await res.json()).error.code).toBe("unauthorized");
  });

  it("is 401 when the cookie does not resolve to a person", async () => {
    currentUser = null;
    adminizer = fakeAdminizer({ users: [], allowed: () => true });
    expect((await post()).status).toBe(401);
  });

  it("refuses a foreign Origin and a non-JSON body", async () => {
    currentUser = person(1);
    adminizer = fakeAdminizer({ users: [{ id: 1, login: "user1", isAdministrator: false }], allowed: () => true });
    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ "content-type": "text/plain" })).status).toBe(400);
    // The page's own origin and a request with no Origin pass.
    expect((await post({ origin: baseUrl })).status).toBe(200);
    expect((await post()).status).toBe(200);
  });

  it("is 503 when the assistant is not registered with adminizer", async () => {
    currentUser = person(1);
    adminizer = fakeAdminizer({ users: [{ id: 1, login: "user1", isAdministrator: false }], allowed: () => true, handler: false });
    const res = await post();
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("assistant_off");
    adminizer = undefined;
    expect((await post()).status).toBe(503);
  });

  it("is 503 when adminizer's aiAssistant flag is off, even if the model was registered", async () => {
    currentUser = person(1);
    adminizer = fakeAdminizer({ users: [{ id: 1, login: "user1", isAdministrator: false }], allowed: () => true, enabled: false });
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("is 403 for a person without the assistant's token, and says how to get it", async () => {
    currentUser = person(2);
    adminizer = fakeAdminizer({ users: [{ id: 2, login: "user2", isAdministrator: false, groups: [] }], allowed: () => false });
    const res = await post();
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = await res.json();
    expect(body.error.code).toBe("forbidden");
    expect(body.error.message).toContain("OpenPost users");
    expect(adminizer.checked).toEqual([{ token: ASSISTANT_TOKEN, id: 2 }]);
  });

  it("is 403 for an expired or missing adminizer account", async () => {
    currentUser = person(3);
    adminizer = fakeAdminizer({
      users: [{ id: 3, login: "user3", isAdministrator: false, expires: "2001-01-01T00:00:00Z" }],
      allowed: () => true,
    });
    expect((await post()).status).toBe(403);
    adminizer = fakeAdminizer({ users: [], allowed: () => true });
    expect((await post()).status).toBe(403);
  });

  it("mints a one-hour adminizer_jwt that adminizer itself accepts, scoped to the assistant's routes", async () => {
    currentUser = person(4, "dana");
    adminizer = fakeAdminizer({ users: [{ id: 4, login: "dana", isAdministrator: false }], allowed: (u) => u.id === 4 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const { result } = await res.json();
    expect(result).toMatchObject({
      base: "/admin/api/ai-assistant/agent/openpost-assistant",
      model: "openpost-assistant",
      ttlSeconds: SESSION_TTL_SECONDS,
      expiresAt: "2030-01-01T01:00:00.000Z",
    });

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(new RegExp(`^${ADMINIZER_COOKIE}=`));
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/admin/api/ai-assistant");
    expect(setCookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(setCookie).not.toContain("Secure");

    const token = decodeURIComponent(setCookie.split(";")[0].slice(`${ADMINIZER_COOKIE}=`.length));
    // The very verifier adminizer's routes use.
    expect(verifyUser(token, SECRET)).toMatchObject({ id: 4, login: "dana", isAdministrator: false });
    expect(verifyUser(token, "another-secret")).toBeNull();
    const decoded = jwt.decode(token) as { iat: number; exp: number };
    expect(decoded.exp - decoded.iat).toBe(SESSION_TTL_SECONDS);
  });

  it("an administrator needs no token; the cookie follows a custom routePrefix", async () => {
    currentUser = person(5, "root");
    adminizer = fakeAdminizer({
      users: [{ id: 5, login: "root", isAdministrator: true }],
      allowed: () => false,
      routePrefix: "/panel/",
    });
    const res = await post();
    expect(res.status).toBe(200);
    expect((await res.json()).result.base).toBe("/panel/api/ai-assistant/agent/openpost-assistant");
    expect(res.headers.get("set-cookie")).toContain("Path=/panel/api/ai-assistant");
    const token = decodeURIComponent((res.headers.get("set-cookie") ?? "").split(";")[0].slice(`${ADMINIZER_COOKIE}=`.length));
    expect(verifyUser(token, SECRET)).toMatchObject({ id: 5, isAdministrator: true });
  });

  it("logout drops the assistant cookie under the same path", async () => {
    adminizer = fakeAdminizer({ users: [], allowed: () => true });
    const res = await fetch(`${baseUrl}/auth/logout`, { method: "POST" });
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(new RegExp(`^${ADMINIZER_COOKIE}=;`));
    expect(setCookie).toContain("Path=/admin/api/ai-assistant");
    expect(setCookie).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it("builds the paths from the route prefix", () => {
    expect(cookiePathOf("/admin")).toBe("/admin/api/ai-assistant");
    expect(cookiePathOf("/admin/")).toBe("/admin/api/ai-assistant");
    expect(agentBaseOf("/x")).toBe("/x/api/ai-assistant/agent/openpost-assistant");
  });
});

describe("secure cookie", () => {
  it("is Secure when the server says so (production)", async () => {
    const app = express();
    app.use(cookieParser());
    app.use(
      SESSION_PATH,
      createAssistantSessionRouter({
        authenticate: async () => person(6, "sam"),
        adminizer: () => fakeAdminizer({ users: [{ id: 6, login: "sam", isAdministrator: false }], allowed: () => true }),
        secureCookie: true,
      }),
    );
    const secure = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(secure.address() as AddressInfo).port}${SESSION_PATH}/session`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `${AUTH_COOKIE_NAME}=x` },
        body: "{}",
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toContain("Secure");
    } finally {
      secure.close();
    }
  });
});
