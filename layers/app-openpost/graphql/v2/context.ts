import { isId, parseId } from "../../models/ids.js";
import type { Request } from "express";
import { GraphQLError } from "graphql";
import { getUserFromRequest } from "../../services/AuthService.js";
import { delegateActorOf } from "../../services/delegate.js";
import { getServices, type OpenPostServices } from "../../services/registry.js";
import { WorkflowError, type UserActor } from "../../services/workflow/contracts.js";

/**
 * GraphQL v2 plumbing: who is calling (a signed-in user only — worker keys are for /mcp), the
 * services, and WorkflowError → GraphQLError with `extensions.code`.
 */

type ModelsHolder = { appManager?: { sequelize?: { models?: Record<string, any> } } };
export type V2Context = { req?: Request & ModelsHolder; __openpostV2Actor?: Promise<UserActor> };

export function unauthenticated(): GraphQLError {
  return new GraphQLError("Authentication required", { extensions: { code: "UNAUTHENTICATED" } });
}

async function isAdministrator(req: Request & ModelsHolder, userId: number): Promise<boolean> {
  const UserAP = req.appManager?.sequelize?.models?.UserAP;
  if (!UserAP) return false;
  const row = await UserAP.findByPk(userId, { attributes: ["id", "isAdministrator"] });
  return Boolean(row?.get?.("isAdministrator") ?? row?.isAdministrator);
}

async function resolveActor(context: V2Context): Promise<UserActor> {
  const req = context?.req;
  if (!req) throw unauthenticated();
  let user: Awaited<ReturnType<typeof getUserFromRequest>> = null;
  try {
    user = await getUserFromRequest(req);
  } catch {
    user = null;
  }
  const userId = Number(user?.id);
  if (!user || !Number.isInteger(userId) || userId <= 0) throw unauthenticated();
  if (user.delegate) return delegateActorOf(userId, user.delegate);
  return { type: "user", userId, isAdmin: await isAdministrator(req, userId) };
}

/** The UserActor of the request (memoised per request). Throws UNAUTHENTICATED. */
export function actorOf(context: V2Context): Promise<UserActor> {
  if (!context || typeof context !== "object") return Promise.reject(unauthenticated());
  if (!context.__openpostV2Actor) {
    const pending = resolveActor(context);
    // A failed resolution is not cached: a later call re-checks.
    pending.catch(() => {
      if (context.__openpostV2Actor === pending) context.__openpostV2Actor = undefined;
    });
    context.__openpostV2Actor = pending;
  }
  return context.__openpostV2Actor;
}

export function services(): OpenPostServices {
  return getServices();
}

const SEQUELIZE_CODES: Record<string, WorkflowError["code"]> = {
  SequelizeValidationError: "VALIDATION",
  SequelizeUniqueConstraintError: "CONFLICT",
  SequelizeForeignKeyConstraintError: "CONFLICT",
};

/** Error → GraphQLError with extensions.code (WorkflowError codes; UNAUTHENTICATED; INTERNAL_SERVER_ERROR). */
export function toGraphQLError(error: unknown): GraphQLError {
  if (error instanceof GraphQLError) return error;
  if (error instanceof WorkflowError) {
    return new GraphQLError(error.message, {
      extensions: { code: error.code, ...(error.details ? { details: error.details } : {}) },
      originalError: error,
    });
  }
  const name = (error as { name?: string } | null)?.name ?? "";
  if (SEQUELIZE_CODES[name]) {
    return new GraphQLError((error as Error).message, { extensions: { code: SEQUELIZE_CODES[name] }, originalError: error as Error });
  }
  return new GraphQLError(error instanceof Error ? error.message : String(error), {
    extensions: { code: "INTERNAL_SERVER_ERROR" },
    originalError: error instanceof Error ? error : undefined,
  });
}

export type Resolver = (parent: any, args: any, context: V2Context, info?: unknown) => unknown;
export type AuthedResolver = (actor: UserActor, args: any, parent: any, context: V2Context) => unknown;

/** Root resolver: authenticates, runs, maps errors. */
export function authed(fn: AuthedResolver): Resolver {
  return async (parent, args, context) => {
    try {
      const actor = await actorOf(context);
      assertIdArgs(args);
      return await fn(actor, args ?? {}, parent, context);
    } catch (error) {
      throw toGraphQLError(error);
    }
  };
}

/** Argument names that look like ids but are not OpenPost rows (adminizer users, Telegram). */
const FOREIGN_IDS = /^(userId|ownerId|chatId|businessConnectionId)$/;

/**
 * GraphQL's ID takes any string, while Postgres refuses to compare a uuid column with one that is not:
 * every `id` / `…Id` / `…Ids` argument is checked before a resolver queries with it.
 */
function assertIdArgs(value: unknown, key = ""): void {
  const isIdKey = /^(id|ids|[a-zA-Z]*(Id|Ids))$/.test(key) && !FOREIGN_IDS.test(key);
  if (Array.isArray(value)) {
    for (const item of value) assertIdArgs(item, key);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) assertIdArgs(v, k);
  } else if (isIdKey && value !== null && value !== undefined && value !== "" && !isId(value)) {
    throw new WorkflowError("VALIDATION", `${key} must be an id (uuid)`, { field: key });
  }
}

// ---- argument helpers ----------------------------------------------------------------------

export const invalid = (message: string, details?: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

export function id(value: unknown, field = "id"): string {
  const parsed = parseId(value);
  if (!parsed) throw invalid(`${field} must be an id (uuid)`, { field });
  return parsed;
}

export function optId(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return id(value, field);
}

export function date(value: unknown, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) throw invalid(`${field} must be an ISO date`, { field });
  return d;
}

export function str(value: unknown, field: string, opts: { max?: number; nullable?: boolean } = {}): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) {
    if (opts.nullable) return null;
    throw invalid(`${field} cannot be null`, { field });
  }
  if (typeof value !== "string") throw invalid(`${field} must be a string`, { field });
  if (opts.max && value.length > opts.max) throw invalid(`${field} is longer than ${opts.max} characters`, { field });
  return value;
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (!allowed.includes(value as T)) throw invalid(`${field} must be one of: ${allowed.join(", ")}`, { field, value });
  return value as T;
}

export function listOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid(`${field} must be a list`, { field });
  return [...new Set(value.map((v) => oneOf(v, allowed, field)!))];
}

export function ids(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid(`${field} must be a list`, { field });
  return [...new Set(value.map((v) => id(v, field)))];
}

export function defined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
