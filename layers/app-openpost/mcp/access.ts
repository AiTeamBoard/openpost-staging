import { McpToolError, type IMcpCaller, type IMcpContext } from "@nodeknit/app-mcp";
import { Op, type WhereOptions } from "sequelize";
import { actsForOwner } from "../services/delegate.js";
import { getServices } from "../services/registry.js";
import type { Actor, AgentActor, ProjectAccess, UserActor } from "../services/workflow/contracts.js";

/**
 * Who an MCP call acts as, and which projects it reaches.
 *
 * - a worker key (`opw_…`, mcp/callers.ts) → `{ kind: "user", user: { actor: AgentActor } }` → the AgentActor;
 * - MCP_ADMIN_KEY (app-mcp's own check, or Bearer via callers.ts) → `kind: "admin-key"` → SystemActor (all projects);
 * - nothing else: no caller, or a caller some other resolver produced → 401.
 *
 * Which projects an actor reaches is decided by ProjectAccess (services/registry), never by the tools.
 */

export interface WorkerCallerUser {
  /** A worker's AgentActor, or the person's user actor of their assistant (`via: "assistant"`). */
  actor: AgentActor | UserActor;
}

export function callerOfAgent(actor: AgentActor): IMcpCaller {
  return { kind: "user", isAdmin: false, user: { actor } satisfies WorkerCallerUser, label: `worker#${actor.workerId}` };
}

/**
 * The signed-in person's AI assistant (assistant/OpenPostAssistantService): calls the tools in-process through
 * `McpServer.callToolAs`, as that person (projects: ProjectAccess of a user actor) but marked `via: "assistant"`,
 * so the review verdicts stay a human's (`assertHuman`) and the worker-loop tools are hidden from it (`workerOnly`).
 */
export function callerOfAssistant(user: { id?: number | string; login?: string; isAdministrator?: boolean }): IMcpCaller {
  const actor: UserActor = { type: "user", userId: Number(user.id), isAdmin: Boolean(user.isAdministrator), via: "assistant" };
  return { kind: "user", isAdmin: false, user: { actor } satisfies WorkerCallerUser, label: `assistant:${user.login ?? user.id}` };
}

export function isAssistantCaller(caller: IMcpCaller | null | undefined): boolean {
  const actor = (caller?.user as Partial<WorkerCallerUser> | undefined)?.actor;
  return caller?.kind === "user" && actor?.type === "user" && actor.via === "assistant";
}

/** An agent its owner lets act in their name (services/delegate.ts). */
export function mayActForOwner(caller: IMcpCaller | null | undefined): boolean {
  const actor = (caller?.user as Partial<WorkerCallerUser> | undefined)?.actor;
  return caller?.kind === "user" && actor?.type === "agent" && actsForOwner(actor);
}

export const ADMIN_KEY_CALLER: IMcpCaller = Object.freeze({ kind: "admin-key", isAdmin: true, label: "MCP_ADMIN_KEY" }) as IMcpCaller;

export function unauthorized(): McpToolError {
  return new McpToolError(
    "Unauthorized: pass a worker key (opw_…) or the admin key in the `Authorization: Bearer <key>` header",
    401,
  );
}

/** The Actor of the call; throws 401 when the caller is not a worker or the admin key. */
export function actorOf(ctx: Partial<IMcpContext> | undefined): Actor {
  const caller = ctx?.caller;
  if (!caller) throw unauthorized();
  if (caller.kind === "admin-key" && caller.isAdmin) return { type: "system" };
  const actor = (caller.user as Partial<WorkerCallerUser> | undefined)?.actor;
  if (caller.kind === "user" && actor?.type === "agent") return actor;
  if (caller.kind === "user" && actor?.type === "user" && actor.via === "assistant") return actor;
  throw unauthorized();
}

function access(): ProjectAccess {
  const instance = getServices().access;
  if (!instance) throw new McpToolError("Service 'access' is not available", 503);
  return instance;
}

/** Project ids the actor may touch; null = all. */
export function projectIdsFor(actor: Actor): Promise<string[] | null> {
  return access().projectIdsFor(actor);
}

/** Throws WorkflowError FORBIDDEN/NOT_FOUND. */
export function assertProject(actor: Actor, projectId: string): Promise<void> {
  return access().assertProject(actor, projectId);
}

/**
 * `where` on `field` for a list: the one project asked for (checked), else every project the actor reaches.
 */
export async function projectScope(actor: Actor, projectId: string | null | undefined, field = "projectId"): Promise<WhereOptions> {
  if (projectId) {
    await assertProject(actor, projectId);
    return { [field]: projectId };
  }
  const ids = await projectIdsFor(actor);
  return ids === null ? {} : { [field]: { [Op.in]: ids } };
}
