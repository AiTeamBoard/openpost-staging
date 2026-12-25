import { ID_PATTERN, parseId } from "../models/ids.js";
import { McpToolError, type IMcpContext, type IMcpTool } from "@nodeknit/app-mcp";
import { getServices, type OpenPostServices } from "../services/registry.js";
import { WorkflowError, forbidden, type Actor, type UserActor } from "../services/workflow/contracts.js";
import { actsForOwner, delegateActorOf } from "../services/delegate.js";
import { actorOf, isAssistantCaller, mayActForOwner } from "./access.js";
import { scopeAllows, scopeOfActor, scopeOfCaller } from "./scopes.js";

/** Shared plumbing of the OpenPost MCP tools: error mapping, param checks, DTO helpers. */

export type Params = Record<string, unknown>;

const STATUS_OF_CODE: Record<WorkflowError["code"], number> = {
  VALIDATION: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  LEASE_LOST: 409,
};

/**
 * WorkflowError → McpToolError (app-mcp answers with its status and `{ error: message }`). The code
 * leads the message (`NOT_FOUND: Project not found`) so an agent can branch on it.
 */
export function toToolError(error: unknown): unknown {
  if (error instanceof WorkflowError) {
    return new McpToolError(`${error.code}: ${error.message}`, STATUS_OF_CODE[error.code] ?? 400);
  }
  return error;
}

export const invalid = (message: string) => new WorkflowError("VALIDATION", message);

/** A service set in the registry; 503 when the app was started without it. */
export function service<K extends keyof OpenPostServices>(name: K): OpenPostServices[K] {
  const instance = getServices()[name];
  if (!instance) throw new McpToolError(`Service '${name}' is not available`, 503);
  return instance;
}

/**
 * An OpenPost tool: mode `user` (any identified caller — a worker key or MCP_ADMIN_KEY); the handler
 * gets the Actor of the caller (unauthorized without one) and its errors are mapped by toToolError.
 */
export function defineTool(
  def: Omit<IMcpTool, "mode" | "handler"> & {
    handler: (params: Params, actor: Actor, ctx: IMcpContext) => Promise<unknown>;
    /**
     * Part of the worker loop (claim, progress, complete, publish report…): meaningless for a person's AI assistant,
     * so it is hidden from it (`access`) — not in its catalogue and not callable by it. Workers and the admin key see it.
     */
    workerOnly?: boolean;
    /**
     * Speaks as the agent's owner (review verdicts, browser sign-in): only an agent the owner marked «действует от
     * моего имени» sees and calls it, and the handler gets that delegate user actor instead of the agent.
     */
    ownerOnly?: boolean;
  },
): IMcpTool {
  const { handler, workerOnly, ownerOnly, ...rest } = def;
  return {
    ...rest,
    // Hidden from the catalogue of whoever may not call it: the person's assistant (workerOnly), a scoped key.
    access: (caller) =>
      (!workerOnly || !isAssistantCaller(caller)) && (!ownerOnly || mayActForOwner(caller)) && scopeAllows(scopeOfCaller(caller), def.name),
    mode: "user",
    async handler(params, ctx) {
      try {
        const actor = actorOf(ctx);
        const scope = scopeOfActor(actor);
        if (!scopeAllows(scope, def.name)) {
          throw new WorkflowError("FORBIDDEN", `This key (scope ${scope}) may not call ${def.name}: it reads the project and answers conversations only`);
        }
        const input = params && typeof params === "object" && !Array.isArray(params) ? (params as Params) : {};
        return await handler(input, ownerOnly ? await asOwner(actor, ctx) : actor, ctx);
      } catch (error) {
        throw toToolError(error);
      }
    },
  };
}

/** The delegate user actor of an agent that acts for its owner; FORBIDDEN for everyone else. */
async function asOwner(actor: Actor, ctx: IMcpContext): Promise<UserActor> {
  if (actor.type !== "agent" || !actsForOwner(actor)) {
    throw forbidden(
      "Only an agent its owner lets act in their name can do this. The owner turns it on in OpenPost → «Агенты» → " +
        "«Действует от моего имени»; until then it is their own click in OpenPost.",
    );
  }
  const models = (ctx.appManager as unknown as { sequelize?: { models?: Record<string, any> } } | undefined)?.sequelize?.models;
  const owner = await models?.UserAP?.findByPk(actor.ownerId);
  if (owner && (owner.get("isDeleted") === true || owner.get("isActive") === false)) throw forbidden("The owner's account is blocked");
  return delegateActorOf(actor.ownerId, actor);
}

