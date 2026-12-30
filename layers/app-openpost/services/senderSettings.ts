import { Op } from "sequelize";
import type { AccountModel } from "../models/Account.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { hasSender, senderFor, telegramSender } from "./publisher/Publisher.js";
import { telegramCredentialsOf } from "./publisher/telegram.js";
import { updateAccountSettings } from "./workflow/accountChanges.js";
import { WorkflowError } from "./workflow/contracts.js";

/**
 * Connecting an account to OpenPost's own sender (publishMode, bot token, channel, stories), shared by
 * GraphQL and MCP. Callers check project access; the credentials never leave this module.
 */

export interface SenderCheckResult {
  ok: boolean;
  label: string | null;
  error: string | null;
}

const invalid = (message: string, field: string) => new WorkflowError("VALIDATION", message, { field });

/** Only the sender's keys; other credentials (v1 token…) are kept. */
const SENDER_KEYS = ["botToken", "chatId", "businessConnectionId"];

function credentialsOf(row: AccountModel): Record<string, unknown> {
  const raw = row.credentials as unknown;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) ?? {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" ? { ...(raw as Record<string, unknown>) } : {};
}

export function senderConfigured(row: AccountModel): boolean {
  return row.socialNetwork === "telegram" ? telegramCredentialsOf(credentialsOf(row)) !== null : false;
}

export function storiesConfigured(row: AccountModel): boolean {
  return row.socialNetwork === "telegram" && !!telegramCredentialsOf(credentialsOf(row))?.businessConnectionId;
}

/** publishMode=openpost only where OpenPost has a sender (Telegram for now). */
export function assertPublishMode(network: string, mode: string | undefined): void {
  if (mode === "openpost" && !hasSender(network)) {
    throw invalid(`OpenPost can't post to ${network} itself; publishMode openpost is available for: telegram`, "publishMode");
  }
}

/** A post queued or being sent must not move to another sender or channel under its feet. */
export async function assertNothingInFlight(accountId: string, action: string, field: string): Promise<void> {
  const inFlight = await PostVariantModel.count({ where: { accountId, status: { [Op.in]: ["scheduled", "publishing"] } } });
  if (inFlight > 0) {
    throw new WorkflowError("CONFLICT", `The account has ${inFlight} post(s) scheduled or being published; finish or revoke them before ${action}`, {
      field,
    });
  }
}

export async function checkAccountSender(row: AccountModel): Promise<SenderCheckResult> {
  const sender = senderFor(row.socialNetwork);
  if (!sender) return { ok: false, label: null, error: `OpenPost не умеет публиковать в ${row.socialNetwork} сам.` };
  if (!senderConfigured(row)) return { ok: false, label: null, error: "Бот не настроен: укажите токен бота и chat id канала." };
  const result = await sender.check(credentialsOf(row));
  return result.ok ? { ok: true, label: result.label, error: null } : { ok: false, label: null, error: result.error };
}

/** Saved only when the bot check passes. */
export async function setTelegramBot(row: AccountModel, botToken: string, chatId: string): Promise<SenderCheckResult> {
  if (row.socialNetwork !== "telegram") throw invalid("A Telegram bot can only be set on a Telegram account", "accountId");
  await assertNothingInFlight(row.id, "changing the bot or channel", "chatId");
  if (!botToken) throw invalid("botToken is required", "botToken");
  if (!/^(-?\d{1,20}|@[A-Za-z0-9_]{4,64})$/.test(chatId)) {
    throw invalid("chatId: numeric id (-100…) or @channelusername", "chatId");
  }
  const result = await senderFor("telegram")!.check({ botToken, chatId });
  if (!result.ok) return { ok: false, label: null, error: result.error };
  await updateAccountSettings(row, { credentials: { ...credentialsOf(row), botToken, chatId } });
  return { ok: true, label: result.label, error: null };
}

/** Stories go through a Telegram Business connection; without an id the bot's latest one is looked up. */
export async function setTelegramStoriesConnection(
  row: AccountModel,
  opts: { businessConnectionId?: string | null; clear?: boolean },
): Promise<SenderCheckResult> {
  if (row.socialNetwork !== "telegram") throw invalid("Stories via a bot are only for Telegram accounts", "accountId");
  await assertNothingInFlight(row.id, "changing the stories connection", "businessConnectionId");
  const credentials = credentialsOf(row);
  if (opts.clear) {
    delete credentials.businessConnectionId;
    await updateAccountSettings(row, { credentials });
    return { ok: true, label: null, error: null };
  }
  const c = telegramCredentialsOf(credentials);
  if (!c) return { ok: false, label: null, error: "Сначала подключите бота: токен и chat id." };
  const tg = telegramSender();
  let connectionId = opts.businessConnectionId?.trim() || "";
  if (!connectionId) {
    const found = await tg.findBusinessConnection(c.botToken);
    if (!found.ok) return { ok: false, label: null, error: found.error };
    connectionId = found.id;
  }
  const result = await tg.readiness!({ ...credentials, businessConnectionId: connectionId }, "story");
  if (!result.ok) return { ok: false, label: null, error: result.checks.find((x) => !x.ok)?.text ?? "Подключение не подходит" };
  await updateAccountSettings(row, { credentials: { ...credentials, businessConnectionId: connectionId } });
  return { ok: true, label: result.label, error: null };
}

export async function clearAccountSender(row: AccountModel): Promise<void> {
  await assertNothingInFlight(row.id, "disconnecting the bot", "id");
  const credentials = credentialsOf(row);
  for (const key of SENDER_KEYS) delete credentials[key];
  await updateAccountSettings(row, { credentials });
}
