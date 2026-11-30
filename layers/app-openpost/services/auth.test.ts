import { createHmac } from "node:crypto";
import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loginWithTelegram } from "./AuthService.js";
import { assertSecrets, requireSecret } from "./secrets.js";

const BOT_TOKEN = "test-bot-token";
const now = () => Math.floor(Date.now() / 1000);

function sign(fields: Record<string, string>, botToken = BOT_TOKEN): string {
  const data = Object.keys(fields).sort().map((key) => `${key}=${fields[key]}`).join("\n");
  const key = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", key).update(data).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const fields = (over: Record<string, string> = {}) => ({
  query_id: "q1",
  user: JSON.stringify({ id: 42, first_name: "Test" }),
  auth_date: String(now()),
  ...over,
});

function fakeRequest() {
  const UserAP = {
    findOne: vi.fn(async () => null),
    create: vi.fn(async (values: Record<string, unknown>) => ({ id: 7, ...values })),
  };
  const req = { appManager: { sequelize: { models: { UserAP } } } } as unknown as Request;
  return { req, UserAP };
}

beforeEach(() => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", BOT_TOKEN);
  vi.stubEnv("JWT_SECRET", "test-jwt-secret");
});
afterEach(() => vi.unstubAllEnvs());

describe("loginWithTelegram", () => {
  it("signs in with data signed by the bot", async () => {
    const { req, UserAP } = fakeRequest();
    const result = await loginWithTelegram(req, sign(fields()));
    expect(result.error).toBeNull();
    expect(result.token).toBeTruthy();
    expect(UserAP.create).toHaveBeenCalledOnce();
  });

  it.each([
    ["a made-up hash", () => new URLSearchParams({ ...fields(), hash: "0".repeat(64) }).toString()],
    ["a short hash", () => new URLSearchParams({ ...fields(), hash: "abc" }).toString()],
    ["no hash", () => new URLSearchParams(fields()).toString()],
    ["another bot's signature", () => sign(fields(), "other-token")],
    ["a replaced user", () => {
      const params = new URLSearchParams(sign(fields()));
      params.set("user", JSON.stringify({ id: 1 }));
      return params.toString();
    }],
    ["a repeated key", () => `user=${encodeURIComponent(JSON.stringify({ id: 1 }))}&${sign(fields())}`],
    ["old data", () => sign(fields({ auth_date: String(now() - 2 * 86400) }))],
    ["data from the future", () => sign(fields({ auth_date: String(now() + 3600) }))],
    ["a non-numeric user id", () => sign(fields({ user: JSON.stringify({ id: "1" }) }))],
  ])("rejects %s", async (_name, initData) => {
    const { req, UserAP } = fakeRequest();
    const result = await loginWithTelegram(req, initData());
    expect(result.success).toBe(false);
    expect(result.token).toBeNull();
    expect(UserAP.findOne).not.toHaveBeenCalled();
  });
});

describe("secrets", () => {
  it("has no default", () => {
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("SECRET", "");
    expect(() => requireSecret("JWT_SECRET", "SECRET")).toThrow("not set");
  });

  it("falls back from an empty JWT_SECRET to SECRET", () => {
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("SECRET", "own-secret");
    expect(requireSecret("JWT_SECRET", "SECRET")).toBe("own-secret");
  });

  it.each(["SECRET", "JWT_SECRET", "AP_PASSWORD_SALT"])("rejects a public %s in production", (name) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SECRET", "own-secret");
    vi.stubEnv("AP_PASSWORD_SALT", "own-salt");
    expect(() => assertSecrets()).not.toThrow();
    vi.stubEnv(name, name === "AP_PASSWORD_SALT" ? "FIXTURE" : "openpost-dev-jwt-secret");
    expect(() => assertSecrets()).toThrow("public development value");
  });
});
