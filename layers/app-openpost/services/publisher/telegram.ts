import { readFile } from "node:fs/promises";
import type { PlatformPostInput, PlatformPostResult, PlatformSender, TelegramCredentials } from "../workflow/contracts.js";

/**
 * OpenPost's own Telegram sender: a bot the user added to the channel as an administrator; the
 * account stores `{ botToken, chatId }` in `credentials`. Bot API over global fetch, no deps.
 *
 * Text is sent as plain text (no parse_mode). Limits: message 4096, caption 1024 characters.
 *  - text only → sendMessage (split into several messages when longer than 4096);
 *  - 1 media → sendPhoto / sendVideo / sendDocument with the caption; a longer text goes as a reply;
 *  - 2–10 media → sendMediaGroup, caption on the first item (more than 10 → several groups).
 * externalUrl: https://t.me/<username>/<id> (public), https://t.me/c/<id without -100>/<id> (private).
 * A 429 is retried once after `retry_after`.
 */

export const TELEGRAM_TEXT_LIMIT = 4096;
export const TELEGRAM_CAPTION_LIMIT = 1024;
const MEDIA_GROUP_MAX = 10;

export interface TelegramSenderOptions {
  fetch?: typeof fetch;
  /** Bot API base; default env TELEGRAM_API_BASE, then https://api.telegram.org. */
  apiBase?: string;
  sleep?: (ms: number) => Promise<void>;
  readFile?: (path: string) => Promise<Uint8Array>;
}

export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    readonly description: string,
  ) {
    super(`Telegram ${method}: ${code} ${description}`);
    this.name = "TelegramApiError";
  }
}

interface TgChat {
  id: number | string;
  type?: string;
  title?: string;
  username?: string;
}
interface TgMessage {
  message_id: number;
  date?: number;
  chat?: TgChat;
}

export function telegramCredentialsOf(credentials: Record<string, unknown> | null | undefined): TelegramCredentials | null {
  const botToken = typeof credentials?.botToken === "string" ? credentials.botToken.trim() : "";
  const chatId = typeof credentials?.chatId === "string" || typeof credentials?.chatId === "number" ? String(credentials.chatId).trim() : "";
  return botToken && chatId ? { botToken, chatId } : null;
}

/** Splits text into chunks of at most `limit` characters, preferring paragraph/line/word breaks. */
export function splitText(text: string, limit = TELEGRAM_TEXT_LIMIT): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = Math.max(window.lastIndexOf("\n\n"), -1);
    if (cut < limit / 2) cut = window.lastIndexOf("\n");
    if (cut < limit / 2) cut = window.lastIndexOf(" ");
    if (cut < limit / 2) cut = limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** t.me link of a channel message, or null (a private chat without the -100 form, a group by id). */
export function telegramMessageUrl(chat: TgChat, messageId: number): string | null {
  if (chat.username) return `https://t.me/${chat.username}/${messageId}`;
  const id = String(chat.id);
  if (id.startsWith("-100")) return `https://t.me/c/${id.slice(4)}/${messageId}`;
  return null;
}

/** Russian explanation of a Bot API error for the UI. */
export function explainTelegramError(e: unknown, stage: "token" | "chat" | "send" = "send"): string {
  if (e instanceof TelegramApiError) {
    const d = e.description.toLowerCase();
    if (e.code === 401 || d.includes("unauthorized")) return "Неверный токен бота: Telegram его не принял. Проверьте токен у @BotFather.";
    if (e.code === 404 && stage === "token") return "Неверный токен бота: Telegram его не принял. Проверьте токен у @BotFather.";
    if (d.includes("chat not found")) {
      return "Канал не найден: проверьте chat id (@username канала или -100…) и что бот добавлен в канал администратором.";
    }
    if (d.includes("not a member") || d.includes("kicked") || d.includes("not enough rights") || d.includes("have no rights") || e.code === 403) {
      return "Бот не добавлен в канал администратором (или у него нет права «Публикация сообщений»).";
    }
    if (e.code === 429) return "Telegram ограничил частоту запросов (429). Попробуйте позже.";
    if (d.includes("wrong file") || d.includes("failed to get http url content") || d.includes("file is too big")) {
      return `Telegram не принял файл: ${e.description}`;
    }
    return `Ошибка Telegram (${e.code}): ${e.description}`;
  }
  return `Не удалось связаться с Telegram: ${e instanceof Error ? e.message : String(e)}`;
}

function mediaType(kind: string, mimeType: string): "photo" | "video" | "document" {
  if (kind === "image" || mimeType.startsWith("image/")) return mimeType === "image/gif" ? "document" : "photo";
  if (kind === "video" || mimeType.startsWith("video/")) return "video";
  return "document";
}

const SEND_METHOD = { photo: "sendPhoto", video: "sendVideo", document: "sendDocument" } as const;

