import type { GraphQLMutationHandler, GraphQLQueryHandler } from "@nodeknit/app-graphql";
import type { Request } from "express";
import { Op } from "sequelize";
import {
  login,
  loginWithTelegram,
  requireUserFromRequest,
} from "../services/AuthService.js";

type ModelRecord = Record<string, unknown>;

type RequestWithModels = Request & {
  appManager?: {
    sequelize?: {
      models?: Record<string, unknown>;
    };
  };
};

interface SetAccountTokenResult {
  success: boolean;
  accountId: string | null;
  error: string | null;
}

interface UploadVariantMediaResult {
  success: boolean;
  variantId: string | null;
  mediaFileId: string | null;
  mediaUrl: string | null;
  error: string | null;
}

interface RemoveVariantMediaResult {
  success: boolean;
  variantId: string | null;
  mediaUrl: string | null;
  error: string | null;
}

interface OwnedVariantContext {
  variantId: number;
  projectId: number;
  userId: number;
  variantInstance: any;
  variantRecord: ModelRecord;
}

const MAX_MEDIA_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_ACCOUNT_TOKEN_LENGTH = 4096;
const MAX_VARIANT_MEDIA_ITEMS = 20;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT_SET_ACCOUNT_TOKEN = 30;
const DEFAULT_RATE_LIMIT_UPLOAD_MEDIA = 20;
const DEFAULT_RATE_LIMIT_REMOVE_MEDIA = 40;
const DEFAULT_RATE_LIMIT_MAX_KEYS = 10_000;
const DEFAULT_RATE_LIMIT_PRUNE_EVERY = 100;

interface AccountTokenState {
  accountId: string;
  hasToken: boolean;
}

interface RateLimitState {
  count: number;
  windowStart: number;
}

function getPositiveIntEnv(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (!rawValue || rawValue.trim().length === 0) {
    return fallback;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return Math.floor(parsed);
}

const RATE_LIMIT_WINDOW_MS = getPositiveIntEnv(
  "OPENPOST_RATE_LIMIT_WINDOW_MS",
  DEFAULT_RATE_LIMIT_WINDOW_MS
);
const RATE_LIMIT_SET_ACCOUNT_TOKEN = getPositiveIntEnv(
  "OPENPOST_RATE_LIMIT_SET_ACCOUNT_TOKEN",
  DEFAULT_RATE_LIMIT_SET_ACCOUNT_TOKEN
);
const RATE_LIMIT_UPLOAD_MEDIA = getPositiveIntEnv(
  "OPENPOST_RATE_LIMIT_UPLOAD_MEDIA",
  DEFAULT_RATE_LIMIT_UPLOAD_MEDIA
);
const RATE_LIMIT_REMOVE_MEDIA = getPositiveIntEnv(
  "OPENPOST_RATE_LIMIT_REMOVE_MEDIA",
  DEFAULT_RATE_LIMIT_REMOVE_MEDIA
);
const RATE_LIMIT_MAX_KEYS = getPositiveIntEnv(
  "OPENPOST_RATE_LIMIT_MAX_KEYS",
  DEFAULT_RATE_LIMIT_MAX_KEYS
);
const RATE_LIMIT_PRUNE_EVERY = getPositiveIntEnv(
  "OPENPOST_RATE_LIMIT_PRUNE_EVERY",
  DEFAULT_RATE_LIMIT_PRUNE_EVERY
);

const mutationRateState = new Map<string, RateLimitState>();
let rateLimitCallCounter = 0;

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return null;
}

function toRecord(value: unknown): ModelRecord | null {
  if (!value) {
    return null;
  }

  if (typeof value === "object" && value !== null && "toJSON" in value) {
    const raw = (value as { toJSON: () => unknown }).toJSON();
    return (raw ?? null) as ModelRecord | null;
  }

  return value as ModelRecord;
}

function getModel(req: RequestWithModels, modelName: string): any {
  const model = req.appManager?.sequelize?.models?.[modelName];
  if (!model) {
    throw new Error(`Model ${modelName} is not registered`);
  }

  return model;
}

function normalizeCredentials(value: unknown): Record<string, unknown> {
  if (typeof value === "string" && value.trim().length > 0) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return {};
}

function normalizeMediaUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const trimmed = value.trim();
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      }
    } catch {
      return [];
    }
  }

  return [];
}

