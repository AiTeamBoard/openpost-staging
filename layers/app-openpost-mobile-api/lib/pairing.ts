import { randomInt } from "node:crypto";
import { Op } from "sequelize";
import { MobilePairingCodeModel } from "../models/MobilePairingCode.js";
import { sha256 } from "./devices.js";

/**
 * One-time pairing codes («Подключить приложение»): 8 characters of a 32-letter alphabet without
 * look-alikes (0/O, 1/I), shown as `ABCD-EFGH` — 40 bits, five minutes, one use, and `/auth/pair` counts
 * failed attempts per address. Only the sha256 of the normalized code is stored.
 */
export const PAIRING_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const PAIRING_CODE_LENGTH = 8;

export function pairingTtlSeconds(): number {
  const n = Number(process.env.MOBILE_PAIRING_TTL_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 300;
}

/** Whatever the person typed → the canonical 8 characters, or null. */
export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of s) if (!PAIRING_ALPHABET.includes(ch)) return null;
  return s;
}

export function formatCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

const hashCode = (code: string) => sha256(`pair:${code}`);

/** A new code for the person; earlier unused codes of theirs stop working. */
export async function createPairingCode(ownerId: number): Promise<{ code: string; expiresAt: Date }> {
  const now = new Date();
  await MobilePairingCodeModel.destroy({ where: { expiresAt: { [Op.lt]: new Date(now.getTime() - 24 * 3600_000) } } });
  await MobilePairingCodeModel.update({ usedAt: now }, { where: { ownerId, usedAt: null } });
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  const expiresAt = new Date(now.getTime() + pairingTtlSeconds() * 1000);
  await MobilePairingCodeModel.create({ ownerId, codeHash: hashCode(code), expiresAt } as never);
  return { code: formatCode(code), expiresAt };
}

/**
 * Takes the code (once): the owner's id, or null when it is unknown, used or expired. The update is
 * conditional, so two devices racing with one code cannot both win.
 */
export async function consumePairingCode(raw: unknown): Promise<{ id: string; ownerId: number } | null> {
  const code = normalizeCode(raw);
  if (!code) return null;
  const row = await MobilePairingCodeModel.findOne({ where: { codeHash: hashCode(code) } });
  if (!row || row.usedAt || new Date(row.expiresAt).getTime() <= Date.now()) return null;
  const [count] = await MobilePairingCodeModel.update({ usedAt: new Date() }, { where: { id: row.id, usedAt: null } });
  return count === 1 ? { id: String(row.id), ownerId: Number(row.ownerId) } : null;
}

export async function linkPairingDevice(codeId: string, deviceId: string): Promise<void> {
  await MobilePairingCodeModel.update({ deviceId }, { where: { id: codeId } });
}
