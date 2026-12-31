import express, { type Request, type Response, type Router } from "express";
import { POWCaptcha } from "adminizer";
import { getBearerTokenFromRequest, getUserFromRequest, login, normalizeUser, type AuthUser } from "../../app-openpost/services/AuthService.js";
import { getServices } from "../../app-openpost/services/registry.js";
import { SERVER_VERSION } from "../../app-openpost/services/live/version.js";
import { ProjectModel } from "../../app-openpost/models/Project.js";
import { parseId } from "../../app-openpost/models/ids.js";
import { WorkflowError, type UserActor } from "../../app-openpost/services/workflow/contracts.js";
import {
  DEVICE_ON_REQUEST,
  DEVICE_TOKEN_PREFIX,
  deviceDTO,
  deviceInfoOf,
  issueDeviceToken,
  loadUserRow,
  PUSH_TOKEN_MAX,
  setPushToken,
  type RequestWithDevice,
  type UserRow,
} from "../lib/devices.js";
import { ERROR_STATUS, MobileError } from "../lib/errors.js";
import { pushConfigured } from "../lib/push/index.js";
import { consumePairingCode, linkPairingDevice } from "../lib/pairing.js";
import { playUrlTtlSeconds, signPath } from "../lib/signedUrl.js";
import { Op } from "sequelize";
import { assistantAvailable, openAssistantSession, SessionError, type OpenedSession } from "../../app-openpost/assistant/session.js";
import { AGENT_PROXY_BASE, proxyAgent } from "./assistantProxy.js";

/**
 * The connection part of the OpenPost app (protocol 1) at `/api/mobile`. Data itself goes through
 * GraphQL v2 (`/graphql`, `/graphql/live`) with the device token as a bearer — see README.md.
 *
 * Every answer is `{result}` or `{error: {code, message, retryable}}` with `X-Mobile-Protocol: 1`.
 */
export const PROTOCOL_VERSION = 1;

const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_FAILURES = 10;
const PAIR_FAILURES = 20;

type Lang = "ru" | "en";

function langOf(req: Request): Lang {
  const raw = String(req.query.lang ?? req.headers["accept-language"] ?? "ru").toLowerCase();
  return raw.startsWith("en") ? "en" : "ru";
}

const say = (lang: Lang) => (ru: string, en: string) => (lang === "en" ? en : ru);

export function send(res: Response, result: unknown, status = 200): void {
  res.setHeader("X-Mobile-Protocol", String(PROTOCOL_VERSION));
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json({ result });
}

export function fail(res: Response, error: unknown, lang: Lang = "ru"): void {
  const e = toMobileError(error, lang);
  res.setHeader("X-Mobile-Protocol", String(PROTOCOL_VERSION));
  res.setHeader("Cache-Control", "no-store");
  if (e.opts.retryAfterSeconds) res.setHeader("Retry-After", String(e.opts.retryAfterSeconds));
  res.status(ERROR_STATUS[e.code]).json({
    error: {
      code: e.code,
      message: e.message,
      retryable: e.opts.retryable ?? (e.code === "unavailable" || e.code === "rate_limited" || e.code === "internal"),
      ...(e.opts.details !== undefined ? { details: e.opts.details } : {}),
    },
  });
}

function toMobileError(error: unknown, lang: Lang): MobileError {
  if (error instanceof MobileError) return error;
  const t = say(lang);
  if (error instanceof WorkflowError) {
    if (error.code === "NOT_FOUND") return new MobileError("not_found", t("Не найдено", "Not found"));
    if (error.code === "FORBIDDEN") return new MobileError("forbidden", error.message);
    if (error.code === "VALIDATION") return new MobileError("invalid", error.message);
  }
  console.error("[openpost/mobile-api]", error);
  return new MobileError("internal", t("Ошибка сервера", "Server error"));
}