function normalizeFileName(value: unknown): string {
  const source = typeof value === "string" ? value.trim() : "";
  const sanitized = source.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").slice(0, 255);
  if (sanitized.length > 0) {
    return sanitized;
  }

  return `media-${Date.now()}`;
}

function normalizeMimeType(value: unknown): string {
  if (typeof value !== "string") {
    return "application/octet-stream";
  }

  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return "application/octet-stream";
  }

  if (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(normalized)) {
    return normalized;
  }

  return "application/octet-stream";
}

function isSupportedMediaMimeType(mimeType: string): boolean {
  if (mimeType.startsWith("image/")) {
    return true;
  }

  if (mimeType.startsWith("video/")) {
    return true;
  }

  if (mimeType.startsWith("audio/")) {
    return true;
  }

  return mimeType === "application/pdf";
}

function normalizeBase64(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }

  return value.replace(/\s+/g, "").trim();
}

function decodeBase64(value: string): Buffer | null {
  if (!value) {
    return null;
  }

  try {
    const buffer = Buffer.from(value, "base64");
    if (!buffer.length) {
      return null;
    }

    return buffer;
  } catch {
    return null;
  }
}

function pruneRateLimitState(now: number, windowMs: number): void {
  for (const [key, state] of mutationRateState.entries()) {
    if (now - state.windowStart >= windowMs) {
      mutationRateState.delete(key);
    }
  }

  if (mutationRateState.size <= RATE_LIMIT_MAX_KEYS) {
    return;
  }

  const overflow = mutationRateState.size - RATE_LIMIT_MAX_KEYS;
  const oldestItems = [...mutationRateState.entries()]
    .sort((left, right) => left[1].windowStart - right[1].windowStart)
    .slice(0, overflow);

  for (const [key] of oldestItems) {
    mutationRateState.delete(key);
  }
}

function hitRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  rateLimitCallCounter += 1;
  if (rateLimitCallCounter % RATE_LIMIT_PRUNE_EVERY === 0) {
    pruneRateLimitState(now, windowMs);
  }

  const current = mutationRateState.get(key);

  if (!current || now - current.windowStart >= windowMs) {
    mutationRateState.set(key, {
      count: 1,
      windowStart: now,
    });
    return false;
  }

  if (current.count >= limit) {
    return true;
  }

  current.count += 1;
  mutationRateState.set(key, current);
  return false;
}

async function resolveOwnedVariant(
  req: Request,
  variantIdRaw: unknown
): Promise<{ context: OwnedVariantContext | null; error: string | null; variantId: string | null }> {
  const variantId = toNumber(variantIdRaw);
  if (variantId === null) {
    return {
      context: null,
      error: "Invalid variant id",
      variantId: null,
    };
  }

  const request = req as RequestWithModels;
  const user = await requireUserFromRequest(req);
  const PostVariantModel = getModel(request, "PostVariantModel");
  const PublicationModel = getModel(request, "PublicationModel");
  const ProjectModel = getModel(request, "ProjectModel");

  const variantInstance = await PostVariantModel.findByPk(variantId);
  const variantRecord = toRecord(variantInstance);
  if (!variantInstance || !variantRecord) {
    return {
      context: null,
      error: "Variant not found",
      variantId: String(variantId),
    };
  }

  const publicationId = toNumber(variantRecord.publicationId);
  if (publicationId === null) {
    return {
      context: null,
      error: "Variant publication is invalid",
      variantId: String(variantId),
    };
  }

  const publicationInstance = await PublicationModel.findByPk(publicationId, {
    attributes: ["id", "projectId"],
  });
  const publicationRecord = toRecord(publicationInstance);
  const projectId = toNumber(publicationRecord?.projectId);
  if (!publicationRecord || projectId === null) {
    return {
      context: null,
      error: "Variant project is invalid",
      variantId: String(variantId),
    };
  }

  const projectInstance = await ProjectModel.findByPk(projectId, {
    attributes: ["id", "ownerId"],
  });
  const projectRecord = toRecord(projectInstance);
  const ownerId = toNumber(projectRecord?.ownerId);
  if (!projectRecord || ownerId !== Number(user.id)) {
    return {
      context: null,
      error: "Access denied",
      variantId: String(variantId),
    };
  }

  return {
    context: {
      variantId,
      projectId,
      userId: Number(user.id),
      variantInstance,
      variantRecord,
    },
    error: null,
    variantId: String(variantId),
  };
}

