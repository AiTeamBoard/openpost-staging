import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload, type SignOptions } from "jsonwebtoken";
import passwordHash from "password-hash";
import { Op } from "sequelize";
import { requireSecret } from "./secrets.js";
import { joinUsersGroup } from "../assistant/group.js";
import { AGENT_SESSION_TTL_S, delegateOfWorker } from "./agentLogin.js";
import type { Delegate } from "./workflow/contracts.js";

type RequestWithAuth = Request & {
  appManager?: {
    sequelize?: {
      models?: Record<string, any>;
    };
  };
  user?: AuthUser | null;
};

type ModelRecord = Record<string, unknown>;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  timezone: string;
  language: string;
  /** Set for an agent's browser session (services/agentLogin.ts): it is this person, through that agent. */
  delegate?: Delegate;
}

export interface LoginResult {
  success: boolean;
  token: string | null;
  user: AuthUser | null;
  error: string | null;
}

interface TelegramUserPayload {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
}

interface TelegramInitDataPayload {
  user: TelegramUserPayload;
  authDate: number;
}

const DAY_IN_SECONDS = 24 * 60 * 60;
/** Tolerated difference between Telegram's clock and ours. */
const CLOCK_SKEW_SECONDS = 5 * 60;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function parseBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }

  const value = Array.isArray(authorizationHeader) ? authorizationHeader[0] : authorizationHeader;
  const [scheme, token] = value.split(" ");

  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) {
    return null;
  }

  return token.trim();
}

function toRecord(instance: unknown): ModelRecord | null {
  if (!instance) {
    return null;
  }

  if (typeof instance === "object" && instance !== null && "toJSON" in instance) {
    const raw = (instance as { toJSON: () => unknown }).toJSON();
    return (raw ?? null) as ModelRecord | null;
  }

  return instance as ModelRecord;
}

function getJwtSecret(): string {
  return requireSecret("JWT_SECRET", "SECRET");
}

function getJwtExpiresIn(): SignOptions["expiresIn"] {
  return (process.env.JWT_EXPIRES_IN as SignOptions["expiresIn"] | undefined) ?? "30d";
}

function signToken(userId: number): string {
  return jwt.sign({ userId }, getJwtSecret(), { expiresIn: getJwtExpiresIn() });
}

/** The web session of an agent acting for this person: the JWT names the agent, which is re-checked on each use. */
export function signAgentSession(userId: number, workerId: string): string {
  return jwt.sign({ userId, agent: workerId }, getJwtSecret(), { expiresIn: AGENT_SESSION_TTL_S });
}

function verifyToken(token: string): (JwtPayload & { userId: number; agent?: unknown }) | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret()) as JwtPayload & {
      userId?: unknown;
    };

    const userId = toNumber(decoded.userId);
    if (userId === null) {
      return null;
    }

    return {
      ...decoded,
      userId,
    };
  } catch {
    return null;
  }
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/**
 * Users are adminizer's `UserAP`: `fullName` is the name, `locale` the language. The public
 * shape (`AuthUser`) keeps the fields the web app and GraphQL clients already use.
 * Deleted or blocked accounts get no session, the same as on adminizer's login page.
 */
export function normalizeUser(record: ModelRecord | null): AuthUser | null {
  if (!record || record.isDeleted === true || record.isActive === false) {
    return null;
  }

  const id = toNumber(record.id);
  const login = nonEmpty(record.login);
  const email = nonEmpty(record.email) ?? login;
  const name = nonEmpty(record.fullName) ?? login;
  const timezone = nonEmpty(record.timezone) ?? "UTC";
  const language = nonEmpty(record.locale) ?? "ru";

  if (id === null || !email || !name) {
    return null;
  }

  return {
    id: String(id),
    email,
    name,
    timezone,
    language,
  };
}

function getModel(req: RequestWithAuth, modelName: string): any {
  const model = req.appManager?.sequelize?.models?.[modelName];
  if (!model) {
    throw new Error(`Model ${modelName} is not registered`);
  }
  return model;
}

function getUserModel(req: RequestWithAuth): any {
  return getModel(req, "UserAP");
}

/** Adminizer's scheme (controllers/login.js): the hash of login + password + AP_PASSWORD_SALT. */
export function hashPassword(login: string, password: string): string {
  return passwordHash.generate(login + password + process.env.AP_PASSWORD_SALT);
}

