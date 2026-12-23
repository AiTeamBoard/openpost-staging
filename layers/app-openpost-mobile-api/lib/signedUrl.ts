import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import type { AuthUser } from "../../app-openpost/services/AuthService.js";
import { requireSecret } from "../../app-openpost/services/secrets.js";
import { MobileDeviceModel } from "../models/MobileDevice.js";
import { userOfDevice } from "./devices.js";

/**
 * Short-lived signed links for what cannot send a header: the `<video>` / `<img>` of the app and the
 * browser's EventSource.
 *
 *   /media/<id>?d=<deviceId>&exp=<unix seconds>&sig=<base64url HMAC-SHA256>
 *
 * The signature covers the exact path, the device and the expiry, so a link opens one file (or the live
 * stream) for one device until `exp`; no token or key is in the URL. The device is checked on every
 * request: a signed-out device or a changed password kills its links at once. Signing key:
 * HMAC(SECRET, "openpost-mobile-signed-url-v1").
 */

/** Paths a link may be signed for. */
const SIGNABLE = [/^\/media\/[0-9a-f-]{36}$/, /^\/media\/[0-9a-f-]{36}\/(preview|storyboard|frame)$/, /^\/graphql\/live$/];

export function signedUrlTtlSeconds(): number {
  const n = Number(process.env.MOBILE_SIGNED_URL_TTL_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 600;
}

/**
 * Links for the full-screen viewer (`variant=play`) live longer: a person pauses, scrolls back and seeks, and an
 * expired link would stop the player at the next Range request. Still one file for one device, checked every time.
 */
export function playUrlTtlSeconds(): number {
  const n = Number(process.env.MOBILE_PLAY_URL_TTL_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 3600;
}

function key(): Buffer {
  return createHmac("sha256", requireSecret("SECRET")).update("openpost-mobile-signed-url-v1").digest();
}

function signature(path: string, deviceId: string, exp: number): string {
  return createHmac("sha256", key()).update(`${path}\n${deviceId}\n${exp}`).digest("base64url");
}

export function isSignable(path: string): boolean {
  return SIGNABLE.some((re) => re.test(path));
}

/** `path?d=…&exp=…&sig=…` (extra query parameters, e.g. `t`/`w` of a frame, go after and are not signed). */
export function signPath(
  path: string,
  deviceId: string,
  { now = Date.now(), ttlSeconds = signedUrlTtlSeconds() }: { now?: number; ttlSeconds?: number } = {},
): { url: string; expiresAt: Date } {
  if (!isSignable(path)) throw new Error(`Not signable: ${path}`);
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const query = new URLSearchParams({ d: deviceId, exp: String(exp), sig: signature(path, deviceId, exp) });
  return { url: `${path}?${query}`, expiresAt: new Date(exp * 1000) };
}

/** AuthService request authenticator: the user of a valid signed link, else null (→ 401). */
export async function userOfSignedRequest(req: Request): Promise<AuthUser | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const raw = req.originalUrl ?? req.url ?? "";
  const q = raw.indexOf("?");
  if (q < 0) return null;
  const path = raw.slice(0, q);
  if (!isSignable(path)) return null;
  const params = new URLSearchParams(raw.slice(q + 1));
  const deviceId = params.get("d") ?? "";
  const exp = Number(params.get("exp"));
  const sig = params.get("sig") ?? "";
  if (!deviceId || !sig || !Number.isInteger(exp)) return null;
  const now = Math.floor(Date.now() / 1000);
  // Expired, or further ahead than any link this server signs.
  if (exp < now || exp > now + Math.max(signedUrlTtlSeconds(), playUrlTtlSeconds()) + 60) return null;
  const expected = Buffer.from(signature(path, deviceId, exp));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return null;
  return userOfDevice(await MobileDeviceModel.findByPk(deviceId));
}
