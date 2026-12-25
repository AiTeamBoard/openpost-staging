import { createHash, randomBytes } from "node:crypto";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { actsForOwner } from "./delegate.js";
import { agentActorOf } from "./workerKeys.js";
import type { Delegate } from "./workflow/contracts.js";

/**
 * Browser sign-in for an agent that acts for its owner: it asks over MCP (openpost.browser.loginLink) for a one-time
 * address, opens it and gets a web session as the owner. The session names the agent, and is checked against it on
 * every request: pausing or revoking the agent, or taking the permission back, ends it at once.
 */
export const AGENT_LOGIN_PATH = "/auth/agent";
export const LOGIN_CODE_TTL_MS = 5 * 60_000;
export const AGENT_SESSION_TTL_S = 12 * 60 * 60;

interface PendingLogin {
  workerId: string;
  next: string | null;
  expiresAt: number;
}

/** By sha256 of the code. In memory: a restart drops the unused links, and the agent asks for another. */
const pending = new Map<string, PendingLogin>();
const hash = (code: string) => createHash("sha256").update(code).digest("hex");

export function createLoginCode(workerId: string, next: string | null, now = Date.now()): { code: string; expiresAt: Date } {
  for (const [key, login] of pending) if (login.expiresAt <= now) pending.delete(key);
  const code = randomBytes(32).toString("base64url");
  const expiresAt = now + LOGIN_CODE_TTL_MS;
  pending.set(hash(code), { workerId, next, expiresAt });
  return { code, expiresAt: new Date(expiresAt) };
}

/** The sign-in behind a code, once: the code is gone whatever the answer. */
export function takeLoginCode(code: unknown, now = Date.now()): { workerId: string; next: string | null } | null {
  if (typeof code !== "string" || !code) return null;
  const key = hash(code);
  const login = pending.get(key);
  pending.delete(key);
  return login && login.expiresAt > now ? { workerId: login.workerId, next: login.next } : null;
}

/** The agent behind a sign-in, if it may still act for its owner: its id, the owner and its project limit. */
export async function delegateOfWorker(workerId: unknown): Promise<(Delegate & { ownerId: number }) | null> {
  if (typeof workerId !== "string" || !workerId) return null;
  const row = await AgentWorkerModel.findByPk(workerId);
  if (!row || row.status !== "active") return null;
  const actor = agentActorOf(row);
  return actsForOwner(actor)
    ? { workerId: actor.workerId, ownerId: actor.ownerId, allowedProjectIds: actor.allowedProjectIds }
    : null;
}