function isSecure(req: Request): boolean {
  if (req.secure) return true;
  const forwarded = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
  if (forwarded === "https") return true;
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/** The address the app should use: PUBLIC_URL, else what this request came to. */
export function serverUrlOf(req: Request): string {
  const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() || req.protocol || "http";
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
  return `${proto}://${host}`;
}

export function serverName(): string {
  return process.env.OPENPOST_SERVER_NAME?.trim() || "OpenPost";
}

export function captchaEnabled(): boolean {
  return process.env.MOBILE_LOGIN_CAPTCHA !== "off";
}

function httpsRequired(): boolean {
  return process.env.NODE_ENV === "production" && process.env.MOBILE_API_ALLOW_HTTP !== "true";
}

type Failures = Map<string, { count: number; since: number }>;

function guardAttempts(failures: Failures, key: string, limit: number, lang: Lang): void {
  const seen = failures.get(key);
  if (seen && Date.now() - seen.since < LOGIN_WINDOW_MS && seen.count >= limit) {
    const retryAfterSeconds = Math.max(1, Math.ceil((seen.since + LOGIN_WINDOW_MS - Date.now()) / 1000));
    throw new MobileError("rate_limited", say(lang)("Слишком много попыток, попробуйте позже", "Too many attempts, try later"), {
      retryAfterSeconds,
      retryable: true,
    });
  }
}

function countFailure(failures: Failures, key: string): void {
  const now = Date.now();
  const prev = failures.get(key);
  failures.set(key, prev && now - prev.since < LOGIN_WINDOW_MS ? { ...prev, count: prev.count + 1 } : { count: 1, since: now });
  if (failures.size > 10_000) {
    for (const [k, v] of failures) if (now - v.since >= LOGIN_WINDOW_MS) failures.delete(k);
  }
}

function userDTO(user: AuthUser, row: UserRow | null) {
  return {
    id: Number(user.id),
    login: typeof row?.login === "string" ? row.login : null,
    email: user.email,
    name: user.name,
    timezone: user.timezone,
    language: user.language,
    isAdministrator: Boolean(row?.isAdministrator),
  };
}

async function projectsOf(user: AuthUser, row: UserRow | null) {
  const actor: UserActor = { type: "user", userId: Number(user.id), isAdmin: Boolean(row?.isAdministrator) };
  const ids = await getServices().access.projectIdsFor(actor);
  const rows = await ProjectModel.findAll({
    where: ids === null ? {} : { id: { [Op.in]: ids.length ? ids : ["00000000-0000-0000-0000-000000000000"] } },
    attributes: ["id", "name", "ownerId", "timezone"],
    order: [["name", "ASC"]],
  });
  return rows.map((p) => ({
    id: String(p.id),
    name: p.name,
    timezone: p.timezone,
    own: Number(p.ownerId) === Number(user.id),
  }));
}

/** The session of a request with a device token: its user and device, else 401. */
async function sessionOf(req: Request, lang: Lang) {
  const token = getBearerTokenFromRequest(req);
  if (!token || !token.startsWith(DEVICE_TOKEN_PREFIX)) {
    throw new MobileError("unauthorized", say(lang)("Войдите снова", "Sign in again"));
  }
  const user = await getUserFromRequest(req).catch(() => null);
  const device = (req as RequestWithDevice)[DEVICE_ON_REQUEST];
  if (!user || !device) throw new MobileError("unauthorized", say(lang)("Войдите снова", "Sign in again"));
  return { user, device };
}

async function tokenAnswer(user: UserRow, device: { token: string; device: { id: string } }, authUser: AuthUser, req: Request) {
  const row = await loadUserRow(Number(user.id));
  return {
    token: device.token,
    deviceId: String(device.device.id),
    protocolVersion: PROTOCOL_VERSION,
    server: { name: serverName(), url: serverUrlOf(req), version: SERVER_VERSION },
    user: userDTO(authUser, row),
    projects: await projectsOf(authUser, row),
  };
}

export interface MobileRouterDeps {
  /** The running adminizer (its AI routes carry the assistant); absent or null → the assistant is off here. */
  adminizer?: () => any | undefined;
}

export function createMobileApiRouter(deps: MobileRouterDeps = {}): Router {
  const router = express.Router();
  router.use(express.json({ limit: "64kb" }));
  const captcha = new POWCaptcha();
  const loginFailures: Failures = new Map();
  const pairFailures: Failures = new Map();

  const guardHttps = (req: Request, lang: Lang) => {
    if (httpsRequired() && !isSecure(req)) throw new MobileError("https_required", say(lang)("Нужно подключение по https", "Use https"));
  };

  router.get("/about", (req, res) => {
    send(res, {
      name: serverName(),
      product: "openpost",
      version: SERVER_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      url: serverUrlOf(req),
      captcha: captchaEnabled(),
      graphql: "/graphql",
      live: "/graphql/live",
      // Per-server capability. The GraphQL mutations still enforce project access and revision checks.
      postWorkflow: 1,
      // Additive (protocol stays 1): the server has the assistant on. Whether this person may use it is the
      // session's answer (403), since rights are adminizer's groups.
      assistant: assistantAvailable(deps.adminizer?.()),
      // Additive: the server can send push (FCM credentials are set). False → the app need not ask for the
      // notification permission on this server's account.
      push: pushConfigured(),
    });
  });

  router.get("/auth/challenge", async (req, res) => {
    const lang = langOf(req);
    try {
      const task = captchaEnabled() ? await captcha.getJob(`mobile-login:${req.ip}`) : null;
      send(res, { task });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /** `{login, password, captchaSolution?, device: {name, platform, appVersion?}}` → a device token. */
  router.post("/auth/login", async (req, res) => {
    const lang = langOf(req);
    const t = say(lang);
    try {
      guardHttps(req, lang);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const loginName = typeof body.login === "string" ? body.login.trim() : typeof body.email === "string" ? body.email.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const device = deviceInfoOf(body.device);
      if (!loginName || !password || loginName.length > 200 || password.length > 500 || !device) {
        throw new MobileError("invalid", t("Нужны логин, пароль и устройство", "Login, password and device are required"));
      }
      const key = `${req.ip}|${loginName.toLowerCase()}`;
      guardAttempts(loginFailures, key, LOGIN_FAILURES, lang);

      if (captchaEnabled()) {
        const solution = typeof body.captchaSolution === "string" ? body.captchaSolution : "";
        if (!solution || !captcha.check(solution, `mobile-login:${req.ip}`)) {
          throw new MobileError("captcha_invalid", t("Проверка не пройдена, попробуйте ещё раз", "The check failed, try again"), {
            retryable: true,
          });
        }
      }

      const result = await login(req, loginName, password);
      if (!result.success || !result.user) {
        countFailure(loginFailures, key);
        throw new MobileError("invalid_credentials", t("Неверный логин или пароль", "Wrong login or password"));
      }
      loginFailures.delete(key);
      const row = await loadUserRow(Number(result.user.id));
      if (!row) throw new MobileError("invalid_credentials", t("Неверный логин или пароль", "Wrong login or password"));
      const issued = await issueDeviceToken(row, device, "password");
      send(res, await tokenAnswer(row, issued, result.user, req));
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /** `{code, device}` → a device token. The code comes from the web's QR («Подключить приложение»). */
  router.post("/auth/pair", async (req, res) => {
    const lang = langOf(req);
    const t = say(lang);
    try {
      guardHttps(req, lang);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const device = deviceInfoOf(body.device);
      if (typeof body.code !== "string" || !body.code.trim() || !device) {
        throw new MobileError("invalid", t("Нужны код и устройство", "Code and device are required"));
      }
      const key = String(req.ip);
      guardAttempts(pairFailures, key, PAIR_FAILURES, lang);
      const taken = await consumePairingCode(body.code);
      const row = taken ? await loadUserRow(taken.ownerId) : null;
      const authUser = normalizeUser(row);
      if (!taken || !row || !authUser) {
        countFailure(pairFailures, key);
        throw new MobileError(
          "invalid_code",
          t("Код не подходит: он неверный, уже использован или истёк. Откройте «Подключить приложение» и возьмите новый.",
            "The code is wrong, used or expired. Open «Connect the app» and take a new one."),
        );
      }
      const issued = await issueDeviceToken(row, device, "pairing");
      await linkPairingDevice(taken.id, String(issued.device.id));
      send(res, await tokenAnswer(row, issued, authUser, req));
    } catch (error) {
      fail(res, error, lang);
    }
  });

  router.post("/auth/logout", async (req, res) => {
    const lang = langOf(req);
    try {
      const { device } = await sessionOf(req, lang);
      await device.destroy();
      send(res, { ok: true });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /**
   * `{token}` — the FCM registration token of this install, for the device that signed in. Called after
   * sign-in and whenever FCM rotates the token. → `{ok, enabled}`: `enabled` false = this server has no FCM
   * credentials (the token is kept; push starts working when they are added).
   */
  router.put("/devices/me/push", async (req, res) => {
    const lang = langOf(req);
    try {
      const { device } = await sessionOf(req, lang);
      const token = typeof (req.body as Record<string, unknown> | undefined)?.token === "string" ? String((req.body as Record<string, unknown>).token).trim() : "";
      if (!token || token.length > PUSH_TOKEN_MAX) {
        throw new MobileError("invalid", say(lang)("Нужен токен уведомлений", "A push token is required"));
      }
      await setPushToken(device, token);
      send(res, { ok: true, enabled: pushConfigured() });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /** Stops push to this device (the person turned notifications off); the sign-in stays. */
  router.delete("/devices/me/push", async (req, res) => {
    const lang = langOf(req);
    try {
      const { device } = await sessionOf(req, lang);
      await setPushToken(device, null);
      send(res, { ok: true });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  router.get("/me", async (req, res) => {
    const lang = langOf(req);
    try {
      const { user, device } = await sessionOf(req, lang);
      const row = await loadUserRow(Number(user.id));
      const isAdministrator = Boolean(row?.isAdministrator);
      send(res, {
        user: userDTO(user, row),
        rights: {
          // A device token is its person: it reviews and approves, unlike an agent's key.
          approve: true,
          // Administrators see every project of the server.
          allProjects: isAdministrator,
          administrator: isAdministrator,
        },
        device: deviceDTO(device),
        projects: await projectsOf(user, row),
        server: { name: serverName(), url: serverUrlOf(req), version: SERVER_VERSION, protocolVersion: PROTOCOL_VERSION },
      });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /**
   * Opens adminizer's session for the person behind the device token. The same check as the web door
   * (`openAssistantSession`): the assistant must be on, and the person's group must carry its right.
   * Throws MobileError: 401 dead token, 403 not allowed, 503 off.
   */
  const openFor = async (req: Request, lang: Lang): Promise<OpenedSession> => {
    const { user } = await sessionOf(req, lang);
    try {
      return await openAssistantSession(deps.adminizer?.(), user, { lang });
    } catch (error) {
      if (error instanceof SessionError) {
        throw new MobileError(error.code === "assistant_off" ? "unavailable" : "forbidden", error.message, { retryable: false });
      }
      throw error;
    }
  };

  /**
   * The assistant's door for the app, asked first: may this person use it, and where are its routes. Nothing
   * secret in the answer — the app reaches the agent through `base` (see assistantProxy.ts) with its device token.
   * → {transport: "mobile-proxy", model, title, base}. 401 dead token, 403 not allowed (the words say whom to ask),
   * 503 off.
   */
  router.post("/assistant/session", async (req, res) => {
    const lang = langOf(req);
    try {
      const opened = await openFor(req, lang);
      send(res, {
        transport: "mobile-proxy",
        model: opened.model,
        title: say(lang)("Ассистент OpenPost", "OpenPost assistant"),
        base: AGENT_PROXY_BASE,
      });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /**
   * The agent's routes for the chat — status, history, conversations, runs and a run's event stream — as the person
   * behind the device token; adminizer's session is opened per request and never leaves the server. The answers are
   * the agent's own (not the `{result}` envelope); a refusal of this door is the envelope. See assistantProxy.ts.
   */
  router.all("/assistant/agent/*", async (req, res) => {
    const lang = langOf(req);
    try {
      const opened = await openFor(req, lang);
      await proxyAgent(req, res, opened, req.path.slice("/assistant/agent/".length).replace(/\/+$/, ""), lang);
    } catch (error) {
      if (res.headersSent) res.destroy();
      else fail(res, error, lang);
    }
  });

  /**
   * `GET /media/:id/url?variant=original|preview|storyboard|play` → `{url, expiresAt, variant}`: a link the player
   * opens without headers. The file must be visible to the person (404 otherwise). `play` = whatever starts fastest:
   * the light copy when it is ready, else the original; `variant` in the answer says which one was signed.
   */
  router.get("/media/:id/url", async (req, res) => {
    const lang = langOf(req);
    try {
      const { user, device } = await sessionOf(req, lang);
      const id = parseId(req.params.id);
      if (!id) throw new MobileError("not_found", say(lang)("Не найдено", "Not found"));
      const row = await loadUserRow(Number(user.id));
      const actor: UserActor = { type: "user", userId: Number(user.id), isAdmin: Boolean(row?.isAdministrator) };
      const media = await getServices().media.get(actor, id);
      const asked = String(req.query.variant ?? "original");
      if (!["original", "preview", "storyboard", "play"].includes(asked)) {
        throw new MobileError("invalid", "variant: original | preview | storyboard | play");
      }
      const variant = asked === "play" ? (media.kind === "video" && media.av?.proxy ? "preview" : "original") : asked;
      const path = variant === "original" ? `/media/${media.id}` : `/media/${media.id}/${variant}`;
      const signed = signPath(path, String(device.id), asked === "play" ? { ttlSeconds: playUrlTtlSeconds() } : {});
      send(res, {
        url: `${serverUrlOf(req)}${signed.url}`,
        path: signed.url,
        expiresAt: signed.expiresAt.toISOString(),
        variant,
        mimeType: media.mimeType,
        kind: media.kind,
      });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  /** `GET /live/url` → a signed `/graphql/live` link for a browser EventSource (it cannot send a header). */
  router.get("/live/url", async (req, res) => {
    const lang = langOf(req);
    try {
      const { device } = await sessionOf(req, lang);
      const signed = signPath("/graphql/live", String(device.id));
      send(res, { url: `${serverUrlOf(req)}${signed.url}`, path: signed.url, expiresAt: signed.expiresAt.toISOString() });
    } catch (error) {
      fail(res, error, lang);
    }
  });

  router.use((req, res) => fail(res, new MobileError("not_found", say(langOf(req))("Нет такого метода", "No such method")), langOf(req)));

  return router;
}
