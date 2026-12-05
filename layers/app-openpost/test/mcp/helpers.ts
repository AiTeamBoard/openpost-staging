import { vi } from "vitest";
import { McpServer, type IMcpCaller } from "@nodeknit/app-mcp";
import { ProjectModel } from "../../models/Project.js";
import { OPENPOST_MCP_TOOLS } from "../../mcp/index.js";
import { setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { WorkflowError, type Actor, type PlanScheduler, type ProjectAccess } from "../../services/workflow/contracts.js";

/**
 * The owner/allowedProjectIds rules agent A implements for real: an agent sees its owner's projects,
 * ∩ allowedProjectIds when that is non-empty; the admin key (system) and admins see all.
 */
export function simpleAccess(): ProjectAccess {
  const projectIdsFor = async (actor: Actor): Promise<string[] | null> => {
    if (actor.type === "system" || (actor.type === "user" && actor.isAdmin)) return null;
    const ownerId = actor.type === "user" ? actor.userId : actor.ownerId;
    if (ownerId === null) return [];
    const rows = await ProjectModel.findAll({ where: { ownerId }, attributes: ["id"] });
    let ids = rows.map((row) => String(row.id));
    if (actor.type === "agent" && actor.allowedProjectIds.length) {
      ids = ids.filter((id) => actor.allowedProjectIds.includes(id));
    }
    return ids;
  };
  return {
    projectIdsFor,
    async assertProject(actor, projectId) {
      if (!(await ProjectModel.findByPk(projectId, { attributes: ["id"] }))) {
        throw new WorkflowError("NOT_FOUND", "Project not found");
      }
      const ids = await projectIdsFor(actor);
      if (ids !== null && !ids.includes(projectId)) throw new WorkflowError("FORBIDDEN", "No access to this project");
    },
  };
}

/** Accepts any 5-field cron; reschedule/runNow are spies. */
export function fakeScheduler() {
  const scheduler = {
    start: vi.fn(),
    stop: vi.fn(),
    tick: vi.fn(async () => 0),
    runNow: vi.fn(async (_actor: Actor, planId: string) => ({ planId, taskId: "00000000-0000-0000-0000-000000000000", ranAt: new Date().toISOString() })),
    preview: vi.fn((cron: string) => {
      if (cron.trim().split(/\s+/).length !== 5) throw new WorkflowError("VALIDATION", `Bad cron '${cron}'`);
      return ["2030-01-07T07:00:00.000Z", "2030-01-14T07:00:00.000Z", "2030-01-21T07:00:00.000Z"];
    }),
    reschedule: vi.fn(async () => undefined),
    rescheduleFeedback: vi.fn(async () => undefined),
  } satisfies PlanScheduler;
  return scheduler;
}

export function installTestServices() {
  const scheduler = fakeScheduler();
  const workerKeys = createWorkerKeys();
  setServices({ access: simpleAccess(), scheduler, workerKeys });
  return { scheduler, workerKeys };
}

export function serverWithTools(): McpServer {
  const server = new McpServer();
  for (const tool of OPENPOST_MCP_TOOLS) server.register(tool);
  return server;
}

/** Calls a tool as `caller` the way HTTP does (access check, ctx.caller); returns the result or the error. */
export async function call(server: McpServer, caller: IMcpCaller, name: string, params: Record<string, unknown> = {}) {
  return server.callToolAs(caller, name, params, { appManager: {} as never });
}

export async function callError(server: McpServer, caller: IMcpCaller, name: string, params: Record<string, unknown> = {}) {
  try {
    await call(server, caller, name, params);
  } catch (error) {
    return error as Error & { status?: number };
  }
  throw new Error(`${name} did not fail`);
}
