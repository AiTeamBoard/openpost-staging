import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { requireSecret } from "../services/secrets.js";

/** Values we hand out and get back unchanged: signed instead of stored. `purpose` keeps the kinds apart. */
export function sign(purpose: string, payload: unknown): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(purpose, body)}`;
}

export function unsign<T>(purpose: string, value: unknown): T | null {
  if (typeof value !== "string") return null;
  const [body, signature, extra] = value.split(".");
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(mac(purpose, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

function mac(purpose: string, body: string): string {
  return createHmac("sha256", requireSecret("SECRET")).update(`openpost-oauth:${purpose}:${body}`).digest("base64url");
}

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
export const randomToken = (prefix: string): string => `${prefix}${randomBytes(32).toString("base64url")}`;