function verifyPassword(login: string, password: string, storedHash: unknown): boolean {
  if (typeof storedHash !== "string" || !storedHash) {
    return false;
  }

  return passwordHash.verify(login + password + process.env.AP_PASSWORD_SALT, storedHash);
}

async function resolveUserByToken(req: RequestWithAuth, token: string): Promise<AuthUser | null> {
  const decoded = verifyToken(token);
  if (!decoded) {
    return null;
  }

  const user = normalizeUser(toRecord(await getUserModel(req).findByPk(decoded.userId)));
  if (!user || decoded.agent === undefined) return user;
  const delegate = await delegateOfWorker(decoded.agent);
  if (!delegate || delegate.ownerId !== decoded.userId) return null;
  return { ...user, delegate: { workerId: delegate.workerId, allowedProjectIds: delegate.allowedProjectIds } };
}

export const AUTH_COOKIE_NAME = "openpost_token";

export function getBearerTokenFromRequest(req: Request): string | null {
  return parseBearerToken(req.headers.authorization);
}

function getCookieTokenFromRequest(req: Request): string | null {
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const value = cookies?.[AUTH_COOKIE_NAME];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// Resolve the auth token from the httpOnly cookie first (web/SSR flow), then
// fall back to the Authorization Bearer header (API compatibility).
export function getTokenFromRequest(req: Request): string | null {
  return getCookieTokenFromRequest(req) ?? getBearerTokenFromRequest(req);
}

/**
 * Tokens other than the JWT, by prefix: the device tokens of the mobile app (`opm_…`,
 * layers/app-openpost-mobile-api) sign a request in on par with the JWT. A token with a registered
 * prefix is answered by its resolver only: unknown or revoked → null (401), never the JWT check.
 */
export type TokenResolver = (token: string, req: Request) => Promise<AuthUser | null>;
const tokenResolvers = new Map<string, TokenResolver>();

/**
 * Consulted only when the request carries no token at all (no cookie, no bearer): a URL that signs
 * itself in, such as the short-lived signed media link of the mobile app (a `<video>` cannot send a header).
 */
export type RequestAuthenticator = (req: Request) => Promise<AuthUser | null>;
const requestAuthenticators: RequestAuthenticator[] = [];

/** Registers a token kind by its prefix (e.g. `opm_`). Returns the unregister function. */
export function registerTokenResolver(prefix: string, resolver: TokenResolver): () => void {
  if (!prefix || prefix.startsWith("eyJ")) throw new Error(`Bad token prefix: ${prefix}`);
  tokenResolvers.set(prefix, resolver);
  return () => {
    if (tokenResolvers.get(prefix) === resolver) tokenResolvers.delete(prefix);
  };
}

/** Registers a tokenless authenticator (signed URLs). Returns the unregister function. */
export function registerRequestAuthenticator(authenticator: RequestAuthenticator): () => void {
  requestAuthenticators.push(authenticator);
  return () => {
    const index = requestAuthenticators.indexOf(authenticator);
    if (index >= 0) requestAuthenticators.splice(index, 1);
  };
}

export async function getUserFromRequest(req: Request): Promise<AuthUser | null> {
  const request = req as RequestWithAuth;
  if (request.user) {
    return request.user;
  }

  const token = getTokenFromRequest(req);
  if (!token) {
    for (const authenticate of requestAuthenticators) {
      const user = await authenticate(req);
      if (user) return user;
    }
    return null;
  }

  for (const [prefix, resolve] of tokenResolvers) {
    if (token.startsWith(prefix)) return resolve(token, req);
  }

  return resolveUserByToken(request, token);
}

export async function requireUserFromRequest(req: Request): Promise<AuthUser> {
  const user = await getUserFromRequest(req);
  if (!user) {
    throw new Error("Authentication required");
  }

  return user;
}

export function optionalAuthMiddleware(req: Request, _res: Response, next: NextFunction): void {
  void getUserFromRequest(req)
    .then((user) => {
      (req as RequestWithAuth).user = user;
      next();
    })
    .catch(() => {
      (req as RequestWithAuth).user = null;
      next();
    });
}

/** Signs in by email or by the adminizer login, with the password of the adminizer account. */
export async function login(req: Request, email: string, password: string): Promise<LoginResult> {
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const normalizedPassword = typeof password === "string" ? password : "";

  if (!normalizedEmail || !normalizedPassword) {
    return {
      success: false,
      token: null,
      user: null,
      error: "Email and password are required",
    };
  }

  const found = await getUserModel(req as RequestWithAuth).findOne({
    where: { [Op.or]: [{ email: normalizedEmail }, { login: normalizedEmail }] },
  });
  const record = toRecord(found);
  const accountLogin = typeof record?.login === "string" ? record.login : "";

  if (!record || !verifyPassword(accountLogin, normalizedPassword, record.passwordHashed)) {
    return {
      success: false,
      token: null,
      user: null,
      error: "Invalid credentials",
    };
  }

  const user = normalizeUser(record);
  if (!user) {
    return {
      success: false,
      token: null,
      user: null,
      error: "User record is invalid",
    };
  }

  return {
    success: true,
    token: signToken(Number(user.id)),
    user,
    error: null,
  };
}

function parseTelegramInitData(initData: string): TelegramInitDataPayload | null {
  if (!initData || typeof initData !== "string") {
    return null;
  }

  const params = new URLSearchParams(initData);
  const userValue = params.get("user");
  const authDate = params.get("auth_date");

  if (!userValue || !authDate) {
    return null;
  }

  try {
    const parsedUser = JSON.parse(userValue) as TelegramUserPayload;
    const authDateNumber = Number(authDate);
    if (!Number.isFinite(authDateNumber) || !Number.isSafeInteger(parsedUser?.id) || parsedUser.id <= 0) {
      return null;
    }

    return {
      user: parsedUser,
      authDate: authDateNumber,
    };
  } catch {
    return null;
  }
}

/**
 * Mini App signature: HMAC-SHA256 of the sorted `key=value` lines (every field but `hash`),
 * keyed with HMAC-SHA256("WebAppData", bot token).
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function hasValidTelegramSignature(initData: string, botToken: string): boolean {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) {
    return false;
  }

  // A repeated key could make the signed value differ from the one params.get() returns.
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) {
    return false;
  }

  const dataCheckString = keys
    .filter((key) => key !== "hash")
    .sort()
    .map((key) => `${key}=${params.get(key)}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secretKey).update(dataCheckString).digest();

  return timingSafeEqual(expected, Buffer.from(hash, "hex"));
}

function buildTelegramUserName(user: TelegramUserPayload): string {
  const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  if (fullName) {
    return fullName;
  }

  if (user.username) {
    return user.username;
  }

  return `Telegram ${user.id}`;
}

export async function loginWithTelegram(req: Request, initData: string): Promise<LoginResult> {
  const fail = (error: string): LoginResult => ({ success: false, token: null, user: null, error });

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    return fail("TELEGRAM_BOT_TOKEN is not configured");
  }

  const parsed = parseTelegramInitData(initData);
  if (!parsed) {
    return fail("Invalid Telegram initData");
  }

  if (!hasValidTelegramSignature(initData, botToken)) {
    return fail("Invalid Telegram signature");
  }

  const age = Math.floor(Date.now() / 1000) - parsed.authDate;
  if (age > DAY_IN_SECONDS || age < -CLOCK_SKEW_SECONDS) {
    return fail("Telegram auth data is expired");
  }

  const UserAP = getUserModel(req as RequestWithAuth);
  const telegramLogin = `telegram_${parsed.user.id}`;

  let userInstance = await UserAP.findOne({
    where: { login: telegramLogin },
  });

  if (!userInstance) {
    // No password sign-in for these accounts: the hash is of a random password nobody knows.
    userInstance = await UserAP.create({
      login: telegramLogin,
      email: `${telegramLogin}@openpost.local`,
      fullName: buildTelegramUserName(parsed.user),
      passwordHashed: hashPassword(telegramLogin, randomUUID()),
      timezone: "UTC",
      locale: "ru",
      isActive: true,
      isAdministrator: false,
      isConfirmed: true,
    });
    // The assistant's access token reaches a new person through adminizer's group «OpenPost users».
    const appManager = (req as RequestWithAuth).appManager;
    if (appManager) await joinUsersGroup(appManager as never, Number(userInstance.id));
  }

  const user = normalizeUser(toRecord(userInstance));
  if (!user) {
    return {
      success: false,
      token: null,
      user: null,
      error: "Cannot build user from Telegram payload",
    };
  }

  return {
    success: true,
    token: signToken(Number(user.id)),
    user,
    error: null,
  };
}
