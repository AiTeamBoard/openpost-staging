import { timingSafeEqual } from "node:crypto";
import type { McpCallerResolver } from "@nodeknit/app-mcp";
import type { NextFunction, Request, Response } from "express";
import { hasQueryKey, headerKeyOf, workerKeyOf, workerKeysService } from "../services/actorFromRequest.js";
import { ADMIN_KEY_CALLER, callerOfAgent } from "./access.js";

/**
 * Callers of /mcp beyond what app-mcp checks itself (MCP_ADMIN_KEY in X-Mcp-Key):
 * - `Authorization: Bearer <MCP_ADMIN_KEY>` → the admin-key caller (SystemActor in the tools);
 * - `Authorization: Bearer opw_…` or `X-Mcp-Key: opw_…` → the worker's AgentActor (active workers only).
 * Keys are read from headers only. A request with a key in the query string resolves to nobody
 * (and never gets here in the first place: headerOnlyGuard answers 401).
 */

export const MCP_ENDPOINT = "/mcp";

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isAdminKey(key: string | null): boolean {
  const adminKey = process.env.MCP_ADMIN_KEY;
  return Boolean(adminKey && key && sameSecret(key, adminKey));
}

export function workerCallerResolver(): McpCallerResolver {
  return async (req: Request) => {
    if (hasQueryKey(req)) return null;
    if (isAdminKey(headerKeyOf(req))) return ADMIN_KEY_CALLER;
    const key = workerKeyOf(req);
    if (!key) return null;
    const actor = await workerKeysService().resolve(key);
    return actor ? callerOfAgent(actor) : null;
  };
}

function isMcpPath(req: Request): boolean {
  const path = (req.originalUrl ?? req.url ?? "").split("?")[0] ?? "";
  return path === MCP_ENDPOINT || path.startsWith(`${MCP_ENDPOINT}/`);
}

/**
 * 401 for any /mcp request carrying a key in the query string (`?mcp_key=`, `?key=`, `?token=`) —
 * even a valid one: the key goes in the `Authorization: Bearer` header. app-mcp itself would accept
 * `?mcp_key=`, so this must run before app-mcp's middleware (see installHeaderOnlyGuard).
 */
export function headerOnlyGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isMcpPath(req) || !hasQueryKey(req)) return next();
  res.status(401).json({
    error:
      "API keys are not accepted in the URL. Send the key in the `Authorization: Bearer <key>` header " +
      "(`X-Mcp-Key: <key>` also works). Treat a key sent in a URL as leaked and rotate it.",
  });
}

type RouterLayer = { handle: unknown; name?: string };
type ExpressLike = { use: (fn: unknown) => unknown; _router?: { stack: RouterLayer[] }; router?: { stack: RouterLayer[] } };

/** express' own layers that must stay in front (they set up req/res; `res.json` exists only after expressInit). */
const EXPRESS_BUILTIN_LAYERS = new Set(["query", "expressInit"]);

/**
 * Puts headerOnlyGuard in front of every middleware of the app, app-mcp's included.
 *
 * Why the stack splice: installMcp runs in AppOpenPost.mount(), after app-mcp has already
 * registered its /mcp middleware, so a plain `app.use` would come too late, and the app-mcp
 * submodule is not ours to change. Express keeps middleware in `app._router.stack` (v4;
 * `app.router.stack` in v5); the guard's layer is moved right after express' own `query`/
 * `expressInit` layers. The guard needs nothing from later middleware: it parses req.url itself.
 *
 * If the stack can't be found the guard stays appended (returns false) — query keys are still never
 * honoured for worker keys (the resolver ignores them), but app-mcp's own admin-key check would be.
 * Hence hardenResolveCaller below, applied too. The proper fix is a header-only option in app-mcp.
 */
export function installHeaderOnlyGuard(app: ExpressLike): boolean {
  app.use(headerOnlyGuard);
  const stack = app._router?.stack ?? app.router?.stack;
  if (!Array.isArray(stack)) return false;
  const index = stack.findIndex((layer) => layer.handle === headerOnlyGuard);
  if (index < 0) return false;
  const [layer] = stack.splice(index, 1);
  let insertAt = 0;
  while (insertAt < stack.length && EXPRESS_BUILTIN_LAYERS.has(stack[insertAt]?.name ?? "")) insertAt += 1;
  stack.splice(insertAt, 0, layer!);
  return true;
}

/**
 * Defence in depth: app-mcp's McpServer.resolveCaller checks MCP_ADMIN_KEY from the header *or*
 * `?mcp_key=`. Wrapping the instance method makes any request with a query key anonymous, whatever
 * the middleware order. Only this server instance is touched, not the module.
 */
export function hardenResolveCaller(server: { resolveCaller: (req: Request) => Promise<unknown> }): void {
  const marker = server as { __openpostHeaderOnly?: boolean };
  if (marker.__openpostHeaderOnly) return;
  const original = server.resolveCaller.bind(server);
  server.resolveCaller = async (req: Request) => (hasQueryKey(req) ? null : original(req));
  marker.__openpostHeaderOnly = true;
}