export function createTelegramSender(opts: TelegramSenderOptions = {}): PlatformSender {
  const doFetch = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const read = opts.readFile ?? ((p: string) => readFile(p));
  const apiBase = () => (opts.apiBase ?? process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, "");

  async function call<T>(token: string, method: string, body: Record<string, unknown> | (() => FormData)): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const init: RequestInit =
        typeof body === "function"
          ? { method: "POST", body: body() }
          : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
      const res = await doFetch(`${apiBase()}/bot${token}/${method}`, init);
      let json: { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } } = {};
      try {
        json = (await res.json()) as typeof json;
      } catch {
        json = {};
      }
      if (json.ok) return json.result as T;
      const code = json.error_code ?? res.status;
      const retryAfter = json.parameters?.retry_after;
      if (code === 429 && attempt === 1) {
        await sleep(Math.min(Math.max(Number(retryAfter) || 1, 0), 60) * 1000);
        continue;
      }
      throw new TelegramApiError(method, code, json.description ?? `HTTP ${res.status}`);
    }
  }

  function creds(credentials: Record<string, unknown>): TelegramCredentials {
    const c = telegramCredentialsOf(credentials);
    if (!c) throw new Error("Telegram-бот не настроен: нужен токен бота и chat id канала.");
    return c;
  }

  async function fileForm(fields: Record<string, string | undefined>, files: Array<{ field: string; path: string; name: string; mimeType: string }>) {
    const blobs = await Promise.all(files.map(async (f) => ({ ...f, blob: new Blob([new Uint8Array(await read(f.path))], { type: f.mimeType }) })));
    return () => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, v);
      for (const f of blobs) form.append(f.field, f.blob, f.name);
      return form;
    };
  }

  return {
    network: "telegram",

    async check(credentials) {
      const c = telegramCredentialsOf(credentials);
      if (!c) return { ok: false, error: "Укажите токен бота и chat id канала (@username или -100…)." };
      let me: { id: number; username?: string };
      try {
        me = await call(c.botToken, "getMe", {});
      } catch (e) {
        return { ok: false, error: explainTelegramError(e, "token") };
      }
      let chat: TgChat;
      try {
        chat = await call<TgChat>(c.botToken, "getChat", { chat_id: c.chatId });
      } catch (e) {
        return { ok: false, error: explainTelegramError(e, "chat") };
      }
      try {
        const member = await call<{ status: string; can_post_messages?: boolean }>(c.botToken, "getChatMember", {
          chat_id: c.chatId,
          user_id: me.id,
        });
        const admin = member.status === "administrator" || member.status === "creator";
        if (!admin || (chat.type === "channel" && member.status === "administrator" && member.can_post_messages === false)) {
          return { ok: false, error: "Бот не добавлен в канал администратором (или у него нет права «Публикация сообщений»)." };
        }
      } catch (e) {
        return { ok: false, error: explainTelegramError(e, "chat") };
      }
      const title = chat.title ?? (chat.username ? `@${chat.username}` : String(chat.id));
      return { ok: true, label: `@${me.username ?? me.id} → ${title}` };
    },

    async send(credentials, post: PlatformPostInput): Promise<PlatformPostResult> {
      const c = creds(credentials);
      const chat = await call<TgChat>(c.botToken, "getChat", { chat_id: c.chatId });
      const chatId = c.chatId;
      const text = [post.title?.trim(), post.text?.trim()].filter(Boolean).join("\n\n");
      const sent: TgMessage[] = [];
      const sendTexts = async (chunks: string[], replyTo?: number) => {
        for (const chunk of chunks) {
          const message = await call<TgMessage>(c.botToken, "sendMessage", {
            chat_id: chatId,
            text: chunk,
            ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
          });
          sent.push(message);
        }
      };

      const media = post.media ?? [];
      if (media.length === 0) {
        if (!text) throw new Error("Пустой пост: нет ни текста, ни медиа.");
        await sendTexts(splitText(text));
      } else {
        const fits = text.length <= TELEGRAM_CAPTION_LIMIT;
        const caption = fits && text ? text : undefined;
        if (media.length === 1) {
          const m = media[0];
          const type = mediaType(m.kind, m.mimeType);
          const form = await fileForm({ chat_id: chatId, caption }, [{ field: type, path: m.path, name: m.name, mimeType: m.mimeType }]);
          sent.push(await call<TgMessage>(c.botToken, SEND_METHOD[type], form));
        } else {
          for (let start = 0; start < media.length; start += MEDIA_GROUP_MAX) {
            const group = media.slice(start, start + MEDIA_GROUP_MAX);
            // A lone leftover item can't be a group: send it on its own.
            if (group.length === 1) {
              const m = group[0];
              const type = mediaType(m.kind, m.mimeType);
              const form = await fileForm({ chat_id: chatId }, [{ field: type, path: m.path, name: m.name, mimeType: m.mimeType }]);
              sent.push(await call<TgMessage>(c.botToken, SEND_METHOD[type], form));
              continue;
            }
            const items = group.map((m, i) => ({
              type: mediaType(m.kind, m.mimeType),
              media: `attach://file${i}`,
              ...(start === 0 && i === 0 && caption ? { caption } : {}),
            }));
            const form = await fileForm(
              { chat_id: chatId, media: JSON.stringify(items) },
              group.map((m, i) => ({ field: `file${i}`, path: m.path, name: m.name, mimeType: m.mimeType })),
            );
            sent.push(...(await call<TgMessage[]>(c.botToken, "sendMediaGroup", form)));
          }
        }
        if (!fits && text) await sendTexts(splitText(text), sent[0]?.message_id);
      }

      const first = sent[0];
      return {
        externalUrl: first ? telegramMessageUrl({ ...chat, ...(first.chat?.username ? { username: first.chat.username } : {}) }, first.message_id) : null,
        publishedAt: first?.date ? new Date(first.date * 1000) : new Date(),
        platformIds: sent.map((m) => String(m.message_id)),
      };
    },
  };
}
