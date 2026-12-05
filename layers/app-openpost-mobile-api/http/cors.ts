import type { NextFunction, Request, Response } from "express";

/**
 * CORS for the app's web (wasm) build, served from another origin: the GraphQL endpoint, the live
 * stream, media and uploads, and the mobile API itself. Only bearer requests are served cross-origin:
 * a request carrying cookies gets no CORS headers (the web app is same-origin and needs none), and
 * `Access-Control-Allow-Origin: *` never lets a browser attach cookies anyway. The cookie-only web part
 * of the mobile API (`/api/mobile/web/…`) is never cross-origin.
 */
export function isCorsPath(path: string): boolean {
  if (path.startsWith("/api/mobile/web/") || path === "/api/mobile/web") return false;
  return (
    path === "/graphql" ||
    path === "/graphql/live" ||
    path === "/graphql/live/status" ||
    path.startsWith("/media/") ||
    path === "/api/media/upload" ||
    path.startsWith("/api/mobile/")
  );
}

export const CORS_ALLOW_HEADERS =
  "Authorization, Content-Type, Accept, Accept-Language, Range, If-Range, If-None-Match, Last-Event-ID, Cache-Control";
export const CORS_EXPOSE_HEADERS =
  "Content-Range, Accept-Ranges, Content-Length, Content-Type, Content-Disposition, ETag, Retry-After, X-Mobile-Protocol";

export function mobileCors(req: Request, res: Response, next: NextFunction): void {
  const path = (req.originalUrl ?? req.url ?? "").split("?")[0];
  if (!isCorsPath(path)) return next();
  // A preflight never carries cookies; the real request does when the page is same-origin.
  if (req.method !== "OPTIONS" && req.headers.cookie) return next();
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
  if (req.method !== "OPTIONS") return next();
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  res.setHeader("Access-Control-Max-Age", "600");
  res.status(204).end();
}

/**
 * Moves the last middleware of [app] to just after Express's own `query` and `expressInit`: the
 * routes of /media and /graphql/live are mounted by app-openpost before this layer. Never before those
 * two — without `expressInit` a request has no `path` and no `res.json`.
 */
export function moveAfterExpressInit(app: any): boolean {
  const stack: any[] | undefined = app?._router?.stack;
  if (!stack || stack.length < 2) return false;
  const layer = stack.pop();
  const init = stack.findIndex((l) => l?.name === "expressInit");
  stack.splice(init >= 0 ? init + 1 : stack.length, 0, layer);
  return true;
}
