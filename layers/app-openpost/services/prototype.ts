import { isId } from "../models/ids.js";
/**
 * Prototype («Прототип»): a `generate` task for several platforms always starts with one of them. The
 * task covers only that account; the others are kept in `payload.prototype`. Once a human approves the
 * prototype, they choose which of the others to make next (`continuePrototype`). An agent never adds a
 * platform to a publication before something in it is approved.
 */

export interface Prototype {
  accountId: string;
  restAccountIds: string[];
}

export function prototypeOf(payload: unknown): Prototype | null {
  const value = typeof payload === "string" ? (JSON.parse(payload) as unknown) : payload;
  const p = (value as { prototype?: Partial<Prototype> } | null)?.prototype;
  if (!p || !isId(p.accountId) || !Array.isArray(p.restAccountIds)) return null;
  return { accountId: p.accountId, restAccountIds: p.restAccountIds.filter(isId) };
}
