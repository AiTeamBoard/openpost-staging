import { Op } from "sequelize";
import { normalizeUser } from "../../../app-openpost/services/AuthService.js";
import { MobileDeviceModel } from "../../models/MobileDevice.js";
import { loadUserRow, userModel } from "../devices.js";
import type { PushMessage, PushProvider } from "./types.js";

/**
 * The part every OpenPost push shares: who may hear about a project, their phones, their language, and what to
 * do with FCM's answers. A sender (approvals.ts, events.ts) only decides WHAT to say to one person.
 *
 * - Who: the project's owner and the administrators — the only people a project is visible to
 *   (`services/workflow/access.ts`). Minus the person who caused the event.
 * - One message per phone per person (a phone signed in twice as one person is one phone).
 * - Fire-and-forget: a failure is logged, a token FCM calls dead is forgotten (the sign-in stays).
 */

export type Log = Pick<Console, "warn" | "error">;
export type Lang = "ru" | "en";
export const langOf = (value: string | undefined): Lang => (String(value ?? "").toLowerCase().startsWith("en") ? "en" : "ru");

export const PUSH_TTL = "86400s";

export interface AudienceDeps {
  /** UserAP ids of the administrators (they see every project). */
  adminIds?: () => Promise<number[]>;
  /** The person to notify, or null when the account is gone / blocked. */
  personOf?: (userId: number) => Promise<{ language: string } | null>;
  serverUrl?: () => string;
}

export interface Audience {
  adminIds: () => Promise<number[]>;
  personOf: (userId: number) => Promise<{ language: string } | null>;
  serverUrl: () => string;
}

export function audienceOf(deps: AudienceDeps): Audience {
  return {
    serverUrl: deps.serverUrl ?? (() => (process.env.PUBLIC_URL ?? "").trim().replace(/\/+$/, "")),
    adminIds:
      deps.adminIds ??
      (async () => {
        const rows = (await userModel().findAll({ attributes: ["id"], where: { isAdministrator: true } })) as Array<{ id: unknown }>;
        return rows.map((r) => Number(r.id)).filter(Number.isFinite);
      }),
    personOf:
      deps.personOf ??
      (async (userId: number) => {
        const user = normalizeUser(await loadUserRow(userId));
        return user ? { language: user.language } : null;
      }),
  };
}

/** One recipient's phone, as the message builder sees it. */
export interface Addressee {
  userId: number;
  lang: Lang;
  token: string;
  deviceId: string;
  platform: string;
  server: string;
}

/**
 * Sends `build(addressee)` to every phone of the project's people. `build` returns null to skip someone
 * (nothing of theirs to say). Resolves to the number of pushes FCM accepted.
 */
export async function sendToProject(
  p: {
    provider: PushProvider;
    audience: Audience;
    log: Log;
    ownerId: number | null | undefined;
    /** People not to tell (who did it). */
    exclude?: Iterable<number>;
    build: (a: Addressee) => PushMessage | null;
  },
): Promise<number> {
  const recipients = new Set<number>(await p.audience.adminIds());
  if (p.ownerId != null) recipients.add(Number(p.ownerId));
  for (const id of p.exclude ?? []) recipients.delete(Number(id));
  if (!recipients.size) return 0;

  const devices = await MobileDeviceModel.findAll({
    where: { ownerId: { [Op.in]: [...recipients] }, pushToken: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: "" }] } },
  });
  const server = p.audience.serverUrl();
  const sent: Array<Promise<{ token: string; ok: boolean; dead: boolean }>> = [];
  const seen = new Set<string>();
  const people = new Map<number, { language: string } | null>();

  for (const device of devices) {
    const userId = Number(device.ownerId);
    const token = String(device.pushToken);
    const dedupe = `${userId}|${token}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    if (!people.has(userId)) people.set(userId, await p.audience.personOf(userId).catch(() => null));
    const person = people.get(userId);
    if (!person) continue;

    const message = p.build({ userId, lang: langOf(person.language), token, deviceId: String(device.id), platform: String(device.platform), server });
    if (!message) continue;
    sent.push(
      p.provider.send(message).then((result) => {
        if (!result.success && result.reason !== "invalid-token") p.log.warn(`[openpost/push] to a ${device.platform} device failed: ${result.reason} — ${result.error ?? ""}`);
        return { token, ok: result.success, dead: !result.success && result.reason === "invalid-token" };
      }),
    );
  }

  const results = await Promise.all(sent);
  const dead = results.filter((r) => r.dead).map((r) => r.token);
  if (dead.length) {
    await MobileDeviceModel.update({ pushToken: null, pushTokenAt: null }, { where: { pushToken: { [Op.in]: dead } } });
    p.log.warn(`[openpost/push] forgot ${dead.length} dead push token(s)`);
  }
  return results.filter((r) => r.ok).length;
}

/** Superizer's envelope + OpenPost's routing fields; every value a string (FCM data). */
export function envelope(text: { title: string; body: string }, fields: Record<string, string | number | null | undefined>): Record<string, string> {
  const data: Record<string, string> = {
    // Superizer's push router drops anything without these two (host/push/PushRouter.kt): the schema of its
    // envelope and the app the message is for. `title`/`body` are what it draws while the app is open (a closed
    // app shows the `notification` block, drawn by the system).
    schemaVersion: "1",
    appId: "openpost",
    title: text.title,
    body: text.body,
  };
  for (const [k, v] of Object.entries(fields)) data[k] = v == null ? "" : String(v);
  return data;
}

/** The FCM `android` + `apns` halves: a channel, how loud, and one card per subject (a later push replaces it). */
export function delivery(p: { channelId: string; subject: string; urgent: boolean }): Pick<PushMessage, "android" | "apns"> {
  const subject = p.subject.slice(0, 64);
  return {
    android: { priority: p.urgent ? "HIGH" : "NORMAL", collapseKey: subject, ttl: PUSH_TTL, notification: { channelId: p.channelId } },
    apns: {
      headers: { "apns-collapse-id": subject, "apns-priority": p.urgent ? "10" : "5" },
      payload: { aps: { ...(p.urgent ? { sound: "default" } : {}), "thread-id": subject } },
    },
  };
}

/** Runs `fn` after the write's transaction commits (a rolled-back write is not news), or now without one. */
export function afterCommit(options: unknown, fn: () => void): void {
  const t = (options as { transaction?: { afterCommit?: (fn: () => void) => void } | null } | undefined)?.transaction;
  if (t && typeof t.afterCommit === "function") t.afterCommit(fn);
  else fn();
}

/** A short one-line excerpt. */
export function excerpt(text: string | null | undefined, max = 140): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
