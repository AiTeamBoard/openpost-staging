/**
 * Ids of OpenPost's own rows: UUIDv7 strings. v7 starts with the creation time, and the generator is
 * monotonic inside the process, so `ORDER BY id` still means «in the order of creation» — the journal,
 * the work log, the task queue and the notifier's cursor rely on it. Users are adminizer's and keep
 * their numbers.
 */
import { randomBytes } from "node:crypto";

export type Id = string;

/** Matches no row. For `IN (…)` of an empty list: Postgres refuses anything that is not a uuid. */
export const NIL_ID: Id = "00000000-0000-0000-0000-000000000000";

export const ID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const ID_RE = new RegExp(ID_PATTERN);

/** An id as it came from outside → canonical (lower case), or null when it is not one. */
export function parseId(value: unknown): Id | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return ID_RE.test(v) ? v.toLowerCase() : null;
}

export const isId = (value: unknown): value is Id => parseId(value) !== null;

/** A UUIDv7 from its parts. `seq` is 12 bits and orders the ids of one millisecond. */
export function uuid7(ms: number, seq: number): Id {
  const time = Math.floor(ms).toString(16).padStart(12, "0");
  const tail = randomBytes(8);
  tail[0] = (tail[0] & 0x3f) | 0x80; // variant 10
  const hex = tail.toString("hex");
  return `${time.slice(0, 8)}-${time.slice(8, 12)}-7${seq.toString(16).padStart(3, "0")}-${hex.slice(0, 4)}-${hex.slice(4)}`;
}

let lastMs = 0;
let seq = 0;

export function newId(): Id {
  const now = Date.now();
  if (now > lastMs) {
    lastMs = now;
    seq = 0;
  } else if (seq < 0xfff) {
    seq += 1;
  } else {
    lastMs += 1;
    seq = 0;
  }
  return uuid7(lastMs, seq);
}
