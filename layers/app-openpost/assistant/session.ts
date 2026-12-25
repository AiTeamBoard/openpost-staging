import express, { type Request, type Response, type Router } from "express";
import jwt from "jsonwebtoken";
import { AUTH_COOKIE_NAME, getUserFromRequest, type AuthUser } from "../services/AuthService.js";
import { ASSISTANT_TOKEN, OPENPOST_ASSISTANT_ID } from "./ids.js";

/**
 * `POST /api/assistant/session` — how the v2 chat gets into adminizer's assistant routes (cloud-panel's
 * `assistant.session`). The web session (`openpost_token`) is exchanged for a short `adminizer_jwt`, and the
 * chat then talks to `<routePrefix>/api/ai-assistant/agent/openpost-assistant/…` directly.
 *
 * Why not an MCP tool, and why cookie-only: a personal API key or a device token must not mint console
 * sessions, so this answers a signed-in web session only (never a bearer), JSON bodies only, matching Origin.
 *
 * What the cookie is: the same JWT adminizer's own login sets ({id, login, isAdministrator}, adminizer's secret),
 * but valid one hour instead of two weeks and sent by the browser only under `<routePrefix>/api/ai-assistant` —
 * so it never reaches the rest of adminizer from the chat. Whoever copies it out by hand can still present it to
 * other `/admin` routes, where a non-administrator holds no token (the group «OpenPost users» carries only the
 * assistant's one, group.ts).
 */

export const SESSION_PATH = "/api/assistant";
export const SESSION_TTL_SECONDS = 60 * 60;
export const ADMINIZER_COOKIE = "adminizer_jwt";

export interface SessionDeps {
  /** The signed-in web user, or null. Defaults to the cookie of the web session. */
  authenticate?: (req: Request) => Promise<AuthUser | null>;
  /** The running adminizer; resolved per request (it may be absent when the assistant is off). */
  adminizer: () => any | undefined;
  secureCookie?: boolean;
  now?: () => number;
}

type ErrorCode = "unauthorized" | "forbidden" | "assistant_off" | "invalid";

const STATUS: Record<ErrorCode, number> = { unauthorized: 401, forbidden: 403, assistant_off: 503, invalid: 400 };

export class SessionError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
  }
}

export type Lang = "ru" | "en";

/** `?lang=` wins over Accept-Language; Russian unless English is asked for. */
export function langOf(req: Request): Lang {
  return String(req.query.lang ?? req.headers["accept-language"] ?? "ru").toLowerCase().startsWith("en") ? "en" : "ru";
}

const say = (lang: Lang, ru: string, en: string): string => (lang === "en" ? en : ru);

function send(res: Response, result: unknown): void {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ result });
}

function fail(res: Response, error: unknown): void {
  res.setHeader("Cache-Control", "no-store");
  if (error instanceof SessionError) {
    res.status(STATUS[error.code]).json({ error: { code: error.code, message: error.message } });
    return;
  }
  console.error("[openpost/assistant] session", error);
  res.status(500).json({ error: { code: "internal", message: "Ошибка сервера" } });
}

/** Adminizer's `routePrefix` of the running instance (`/admin` unless configured). */
export function routePrefixOf(adminizer: any): string {
  return String(adminizer?.config?.routePrefix ?? "/admin").replace(/\/+$/, "");
}

/** The cookie's path: the assistant's routes only. */
export function cookiePathOf(routePrefix: string): string {
  return `${routePrefix.replace(/\/+$/, "")}/api/ai-assistant`;
}

/** Where the chat talks to: the agent routes of this assistant. */
export function agentBaseOf(routePrefix: string): string {
  return `${cookiePathOf(routePrefix)}/agent/${OPENPOST_ASSISTANT_ID}`;
}

/** A request from another site's page is refused; one with no Origin (same-origin fetch, curl) passes. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The assistant answers on this server: switched on in adminizer's config and its model is registered. */
export function assistantAvailable(adminizer: any): boolean {
  return Boolean(adminizer?.config?.aiAssistant?.enabled && adminizer.aiAssistantHandler?.getModel?.(OPENPOST_ASSISTANT_ID));
}