async function setAccountToken(
  req: Request,
  accountIdRaw: unknown,
  tokenRaw: unknown
): Promise<SetAccountTokenResult> {
  const accountId = toNumber(accountIdRaw);
  if (accountId === null) {
    return {
      success: false,
      accountId: null,
      error: "Invalid account id",
    };
  }

  const token = typeof tokenRaw === "string" ? tokenRaw.trim() : "";
  if (token.length > MAX_ACCOUNT_TOKEN_LENGTH) {
    return {
      success: false,
      accountId: String(accountId),
      error: `Token is too long (max ${MAX_ACCOUNT_TOKEN_LENGTH} chars)`,
    };
  }

  try {
    const user = await requireUserFromRequest(req);
    if (
      hitRateLimit(
        `setAccountToken:${user.id}`,
        RATE_LIMIT_SET_ACCOUNT_TOKEN,
        RATE_LIMIT_WINDOW_MS
      )
    ) {
      return {
        success: false,
        accountId: String(accountId),
        error: "Too many token update attempts. Please try again later.",
      };
    }
    const request = req as RequestWithModels;
    const AccountModel = getModel(request, "AccountModel");
    const ProjectModel = getModel(request, "ProjectModel");

    const accountInstance = await AccountModel.findByPk(accountId);
    const accountRecord = toRecord(accountInstance);
    if (!accountInstance || !accountRecord) {
      return {
        success: false,
        accountId: String(accountId),
        error: "Account not found",
      };
    }

    const projectId = toNumber(accountRecord.projectId);
    if (projectId === null) {
      return {
        success: false,
        accountId: String(accountId),
        error: "Account project is invalid",
      };
    }

    const projectInstance = await ProjectModel.findByPk(projectId, {
      attributes: ["id", "ownerId"],
    });
    const projectRecord = toRecord(projectInstance);
    const ownerId = toNumber(projectRecord?.ownerId);
    if (!projectRecord || ownerId !== Number(user.id)) {
      return {
        success: false,
        accountId: String(accountId),
        error: "Access denied",
      };
    }

    const credentials = normalizeCredentials(accountRecord.credentials);
    if (token.length > 0) {
      credentials.token = token;
    } else {
      delete credentials.token;
    }

    await accountInstance.update({
      credentials,
      updatedAt: new Date(),
    });

    return {
      success: true,
      accountId: String(accountId),
      error: null,
    };
  } catch (error) {
    return {
      success: false,
      accountId: String(accountId),
      error: error instanceof Error ? error.message : "Failed to set account token",
    };
  }
}

