import { createHash, randomBytes } from "node:crypto";
import type { Request } from "express";
import { Op } from "sequelize";
import { normalizeUser, type AuthUser } from "../../app-openpost/services/AuthService.js";
import { MobileDeviceModel } from "../models/MobileDevice.js";

/**
 * Device tokens: `opm_` + 32 random bytes (base64url, 43 chars), shown once — in the answer of the
 * sign-in or the pairing — and kept by the app only. The server stores the sha256.
 */
export const DEVICE_TOKEN_PREFIX = "opm_";
/** lastSeenAt is written at most this often per device. */
const LAST_SEEN_RESOLUTION_MS = 60_000;

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** What a device remembers of the password it was signed in with; null when the account has none. */
export function credentialStampOf(passwordHashed: unknown): string | null {
  return typeof passwordHashed === "string" && passwordHashed ? sha256(`stamp:${passwordHashed}`) : null;
}

export type UserRow = Record<string, any>;

/** adminizer's UserAP model (the app-manager's sequelize). */
export function userModel(): any {
  const model = MobileDeviceModel.sequelize?.models?.UserAP;
  if (!model) throw new Error("UserAP is not registered");
  return model;
}

export async function loadUserRow(userId: number): Promise<UserRow | null> {
  const row = await userModel().findByPk(userId);
  return row ? (row.toJSON?.() ?? row) : null;
}

export interface DeviceInfo {
  name: string;
  platform: string;
  appVersion?: string | null;
}

/** `{name, platform, appVersion?}` from a request body, or null when it is missing / malformed. */
export function deviceInfoOf(raw: unknown): DeviceInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const name = typeof d.name === "string" ? d.name.trim() : "";
  const platform = typeof d.platform === "string" ? d.platform.trim().toLowerCase() : "";
  if (!name || !platform) return null;
  const appVersion = typeof d.appVersion === "string" && d.appVersion.trim() ? d.appVersion.trim().slice(0, 32) : null;
  return { name: name.slice(0, 100), platform: platform.slice(0, 32), appVersion };
}

export async function issueDeviceToken(
  user: UserRow,
  device: DeviceInfo,
  connectedVia: "password" | "pairing",
): Promise<{ token: string; device: MobileDeviceModel }> {
  const token = `${DEVICE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const row = await MobileDeviceModel.create({
    ownerId: Number(user.id),
    name: device.name,
    platform: device.platform,
    appVersion: device.appVersion ?? null,
    connectedVia,
    tokenHash: sha256(token),
    credentialStamp: credentialStampOf(user.passwordHashed),
    lastSeenAt: new Date(),
  } as never);
  return { token, device: row };
}

/** The request's device (set by the token resolver), for /me and /auth/logout. */
export const DEVICE_ON_REQUEST = Symbol("openpost.mobileDevice");
export type RequestWithDevice = Request & { [DEVICE_ON_REQUEST]?: MobileDeviceModel };

/**
 * The person behind a device, or null: an unknown device, a deleted / blocked account, or a password
 * changed since the sign-in (the device row is then deleted — «смена пароля отзывает устройства»).
 * Marks the device seen (coarsely).
 */
export async function userOfDevice(device: MobileDeviceModel | null): Promise<AuthUser | null> {
  if (!device) return null;
  const record = await loadUserRow(Number(device.ownerId));
  const user = normalizeUser(record);
  if (!record || !user) return null;
  if (device.credentialStamp !== credentialStampOf(record.passwordHashed)) {
    await device.destroy().catch(() => undefined);
    return null;
  }
  const last = device.lastSeenAt ? new Date(device.lastSeenAt).getTime() : 0;
  if (Date.now() - last > LAST_SEEN_RESOLUTION_MS) {
    await device.update({ lastSeenAt: new Date() }, { silent: true }).catch(() => undefined);
  }
  return user;
}

/** AuthService token resolver for `opm_…` (registered in the layer's mount). */
export async function resolveDeviceToken(token: string, req: Request): Promise<AuthUser | null> {
  if (!token.startsWith(DEVICE_TOKEN_PREFIX) || token.length < DEVICE_TOKEN_PREFIX.length + 20 || token.length > 200) return null;
  const device = await MobileDeviceModel.findOne({ where: { tokenHash: sha256(token) } });
  const user = await userOfDevice(device);
  if (user && device) (req as RequestWithDevice)[DEVICE_ON_REQUEST] = device;
  return user;
}

/** The devices of a person, newest first; rows signed in under an older password are dropped on the way. */
export async function listDevices(userId: number): Promise<MobileDeviceModel[]> {
  const record = await loadUserRow(userId);
  const stamp = credentialStampOf(record?.passwordHashed);
  const rows = await MobileDeviceModel.findAll({ where: { ownerId: userId }, order: [["createdAt", "DESC"]] });
  const stale = rows.filter((r) => r.credentialStamp !== stamp);
  if (stale.length) await MobileDeviceModel.destroy({ where: { id: { [Op.in]: stale.map((r) => r.id) } } });
  return rows.filter((r) => r.credentialStamp === stamp);
}

/** The longest push token accepted: FCM documents no bound; real ones are ~160 chars. */
export const PUSH_TOKEN_MAX = 4096;

/**
 * Remembers (or, with null, forgets) the FCM token of a device. The same token left on an older sign-in of
 * the same person — the app signed in again from the same phone — is cleared there, so one phone is not
 * notified twice. Another person's row with the same token is left alone: two accounts on one phone are
 * two connections of the app and each hears about its own projects.
 */
export async function setPushToken(device: MobileDeviceModel, token: string | null): Promise<void> {
  if (token === null) {
    await device.update({ pushToken: null, pushTokenAt: null }, { silent: true });
    return;
  }
  await MobileDeviceModel.update(
    { pushToken: null, pushTokenAt: null },
    { where: { ownerId: device.ownerId, pushToken: token, id: { [Op.ne]: device.id } }, silent: true },
  );
  await device.update({ pushToken: token, pushTokenAt: new Date() }, { silent: true });
}

export function deviceDTO(row: MobileDeviceModel, currentId?: string | null) {
  return {
    id: String(row.id),
    name: row.name,
    platform: row.platform,
    appVersion: row.appVersion ?? null,
    connectedVia: row.connectedVia,
    connectedAt: new Date(row.createdAt).toISOString(),
    lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt).toISOString() : null,
    /** The app has given this device a push token (the token itself never leaves the server). */
    push: Boolean(row.pushToken),
    ...(currentId !== undefined ? { current: String(row.id) === currentId } : {}),
  };
}
