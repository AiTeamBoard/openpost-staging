import type { Request } from "express";
import { getBearerTokenFromRequest, getUserFromRequest } from "./AuthService.js";
import { delegateActorOf } from "./delegate.js";
import { getServices } from "./registry.js";
import { createWorkerKeys, WORKER_KEY_PREFIX } from "./workerKeys.js";
import type { Actor, WorkerKeys } from "./workflow/contracts.js";

/**
 * Who is calling an HTTP route (media, uploads): an agent by its worker key, or a signed-in user.
 * Keys are read from headers only — `Authorization: Bearer opw_…` or `X-Mcp-Key: opw_…`.
 * A key in the query string (`?mcp_key=`, `?key=`, `?token=`) is never read: URLs end up in logs,
 * browser history and Referer headers.
 */

/** Query parameters a client might put a key in. Never accepted; /mcp answers 401 to them. */
export const QUERY_KEY_PARAMS = ["mcp_key", "key", "token"] as const;

function headerValue(req: Request, name: string): string | null {
  const raw = req.headers?.[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The key the request carries in a header: `Authorization: Bearer <key>`, else `X-Mcp-Key`. */
export function headerKeyOf(req: Request): string | null {
  return getBearerTokenFromRequest(req) ?? headerValue(req, "x-mcp-key");
}

/** The worker key (`opw_…`) in a header, if any. */
export function workerKeyOf(req: Request): string | null {
  for (const candidate of [getBearerTokenFromRequest(req), headerValue(req, "x-mcp-key")]) {
    if (candidate?.startsWith(WORKER_KEY_PREFIX)) return candidate;
  }
  return null;
}

/** Whether the URL carries a key-like query parameter (parsed from req.url, so no query parser is needed). */
export function hasQueryKey(req: Request): boolean {
  const url = req.originalUrl ?? req.url ?? "";
  const index = url.indexOf("?");
  if (index < 0) return false;
  const params = new URLSearchParams(url.slice(index + 1));
  return QUERY_KEY_PARAMS.some((name) => params.has(name));
}

let fallbackKeys: WorkerKeys | undefined;
/** The registered WorkerKeys, or a default one (the implementation is stateless). */
export function workerKeysService(): WorkerKeys {
  return getServices().workerKeys ?? (fallbackKeys ??= createWorkerKeys());
}

async function isAdministrator(req: Request, userId: number): Promise<boolean> {
  const models = (req as Request & { appManager?: { sequelize?: { models?: Record<string, any> } } }).appManager
    ?.sequelize?.models;
  const UserAP = models?.UserAP;
  if (!UserAP) return false;
  const row = await UserAP.findByPk(userId, { attributes: ["id", "isAdministrator"] });
  return Boolean(row?.get?.("isAdministrator") ?? row?.isAdministrator);
}

/**
 * Worker key → its AgentActor (an unknown, paused or revoked key → null, it does not fall back to the
 * session); otherwise the user of the cookie or JWT (AuthService) → UserActor; otherwise null.
 */
export async function resolveActorFromRequest(req: Request): Promise<Actor | null> {
  const workerKey = workerKeyOf(req);
  if (workerKey) {
    return workerKeysService().resolve(workerKey);
  }

  try {
    const user = await getUserFromRequest(req);
    if (!user) return null;
    const userId = Number(user.id);
    if (!Number.isInteger(userId)) return null;
    if (user.delegate) return delegateActorOf(userId, user.delegate);
    return { type: "user", userId, isAdmin: await isAdministrator(req, userId) };
  } catch {
    return null;
  }
}