export interface OpenedSession {
  /** adminizer's own JWT ({id, login, isAdministrator}, adminizer's secret), valid `ttlSeconds`. */
  token: string;
  routePrefix: string;
  /** The agent routes of this assistant, path only. */
  base: string;
  model: string;
  expiresAt: string;
  ttlSeconds: number;
}

/**
 * Lets a signed-in OpenPost person into adminizer's assistant routes: the assistant must be on, the adminizer
 * account must exist and not be expired, and its groups must carry the assistant's token (or it is an
 * administrator). Both front doors — the web cookie and the app's device token — end here, so they cannot
 * disagree about who is allowed. Throws SessionError (`assistant_off`, `forbidden`).
 */
export async function openAssistantSession(
  adminizer: any,
  user: { id: unknown },
  opts: { lang?: Lang; now?: () => number } = {},
): Promise<OpenedSession> {
  const lang = opts.lang ?? "ru";
  if (!assistantAvailable(adminizer)) {
    throw new SessionError("assistant_off", say(lang, "На этом сервере ассистент выключен — его включает администратор", "The assistant is switched off on this server — an administrator turns it on"));
  }

  // The adminizer account with its groups: the same record adminizer's own routes will see.
  const account = await adminizer.modelHandler.internal("auth").get("User").findOne({ where: { id: Number(user.id) } });
  const expired = account?.expires && Date.now() > Date.parse(account.expires);
  if (!account || expired) {
    throw new SessionError("forbidden", say(lang, "Аккаунт недоступен", "The account is not available"));
  }
  if (!(await adminizer.accessRightsHelper.checkPermission(ASSISTANT_TOKEN, account))) {
    throw new SessionError(
      "forbidden",
      say(
        lang,
        "Ассистент вам не выдан — попросите администратора добавить вас в группу «OpenPost users»",
        "The assistant is not enabled for you — ask an administrator to add you to the «OpenPost users» group",
      ),
    );
  }

  const routePrefix = routePrefixOf(adminizer);
  const token = jwt.sign(
    { id: account.id, login: account.login, isAdministrator: Boolean(account.isAdministrator) },
    String(adminizer.jwtSecret),
    { expiresIn: SESSION_TTL_SECONDS },
  );
  return {
    token,
    routePrefix,
    base: agentBaseOf(routePrefix),
    model: OPENPOST_ASSISTANT_ID,
    expiresAt: new Date((opts.now?.() ?? Date.now()) + SESSION_TTL_SECONDS * 1000).toISOString(),
    ttlSeconds: SESSION_TTL_SECONDS,
  };
}

export function createAssistantSessionRouter(deps: SessionDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: "1kb" }));

  router.post("/session", async (req: Request, res: Response) => {
    try {
      const lang = langOf(req);
      const signIn = say(lang, "Войдите в OpenPost в браузере", "Sign in to OpenPost in the browser");
      const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
      const cookie = cookies?.[AUTH_COOKIE_NAME];
      if (typeof cookie !== "string" || !cookie.trim()) throw new SessionError("unauthorized", signIn);
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        throw new SessionError("invalid", "Content-Type: application/json");
      }
      if (!sameOrigin(req)) throw new SessionError("forbidden", "Cross-origin request");

      // The cookie wins over any bearer in getUserFromRequest: this is the web session's person.
      const user = await (deps.authenticate ?? getUserFromRequest)(req);
      if (!user) throw new SessionError("unauthorized", signIn);
      // An adminizer session would not end with the agent's permission.
      if (user.delegate) throw new SessionError("forbidden", say(lang, "Ассистент недоступен во входе агента", "The assistant is not available to an agent's sign-in"));

      const opened = await openAssistantSession(deps.adminizer(), user, { lang, now: deps.now });
      res.cookie(ADMINIZER_COOKIE, opened.token, {
        httpOnly: true,
        sameSite: "lax",
        secure: Boolean(deps.secureCookie),
        path: cookiePathOf(opened.routePrefix),
        maxAge: opened.ttlSeconds * 1000,
      });
      send(res, { base: opened.base, model: opened.model, expiresAt: opened.expiresAt, ttlSeconds: opened.ttlSeconds });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}

/** For `POST /auth/logout`: the chat's session goes with the web session. Safe without a session. */
export function clearAssistantSession(res: Response, adminizer: any): void {
  res.clearCookie(ADMINIZER_COOKIE, { path: cookiePathOf(routePrefixOf(adminizer)) });
}
