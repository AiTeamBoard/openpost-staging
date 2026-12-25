import { isId } from "../models/ids.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Op } from "sequelize";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { ProjectModel } from "../models/Project.js";
import { WORKER_STATUSES, type WorkerStatus } from "../models/enums.js";
import {
  WORKER_SCOPES,
  WorkflowError,
  forbidden,
  notFound,
  type AgentActor,
  type UserActor,
  type WorkerKeys,
  type WorkerScope,
} from "./workflow/contracts.js";

/**
 * Agent worker keys: `opw_` + 32 random bytes (base64url). Only the sha256 (hex) and the first
 * KEY_PREFIX_LENGTH chars are stored, so a key is shown once — when it is issued or rotated.
 * Same scheme as cloud-panel's personal keys (lib/apiKeys.ts).
 */

export const WORKER_KEY_PREFIX = "opw_";
/** `opw_` + 43 chars of base64url(32 bytes). */
const WORKER_KEY_LENGTH = WORKER_KEY_PREFIX.length + 43;
const KEY_PREFIX_LENGTH = 12;
/** lastSeenAt is written at most this often per worker: every MCP call would otherwise be a write. */
export const LAST_SEEN_RESOLUTION_MS = 60_000;

export function hashWorkerKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Shape check only (no DB): `opw_` + 43 base64url chars. */
export function looksLikeWorkerKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === WORKER_KEY_LENGTH &&
    value.startsWith(WORKER_KEY_PREFIX) &&
    /^[A-Za-z0-9_-]+$/.test(value.slice(WORKER_KEY_PREFIX.length))
  );
}

function newKey(): { key: string; keyHash: string; keyPrefix: string } {
  const key = `${WORKER_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { key, keyHash: hashWorkerKey(key), keyPrefix: key.slice(0, KEY_PREFIX_LENGTH) };
}

/** JSON columns come back as arrays (or strings on some dialects); BIGINT ids may be strings on Postgres. */
export function toIdArray(value: unknown): string[] {
  let list = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.filter(isId);
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function agentActorOf(row: AgentWorkerModel): AgentActor {
  const scope = (WORKER_SCOPES as readonly string[]).includes(String(row.scope)) ? (row.scope as WorkerScope) : null;
  return {
    type: "agent",
    workerId: String(row.id),
    ownerId: row.ownerId === null || row.ownerId === undefined ? null : Number(row.ownerId),
    allowedProjectIds: toIdArray(row.allowedProjectIds),
    ...(scope ? { scope } : {}),
    // Never for a scoped key, whatever the column says.
    ...(!scope && row.actsForOwner ? { actsForOwner: true } : {}),
  };
}

/** Records «последний контакт», at most once per LAST_SEEN_RESOLUTION_MS. */
export async function touchWorker(row: AgentWorkerModel): Promise<void> {
  const last = row.lastSeenAt ? new Date(row.lastSeenAt).getTime() : 0;
  if (Date.now() - last > LAST_SEEN_RESOLUTION_MS) {
    await row.update({ lastSeenAt: new Date() }, { silent: true }).catch((): undefined => undefined);
  }
}

async function loadWorkerFor(actor: UserActor, workerId: string): Promise<AgentWorkerModel> {
  const row = await AgentWorkerModel.findByPk(workerId);
  if (!row) throw notFound("Worker");
  if (!actor.isAdmin && Number(row.ownerId) !== actor.userId) throw notFound("Worker");
  return row;
}

/** Projects of `ownerId` among `ids`; throws FORBIDDEN naming the ones that are not. */
async function assertOwnedProjects(ownerId: number, ids: string[], anyOwner: boolean): Promise<void> {
  if (!ids.length) return;
  const rows = await ProjectModel.findAll({
    where: anyOwner ? { id: { [Op.in]: ids } } : { id: { [Op.in]: ids }, ownerId },
    attributes: ["id"],
  });
  const found = new Set(rows.map((row) => String(row.id)));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    throw forbidden(`Projects not accessible to the key owner: ${missing.join(", ")}`);
  }
}

export function createWorkerKeys(): WorkerKeys {
  return {
    /**
     * A user issues keys for themself. An agent may issue keys too (it has full access except
     * approval), but only for its own owner and a subset of its own allowedProjectIds — a restricted
     * agent never mints an unrestricted key.
     */
    async issue(actor, input) {
      const name = typeof input?.name === "string" ? input.name.trim() : "";
      if (!name) throw new WorkflowError("VALIDATION", "name is required");
      if (name.length > 255) throw new WorkflowError("VALIDATION", "name is longer than 255 characters");
      let allowed = [...new Set(toIdArray(input.allowedProjectIds ?? []))];
      const scope = input.scope ?? null;
      if (scope !== null && !(WORKER_SCOPES as readonly string[]).includes(scope)) {
        throw new WorkflowError("VALIDATION", `scope must be one of ${WORKER_SCOPES.join(", ")}`);
      }

      let ownerId: number;
      if (actor.type === "user") {
        ownerId = actor.userId;
        await assertOwnedProjects(ownerId, allowed, actor.isAdmin);
      } else if (actor.type === "agent") {
        if (actor.ownerId === null) throw forbidden("This worker has no owner and cannot issue keys");
        ownerId = actor.ownerId;
        if (actor.allowedProjectIds.length) {
          if (!allowed.length) {
            allowed = [...actor.allowedProjectIds];
          } else {
            const outside = allowed.filter((id) => !actor.allowedProjectIds.includes(id));
            if (outside.length) {
              throw forbidden(`allowedProjectIds must be a subset of this worker's projects; not allowed: ${outside.join(", ")}`);
            }
          }
        }
        await assertOwnedProjects(ownerId, allowed, false);
      } else {
        throw forbidden("Only a user or an agent can issue worker keys");
      }

      const { key, keyHash, keyPrefix } = newKey();
      const row = await AgentWorkerModel.create({
        ownerId,
        name,
        keyHash,
        keyPrefix,
        status: "active",
        allowedProjectIds: allowed,
        scope,
      } as never);
      return { workerId: String(row.id), key };
    },

    async rotate(actor, workerId) {
      const row = await loadWorkerFor(actor, workerId);
      if (row.status === "revoked") throw new WorkflowError("CONFLICT", "A revoked worker cannot get a new key");
      const { key, keyHash, keyPrefix } = newKey();
      await row.update({ keyHash, keyPrefix });
      return { key };
    },

    async setStatus(actor, workerId, status) {
      if (!(WORKER_STATUSES as readonly string[]).includes(status)) {
        throw new WorkflowError("VALIDATION", `status must be one of ${WORKER_STATUSES.join(", ")}`);
      }
      const row = await loadWorkerFor(actor, workerId);
      if (row.status === "revoked" && status !== "revoked") {
        throw new WorkflowError("CONFLICT", "A revoked worker cannot be reactivated; issue a new key");
      }
      await row.update({ status: status as WorkerStatus });
    },

    async resolve(key) {
      if (!looksLikeWorkerKey(key)) return null;
      const keyHash = hashWorkerKey(key);
      const row = await AgentWorkerModel.findOne({ where: { keyHash } });
      // The lookup is by hash (an index); the compare is constant-time all the same.
      if (!row || !sameHash(row.keyHash, keyHash)) return null;
      if (row.status !== "active") return null;

      await touchWorker(row);
      return agentActorOf(row);
    },
  };
}
