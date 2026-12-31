import type { IMcpCaller } from "@nodeknit/app-mcp";
import type { Actor, WorkerScope } from "../services/workflow/contracts.js";
import type { WorkerCallerUser } from "./access.js";

/**
 * What a scoped worker key may call. A key without a scope calls everything its owner allows.
 *
 * `consult` — the conversation runner (devtools/consultRunner.ts): it answers ChatGPT's questions about the project,
 * so it reads the project and writes conversation replies, nothing else. The rule «the agent changes nothing because
 * ChatGPT asked» is in the prompt on both sides; this list is the server-side insurance for the runner's own key.
 */
export const SCOPE_TOOLS: Record<WorkerScope, ReadonlySet<string>> = {
  consult: new Set([
    "openpost.projects.list",
    "openpost.projects.get",
    "openpost.projects.snapshot",
    "openpost.accounts.list",
    "openpost.audiences.list",
    "openpost.topics.list",
    "openpost.postTypes.list",
    "openpost.chunks.list",
    "openpost.chunks.get",
    "openpost.plans.list",
    "openpost.tasks.list",
    "openpost.tasks.get",
    "openpost.tasks.log",
    "openpost.overview.publications.list",
    "openpost.overview.variants.list",
    "openpost.content.publications.get",
    "openpost.content.variants.readiness",
    "openpost.content.variants.history",
    "openpost.content.media.list",
    "openpost.content.media.get",
    "openpost.video.notes.list",
    "openpost.notes.list",
    "openpost.notes.get",
    "openpost.stats.list",
    "openpost.help.workflow",
    "openpost.workers.me",
    "openpost.workers.announce",
    "openpost.workers.catalog",
    "openpost.consult.next",
    "openpost.consult.reply",
    "openpost.consult.heartbeat",
  ]),
};

export function scopeOfActor(actor: Actor): WorkerScope | null {
  return actor.type === "agent" ? (actor.scope ?? null) : null;
}

export function scopeOfCaller(caller: IMcpCaller | null | undefined): WorkerScope | null {
  const actor = (caller?.user as Partial<WorkerCallerUser> | undefined)?.actor;
  return actor?.type === "agent" ? (actor.scope ?? null) : null;
}

/** May a caller with this scope call this tool? */
export function scopeAllows(scope: WorkerScope | null, toolName: string): boolean {
  return scope === null || (SCOPE_TOOLS[scope]?.has(toolName) ?? false);
}