// ---- params ------------------------------------------------------------------------------

export function int(p: Params, key: string, opts: { required: true }): number;
export function int(p: Params, key: string, opts?: { required?: false; nullable?: boolean }): number | null | undefined;
export function int(p: Params, key: string, opts: { required?: boolean; nullable?: boolean } = {}): number | null | undefined {
  const value = p[key];
  if (value === undefined || (value === null && opts.nullable)) {
    if (opts.required) throw invalid(`${key} is required`);
    return value as null | undefined;
  }
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) throw invalid(`${key} must be a positive integer`);
  return n;
}

export function str(p: Params, key: string, opts: { required: true; max?: number }): string;
export function str(p: Params, key: string, opts?: { required?: false; max?: number; nullable?: boolean }): string | null | undefined;
export function str(
  p: Params,
  key: string,
  opts: { required?: boolean; max?: number; nullable?: boolean } = {},
): string | null | undefined {
  const value = p[key];
  if (value === undefined || (value === null && opts.nullable)) {
    if (opts.required) throw invalid(`${key} is required`);
    return value as null | undefined;
  }
  if (typeof value !== "string") throw invalid(`${key} must be a string`);
  const trimmed = value.trim();
  if (opts.required && !trimmed) throw invalid(`${key} must not be empty`);
  if (opts.max && trimmed.length > opts.max) throw invalid(`${key} is longer than ${opts.max} characters`);
  return opts.nullable && !trimmed ? null : trimmed;
}

export function bool(p: Params, key: string): boolean | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw invalid(`${key} must be true or false`);
  return value;
}

export function oneOf<T extends string>(p: Params, key: string, allowed: readonly T[], opts: { required?: boolean } = {}): T | undefined {
  const value = p[key];
  if (value === undefined) {
    if (opts.required) throw invalid(`${key} is required`);
    return undefined;
  }
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw invalid(`${key} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

export function idList(p: Params, key: string): string[] | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw invalid(`${key} must be an array of ids`);
  const ids = value.map(parseId);
  if (ids.some((id) => !id)) throw invalid(`${key} must contain ids (uuid)`);
  return [...new Set(ids as string[])];
}

/** An id of an OpenPost row (uuid). Only users keep numbers (`int`). */
export function uuid(p: Params, key: string, opts: { required: true }): string;
export function uuid(p: Params, key: string, opts?: { required?: false; nullable?: boolean }): string | null | undefined;
export function uuid(p: Params, key: string, opts: { required?: boolean; nullable?: boolean } = {}): string | null | undefined {
  const value = p[key];
  if (value === undefined || (value === null && opts.nullable)) {
    if (opts.required) throw invalid(`${key} is required`);
    return value as null | undefined;
  }
  const parsed = parseId(value);
  if (!parsed) throw invalid(`${key} must be an id (uuid)`);
  return parsed;
}

export function enumList<T extends string>(p: Params, key: string, allowed: readonly T[]): T[] | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !allowed.includes(item as T))) {
    throw invalid(`${key} must be an array of: ${allowed.join(", ")}`);
  }
  return [...new Set(value as T[])];
}

export function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** Only the keys that were given (undefined = not touched). */
export function defined<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export const iso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);

export function stringArray(value: unknown): string[] {
  let list = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

export function paging(p: Params): { limit: number; offset: number } {
  const limit = int(p, "limit") ?? 100;
  const offset = p.offset === 0 ? 0 : (int(p, "offset") ?? 0);
  return { limit: Math.min(limit, 500), offset };
}

// ---- schema fragments ---------------------------------------------------------------------

export const idItemSchema = { type: "string", format: "uuid", pattern: ID_PATTERN };
export const idSchema = (what: string) => ({ ...idItemSchema, description: `${what} id.` });
export const pagingSchema = {
  limit: { type: "integer", minimum: 1, maximum: 500, default: 100, description: "Max items to return (≤ 500)." },
  offset: { type: "integer", minimum: 0, default: 0, description: "Items to skip, for paging." },
};