async function uploadVariantMedia(
  req: Request,
  variantIdRaw: unknown,
  fileNameRaw: unknown,
  mimeTypeRaw: unknown,
  contentBase64Raw: unknown
): Promise<UploadVariantMediaResult> {
  try {
    const resolved = await resolveOwnedVariant(req, variantIdRaw);
    if (!resolved.context || resolved.error) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaFileId: null,
        mediaUrl: null,
        error: resolved.error ?? "Variant access check failed",
      };
    }
    if (
      hitRateLimit(
        `uploadVariantMedia:${resolved.context.userId}`,
        RATE_LIMIT_UPLOAD_MEDIA,
        RATE_LIMIT_WINDOW_MS
      )
    ) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaFileId: null,
        mediaUrl: null,
        error: "Too many media upload attempts. Please try again later.",
      };
    }

    const fileName = normalizeFileName(fileNameRaw);
    const mimeType = normalizeMimeType(mimeTypeRaw);
    if (!isSupportedMediaMimeType(mimeType)) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaFileId: null,
        mediaUrl: null,
        error: "Unsupported media MIME type",
      };
    }
    const contentBase64 = normalizeBase64(contentBase64Raw);
    const fileBuffer = decodeBase64(contentBase64);
    if (!fileBuffer) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaFileId: null,
        mediaUrl: null,
        error: "Invalid base64 payload",
      };
    }

    if (fileBuffer.byteLength > MAX_MEDIA_FILE_SIZE_BYTES) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaFileId: null,
        mediaUrl: null,
        error: `File is too large (max ${MAX_MEDIA_FILE_SIZE_BYTES} bytes)`,
      };
    }

    const mediaUrl = `data:${mimeType};base64,${contentBase64}`;
    const currentMediaUrls = normalizeMediaUrls(resolved.context.variantRecord.mediaUrls);
    if (
      !currentMediaUrls.includes(mediaUrl) &&
      currentMediaUrls.length >= MAX_VARIANT_MEDIA_ITEMS
    ) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaFileId: null,
        mediaUrl: null,
        error: `Variant media limit reached (${MAX_VARIANT_MEDIA_ITEMS})`,
      };
    }

    const request = req as RequestWithModels;
    const MediaFileModel = getModel(request, "MediaFileModel");
    const mediaInstance = await MediaFileModel.create({
      projectId: resolved.context.projectId,
      variantId: resolved.context.variantId,
      name: fileName,
      fileUrl: mediaUrl,
      previewUrl: mimeType.startsWith("image/") ? mediaUrl : null,
      mimeType,
      size: fileBuffer.byteLength,
      metadata: {
        storage: "inline-base64",
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    if (!currentMediaUrls.includes(mediaUrl)) {
      currentMediaUrls.push(mediaUrl);
    }

    await resolved.context.variantInstance.update({
      mediaUrls: JSON.stringify(currentMediaUrls),
      updatedAt: new Date(),
    });

    const mediaRecord = toRecord(mediaInstance);
    return {
      success: true,
      variantId: resolved.variantId,
      mediaFileId: toNumber(mediaRecord?.id) !== null ? String(mediaRecord?.id) : null,
      mediaUrl,
      error: null,
    };
  } catch (error) {
    return {
      success: false,
      variantId: toNumber(variantIdRaw) !== null ? String(variantIdRaw) : null,
      mediaFileId: null,
      mediaUrl: null,
      error: error instanceof Error ? error.message : "Failed to upload media",
    };
  }
}

async function removeVariantMedia(
  req: Request,
  variantIdRaw: unknown,
  mediaUrlRaw: unknown
): Promise<RemoveVariantMediaResult> {
  const mediaUrl = typeof mediaUrlRaw === "string" ? mediaUrlRaw.trim() : "";
  if (!mediaUrl) {
    return {
      success: false,
      variantId: null,
      mediaUrl: null,
      error: "Invalid media URL",
    };
  }

  try {
    const resolved = await resolveOwnedVariant(req, variantIdRaw);
    if (!resolved.context || resolved.error) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaUrl,
        error: resolved.error ?? "Variant access check failed",
      };
    }
    if (
      hitRateLimit(
        `removeVariantMedia:${resolved.context.userId}`,
        RATE_LIMIT_REMOVE_MEDIA,
        RATE_LIMIT_WINDOW_MS
      )
    ) {
      return {
        success: false,
        variantId: resolved.variantId,
        mediaUrl,
        error: "Too many media remove attempts. Please try again later.",
      };
    }

    const request = req as RequestWithModels;
    const MediaFileModel = getModel(request, "MediaFileModel");
    const currentMediaUrls = normalizeMediaUrls(resolved.context.variantRecord.mediaUrls);
    const nextMediaUrls = currentMediaUrls.filter((url) => url !== mediaUrl);

    await resolved.context.variantInstance.update({
      mediaUrls: JSON.stringify(nextMediaUrls),
      updatedAt: new Date(),
    });

    await MediaFileModel.destroy({
      where: {
        variantId: resolved.context.variantId,
        fileUrl: mediaUrl,
      },
    });

    return {
      success: true,
      variantId: resolved.variantId,
      mediaUrl,
      error: null,
    };
  } catch (error) {
    return {
      success: false,
      variantId: toNumber(variantIdRaw) !== null ? String(variantIdRaw) : null,
      mediaUrl,
      error: error instanceof Error ? error.message : "Failed to remove media",
    };
  }
}

function hasTokenInCredentials(value: unknown): boolean {
  const credentials = normalizeCredentials(value);
  const token = typeof credentials.token === "string" ? credentials.token.trim() : "";
  return token.length > 0;
}

