/**
 * Prototype («Прототип»): a `generate` task may name one account to make first. The task covers only
 * that account; the others are kept in `payload.prototype` and get their own task when a human approves
 * the prototype. Until then an agent can't add them to the publication.
 */

export interface Prototype {
  accountId: number;
  restAccountIds: number[];
  /** The task made for the rest once the prototype was approved. */
  releasedTaskId: number | null;
}

export function prototypeOf(payload: unknown): Prototype | null {
  const value = typeof payload === "string" ? (JSON.parse(payload) as unknown) : payload;
  const p = (value as { prototype?: Partial<Prototype> } | null)?.prototype;
  if (!p || typeof p.accountId !== "number" || !Array.isArray(p.restAccountIds)) return null;
  return {
    accountId: p.accountId,
    restAccountIds: p.restAccountIds.map(Number),
    releasedTaskId: typeof p.releasedTaskId === "number" ? p.releasedTaskId : null,
  };
}
