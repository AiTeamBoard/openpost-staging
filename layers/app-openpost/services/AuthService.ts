import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload, type SignOptions } from "jsonwebtoken";
import passwordHash from "password-hash";
import { Op, type WhereOptions } from "sequelize";
import type { AuthOperation, AuthResult } from "@nodeknit/app-graphql";
import { requireSecret } from "./secrets.js";

type RequestWithAuth = Request & {
  appManager?: {
    sequelize?: {
      models?: Record<string, any>;
    };
  };
  user?: AuthUser | null;
  _openpostAuthCache?: AuthScopeCache;
};

type ModelRecord = Record<string, unknown>;

interface AuthScopeCache {
  projectIds?: number[];
  publicationIds?: number[];
  accountIds?: number[];
  rubricIds?: number[];
  variantIds?: number[];
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  timezone: string;
  language: string;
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

function toIdList(rows: unknown[]): number[] {
  return rows
    .map((row) => toRecord(row)?.id)
    .map((id) => toNumber(id))
    .filter((id): id is number => id !== null);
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

function verifyToken(token: string): (JwtPayload & { userId: number }) | null {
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
function normalizeUser(record: ModelRecord | null): AuthUser | null {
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

function getAuthCache(req: RequestWithAuth): AuthScopeCache {
  if (!req._openpostAuthCache) {
    req._openpostAuthCache = {};
  }

  return req._openpostAuthCache;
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

  const user = await getUserModel(req).findByPk(decoded.userId);
  return normalizeUser(toRecord(user));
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

export async function getUserFromRequest(req: Request): Promise<AuthUser | null> {
  const request = req as RequestWithAuth;
  if (request.user) {
    return request.user;
  }

  const token = getTokenFromRequest(req);
  if (!token) {
    return null;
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

export async function requireUserFromAuthorizationHeader(req: Request): Promise<AuthUser> {
  const token = getBearerTokenFromRequest(req);
  if (!token) {
    throw new Error("Authentication required");
  }

  const user = await resolveUserByToken(req as RequestWithAuth, token);
  if (!user) {
    throw new Error("Invalid authorization token");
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

async function getOwnedProjectIds(req: RequestWithAuth, userId: number): Promise<number[]> {
  const cache = getAuthCache(req);
  if (cache.projectIds) {
    return cache.projectIds;
  }

  const ProjectModel = getModel(req, "ProjectModel");
  const rows = await ProjectModel.findAll({
    where: { ownerId: userId },
    attributes: ["id"],
  });

  cache.projectIds = toIdList(rows);
  return cache.projectIds;
}

async function getOwnedPublicationIds(req: RequestWithAuth, userId: number): Promise<number[]> {
  const cache = getAuthCache(req);
  if (cache.publicationIds) {
    return cache.publicationIds;
  }

  const projectIds = await getOwnedProjectIds(req, userId);
  const PublicationModel = getModel(req, "PublicationModel");
  const rows = await PublicationModel.findAll({
    where: { projectId: { [Op.in]: projectIds } },
    attributes: ["id"],
  });

  cache.publicationIds = toIdList(rows);
  return cache.publicationIds;
}

async function getOwnedAccountIds(req: RequestWithAuth, userId: number): Promise<number[]> {
  const cache = getAuthCache(req);
  if (cache.accountIds) {
    return cache.accountIds;
  }

  const projectIds = await getOwnedProjectIds(req, userId);
  const AccountModel = getModel(req, "AccountModel");
  const rows = await AccountModel.findAll({
    where: { projectId: { [Op.in]: projectIds } },
    attributes: ["id"],
  });

  cache.accountIds = toIdList(rows);
  return cache.accountIds;
}

async function getOwnedRubricIds(req: RequestWithAuth, userId: number): Promise<number[]> {
  const cache = getAuthCache(req);
  if (cache.rubricIds) {
    return cache.rubricIds;
  }

  const projectIds = await getOwnedProjectIds(req, userId);
  const rows = await getModel(req, "RubricModel").findAll({
    where: { projectId: { [Op.in]: projectIds } },
    attributes: ["id"],
  });

  cache.rubricIds = toIdList(rows);
  return cache.rubricIds;
}

async function getOwnedVariantIds(req: RequestWithAuth, userId: number): Promise<number[]> {
  const cache = getAuthCache(req);
  if (cache.variantIds) {
    return cache.variantIds;
  }

  const publicationIds = await getOwnedPublicationIds(req, userId);
  const rows = await getModel(req, "PostVariantModel").findAll({
    where: { publicationId: { [Op.in]: publicationIds } },
    attributes: ["id"],
  });

  cache.variantIds = toIdList(rows);
  return cache.variantIds;
}

type OwnedIdsLoader = (req: RequestWithAuth, userId: number) => Promise<number[]>;

/** Reference fields of the OpenPost models and where the user's own ids of each come from. */
const OWNED_REFERENCES: Record<string, OwnedIdsLoader> = {
  projectId: getOwnedProjectIds,
  publicationId: getOwnedPublicationIds,
  accountId: getOwnedAccountIds,
  rubricId: getOwnedRubricIds,
  variantId: getOwnedVariantIds,
};

/**
 * A record is never moved to another user nor linked to someone else's record: every reference
 * the input sets (`ownerId`, `projectId`, `publicationId`, `accountId`, `rubricId`, `variantId`)
 * must point to the user's own. `null` clears an optional reference and is allowed, except for
 * `ownerId`. Throws "Access denied" otherwise.
 */
export async function assertOwnedReferences(req: Request, input: unknown): Promise<void> {
  const request = req as RequestWithAuth;
  const user = await getUserFromRequest(req);
  if (!user) {
    throw new Error("Access denied");
  }
  const userId = Number(user.id);
  const values = (input ?? {}) as ModelRecord;

  if ("ownerId" in values && toNumber(values.ownerId) !== userId) {
    throw new Error("Access denied");
  }

  for (const [field, loadOwnedIds] of Object.entries(OWNED_REFERENCES)) {
    if (!(field in values) || values[field] === null) {
      continue;
    }
    const id = toNumber(values[field]);
    if (id === null || !(await loadOwnedIds(request, userId)).includes(id)) {
      throw new Error("Access denied");
    }
  }
}

function getWhereInput<T extends ModelRecord>(where: WhereOptions<T>): ModelRecord {
  return (where ?? {}) as ModelRecord;
}

/**
 * Narrows `field` to the ids the user may touch, keeping what was asked for. app-graphql merges
 * the returned `where` over its own (`{ id }` for a single record, update and delete), so putting
 * a bare `{ [Op.in]: allowed }` there would replace the requested id — and the query, update or
 * delete would hit some other record of the user.
 */
function restrictTo(input: ModelRecord, field: string, allowed: number[]): ModelRecord {
  const requested = input[field];
  let constraint: unknown;

  if (requested === undefined || requested === null) {
    constraint = { [Op.in]: allowed };
  } else if (typeof requested === "object") {
    constraint = { [Op.and]: [requested, { [Op.in]: allowed }] };
  } else {
    const requestedId = toNumber(requested);
    // A foreign or malformed id matches nothing (`IN ()`), it never falls back to another record.
    constraint = requestedId !== null && allowed.includes(requestedId) ? requested : { [Op.in]: [] };
  }

  return { ...input, [field]: constraint };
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

export async function projectAuthHandler<T extends ModelRecord>(
  req: Request,
  where: WhereOptions<T> = {},
  operation: AuthOperation
): Promise<AuthResult<T>> {
  const request = req as RequestWithAuth;
  const user = await getUserFromRequest(req);
  if (!user) {
    return { success: false };
  }

  const userId = Number(user.id);
  if (operation === "create") {
    const input = getWhereInput(where);
    const ownerId = toNumber(input.ownerId);
    const canCreate = ownerId === null || ownerId === userId;
    // On create app-graphql passes the mutation input itself and then creates from that object,
    // ignoring a returned `where`; the owner is stamped on the input, or the new project would
    // have no owner and nobody could see it.
    if (canCreate) {
      input.ownerId = userId;
    }
    return {
      success: canCreate,
      where: {
        ...getWhereInput(where),
        ownerId: userId,
      } as unknown as WhereOptions<T>,
      allowedOperations: ["query", "create", "update", "delete"],
    };
  }

  const projectIds = await getOwnedProjectIds(request, userId);
  return {
    success: true,
    where: restrictTo(getWhereInput(where), "id", projectIds) as WhereOptions<T>,
    allowedOperations: ["query", "create", "update", "delete"],
  };
}

export async function projectScopedAuthHandler<T extends ModelRecord>(
  req: Request,
  where: WhereOptions<T> = {},
  operation: AuthOperation
): Promise<AuthResult<T>> {
  const request = req as RequestWithAuth;
  const user = await getUserFromRequest(req);
  if (!user) {
    return { success: false };
  }

  const userId = Number(user.id);
  const projectIds = await getOwnedProjectIds(request, userId);

  if (operation === "create") {
    const projectId = toNumber(getWhereInput(where).projectId);
    return {
      success: projectId !== null && projectIds.includes(projectId),
      allowedOperations: ["query", "create", "update", "delete"],
    };
  }

  return {
    success: true,
    where: restrictTo(getWhereInput(where), "projectId", projectIds) as WhereOptions<T>,
    allowedOperations: ["query", "create", "update", "delete"],
  };
}

export async function publicationScopedAuthHandler<T extends ModelRecord>(
  req: Request,
  where: WhereOptions<T> = {},
  operation: AuthOperation
): Promise<AuthResult<T>> {
  const request = req as RequestWithAuth;
  const user = await getUserFromRequest(req);
  if (!user) {
    return { success: false };
  }

  const userId = Number(user.id);
  const publicationIds = await getOwnedPublicationIds(request, userId);

  if (operation === "create") {
    const publicationId = toNumber(getWhereInput(where).publicationId);
    return {
      success: publicationId !== null && publicationIds.includes(publicationId),
      allowedOperations: ["query", "create", "update", "delete"],
    };
  }

  return {
    success: true,
    where: restrictTo(getWhereInput(where), "publicationId", publicationIds) as WhereOptions<T>,
    allowedOperations: ["query", "create", "update", "delete"],
  };
}

export async function publicationAccountAuthHandler<T extends ModelRecord>(
  req: Request,
  where: WhereOptions<T> = {},
  operation: AuthOperation
): Promise<AuthResult<T>> {
  const request = req as RequestWithAuth;
  const user = await getUserFromRequest(req);
  if (!user) {
    return { success: false };
  }

  const userId = Number(user.id);
  const publicationIds = await getOwnedPublicationIds(request, userId);
  const accountIds = await getOwnedAccountIds(request, userId);

  if (operation === "create") {
    const input = getWhereInput(where);
    const publicationId = toNumber(input.publicationId);
    const accountId = toNumber(input.accountId);

    return {
      success:
        publicationId !== null &&
        publicationIds.includes(publicationId) &&
        accountId !== null &&
        accountIds.includes(accountId),
      allowedOperations: ["query", "create", "update", "delete"],
    };
  }

  return {
    success: true,
    where: restrictTo(
      restrictTo(getWhereInput(where), "publicationId", publicationIds),
      "accountId",
      accountIds,
    ) as WhereOptions<T>,
    allowedOperations: ["query", "create", "update", "delete"],
  };
}