async function accountTokenStateList(req: Request): Promise<AccountTokenState[]> {
  const user = await requireUserFromRequest(req);
  const request = req as RequestWithModels;
  const ProjectModel = getModel(request, "ProjectModel");
  const AccountModel = getModel(request, "AccountModel");

  const ownedProjects = await ProjectModel.findAll({
    where: {
      ownerId: Number(user.id),
    },
    attributes: ["id"],
  });
  const projectIds = ownedProjects
    .map((project: unknown) => toNumber(toRecord(project)?.id))
    .filter((projectId: number | null): projectId is number => projectId !== null);

  if (projectIds.length === 0) {
    return [];
  }

  const accountRows = await AccountModel.findAll({
    where: {
      projectId: { [Op.in]: projectIds },
    },
    attributes: ["id", "credentials"],
  });

  return accountRows
    .map((account: unknown) => toRecord(account))
    .map((record: ModelRecord | null) => {
      const accountId = toNumber(record?.id);
      if (accountId === null) {
        return null;
      }

      return {
        accountId: String(accountId),
        hasToken: hasTokenInCredentials(record?.credentials),
      };
    })
    .filter((item: AccountTokenState | null): item is AccountTokenState => item !== null);
}

export const OPENPOST_AUTH_GRAPHQL_TYPES: string[] = [
  `
"""The signed-in account (adminizer's UserAP): fullName is the name, locale the language."""
type OpenPostUser {
  id: ID!
  email: String!
  name: String!
  timezone: String!
  language: String!
}

input LoginInput {
  email: String!
  password: String!
}

input LoginWithTelegramInput {
  initData: String!
}

input SetAccountTokenInput {
  accountId: String!
  token: String!
}

input UploadVariantMediaInput {
  variantId: String!
  fileName: String!
  mimeType: String!
  contentBase64: String!
}

input RemoveVariantMediaInput {
  variantId: String!
  mediaUrl: String!
}

type LoginResult {
  success: Boolean!
  token: String
  user: OpenPostUser
  error: String
}

type SetAccountTokenResult {
  success: Boolean!
  accountId: String
  error: String
}

type UploadVariantMediaResult {
  success: Boolean!
  variantId: String
  mediaFileId: String
  mediaUrl: String
  error: String
}

type RemoveVariantMediaResult {
  success: Boolean!
  variantId: String
  mediaUrl: String
  error: String
}

type AccountTokenState {
  accountId: String!
  hasToken: Boolean!
}
`,
];

export const OPENPOST_AUTH_CUSTOM_QUERIES: GraphQLQueryHandler[] = [
  {
    name: "currentUser",
    type: "OpenPostUser",
    description: "Returns current user from Authorization Bearer token",
    resolver: async (_parent, _args, context) => {
      const req = context?.req as Request;
      return requireUserFromRequest(req);
    },
  },
  {
    name: "accountTokenStateList",
    type: "[AccountTokenState!]!",
    description: "Returns token availability flags for current user-owned accounts",
    resolver: async (_parent, _args, context) => {
      const req = context?.req as Request;
      return accountTokenStateList(req);
    },
  },
];

export const OPENPOST_AUTH_CUSTOM_MUTATIONS: GraphQLMutationHandler[] = [
  {
    name: "login",
    inputType: "LoginInput",
    outputType: "LoginResult",
    description: "Login with email and password",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return login(req, input.email, input.password);
    },
  },
  {
    name: "loginWithTelegram",
    inputType: "LoginWithTelegramInput",
    outputType: "LoginResult",
    description: "Login with Telegram Mini App initData",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return loginWithTelegram(req, input.initData);
    },
  },
  {
    name: "setAccountToken",
    inputType: "SetAccountTokenInput",
    outputType: "SetAccountTokenResult",
    description: "Sets account token in credentials for current user-owned account",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return setAccountToken(req, input.accountId, input.token);
    },
  },
  {
    name: "uploadVariantMedia",
    inputType: "UploadVariantMediaInput",
    outputType: "UploadVariantMediaResult",
    description: "Uploads base64 media payload and attaches it to post variant",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return uploadVariantMedia(
        req,
        input.variantId,
        input.fileName,
        input.mimeType,
        input.contentBase64
      );
    },
  },
  {
    name: "removeVariantMedia",
    inputType: "RemoveVariantMediaInput",
    outputType: "RemoveVariantMediaResult",
    description: "Removes media URL from variant and deletes linked media records",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return removeVariantMedia(req, input.variantId, input.mediaUrl);
    },
  },
];
