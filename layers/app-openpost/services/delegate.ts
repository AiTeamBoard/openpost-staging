import type { AgentActor, UserActor } from "./workflow/contracts.js";

/**
 * «Действует от моего имени»: the owner lets an agent (a ChatGPT connection, a worker key) speak as them. The agent
 * then acts through a user actor — so the review verdicts accept it — that reaches only the agent's projects, is
 * never an administrator, and carries the agent's id for the journal.
 */
export function delegateActorOf(userId: number, delegate: { workerId: string; allowedProjectIds: string[] }): UserActor {
  return {
    type: "user",
    userId,
    isAdmin: false,
    via: "delegate",
    delegate: { workerId: delegate.workerId, allowedProjectIds: delegate.allowedProjectIds },
  };
}

/** May this agent act for its owner right now? (The actor is read from the database on every request.) */
export function actsForOwner(actor: AgentActor | null | undefined): actor is AgentActor & { ownerId: number } {
  return Boolean(actor && actor.actsForOwner && !actor.scope && actor.ownerId !== null);
}
