import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { FormData as UndiciFormData, ProxyAgent, fetch as undiciFetch } from "undici";
import path from "node:path";
import type { VariantFormat } from "../../models/enums.js";
import type { PlatformPostInput, PlatformPostResult, PlatformSender, SenderReadiness, TelegramCredentials } from "../workflow/contracts.js";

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
 *
 * Formats (PlatformPostInput.format):
 *  - post — as above;
 *  - short / video — exactly one video via sendVideo (supports_streaming), caption ≤ 1024, the rest as a reply;
 *  - video_note — «кружок»: a square copy (ffmpeg) via sendVideoNote; it has no caption, the text goes as a reply;
 *  - story — postStory on behalf of the business account connected to the bot
 *    (`credentials.businessConnectionId`, right can_manage_stories): a 1080×1920 photo or a 720×1280 H.265
 *    video ≤ 60 s (ffmpeg copy), caption ≤ 2048, lives 24 h. Bots can't post stories to channels.
 */

export const TELEGRAM_TEXT_LIMIT = 4096;
export const TELEGRAM_CAPTION_LIMIT = 1024;
const MEDIA_GROUP_MAX = 10;
export const TELEGRAM_STORY_CAPTION_LIMIT = 2048;
const STORY_ACTIVE_PERIOD = 86400;

/** A platform-ready copy of a media file (ffmpeg); `cleanup` removes it. */
export interface PreparedFile {
  path: string;
  mimeType: string;
  name: string;
  width?: number;
  height?: number;
  durationSec?: number;
  cleanup(): Promise<void>;
}
export type PrepareKind = "video_note" | "story_video" | "story_photo";

export interface TelegramSenderOptions {
  fetch?: typeof fetch;
  /** Bot API base; default env TELEGRAM_API_BASE, then https://api.telegram.org. */
  apiBase?: string;
  /**
   * HTTP(S) proxy for Bot API calls only (CONNECT), e.g. http://proxy.internal:3128; default env
   * TELEGRAM_PROXY. For hosts where api.telegram.org is blocked. Ignored when `fetch` is given.
   */
  proxy?: string;
  sleep?: (ms: number) => Promise<void>;
  readFile?: (path: string) => Promise<Uint8Array>;
  /** Makes the video note / story copy; default: ffmpeg (services/video/ffmpeg.ts). */
  prepare?: (kind: PrepareKind, file: string) => Promise<PreparedFile>;
}

/** Default `prepare`: ffmpeg copies in a temp dir. */
export async function prepareWithFfmpeg(kind: PrepareKind, file: string): Promise<PreparedFile> {
  const ff = await import("../video/ffmpeg.js");
  const dir = await mkdtemp(path.join(tmpdir(), "openpost-tg-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    if (kind === "story_photo") {
      const out = path.join(dir, "story.jpg");
      await ff.storyPhotoCopy(file, out);
      return { path: out, mimeType: "image/jpeg", name: "story.jpg", width: 1080, height: 1920, cleanup };
    }
    const info = await ff.probe(file);
    if (kind === "video_note") {
      const out = path.join(dir, "note.mp4");
      const side = await ff.videoNoteCopy(file, out, info);
      return { path: out, mimeType: "video/mp4", name: "note.mp4", width: side, height: side, durationSec: Math.min(60, info.durationSec), cleanup };
    }
    const out = path.join(dir, "story.mp4");
    await ff.storyVideoCopy(file, out, info);
    return { path: out, mimeType: "video/mp4", name: "story.mp4", width: 720, height: 1280, durationSec: Math.min(60, info.durationSec), cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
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
  const businessConnectionId = typeof credentials?.businessConnectionId === "string" ? credentials.businessConnectionId.trim() : "";
  return botToken && chatId ? { botToken, chatId, ...(businessConnectionId ? { businessConnectionId } : {}) } : null;
}

/** Formats OpenPost's Telegram sender can post. */
export const TELEGRAM_SENDER_FORMATS: readonly VariantFormat[] = ["post", "short", "video", "video_note", "story"];

interface TgMember {
  status: string;
  can_post_messages?: boolean;
  can_send_messages?: boolean;
  can_send_photos?: boolean;
  can_send_videos?: boolean;
  can_send_video_notes?: boolean;
}
interface TgBusinessConnection {
  id: string;
  user?: { first_name?: string; last_name?: string; username?: string };
  is_enabled?: boolean;
  rights?: { can_manage_stories?: boolean };
}

const CHAT_KIND: Record<string, string> = { channel: "канал", group: "группа", supergroup: "группа", private: "личный чат" };

/**
 * May the bot post this format to the chat? Channel: an administrator with «Публикация сообщений».
 * Group: an administrator, or a member allowed by the group's permissions (restricted: their own).
 */
export function chatRights(
  chat: { type?: string; permissions?: Partial<Record<string, boolean>> },
  member: TgMember,
  format: VariantFormat,
): { ok: boolean; text: string }[] {
  const where = CHAT_KIND[chat.type ?? ""] ?? "чат";
  if (member.status === "left" || member.status === "kicked") return [{ ok: false, text: `Бота нет в ${where === "канал" ? "канале" : "группе"}: добавьте его` }];
  if (chat.type === "channel") {
    if (member.status !== "administrator" && member.status !== "creator") return [{ ok: false, text: "Бот не добавлен в канал администратором" }];
    if (member.status === "administrator" && member.can_post_messages === false) return [{ ok: false, text: "У бота нет права «Публикация сообщений» в канале" }];
    return [{ ok: true, text: "Бот — администратор канала, может публиковать" }];
  }
  if (member.status === "administrator" || member.status === "creator") return [{ ok: true, text: `Бот — администратор (${where}), может публиковать` }];
  // member (group permissions) or restricted (own permissions; supergroups only)
  const perms: Partial<Record<string, boolean>> = member.status === "restricted" ? (member as unknown as Record<string, boolean>) : chat.permissions ?? {};
  const allowed = (key: string) => perms[key] !== false;
  const need: Array<[string, string]> = [["can_send_messages", "писать сообщения"]];
  if (format === "short" || format === "video") need.push(["can_send_videos", "отправлять видео"]);
  if (format === "video_note") need.push(["can_send_video_notes", "отправлять кружки"]);
  const out = need.map(([key, label]) => ({ ok: allowed(key), text: allowed(key) ? `В группе боту можно ${label}` : `В группе боту нельзя ${label}` }));
  if (format === "post" && (!allowed("can_send_photos") || !allowed("can_send_videos"))) {
    out.push({ ok: true, text: "В группе ограничены фото или видео: пост с медиа может не уйти" });
  }
  return out;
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
  if (kind === "image" || mimeType.startsWith("image/")) return mimeType === "image/gif" || mimeType === "image/svg+xml" ? "document" : "photo";
  if (kind === "video" || mimeType.startsWith("video/")) return "video";
  return "document";
}

const SEND_METHOD = { photo: "sendPhoto", video: "sendVideo", document: "sendDocument" } as const;

/** global fetch, through an HTTP proxy when given (undici ProxyAgent: only these requests use it). */
export function proxiedFetch(proxy: string | undefined = process.env.TELEGRAM_PROXY): typeof fetch {
  const url = proxy?.trim();
  if (!url) return (...args: Parameters<typeof fetch>) => fetch(...args);
  const dispatcher = new ProxyAgent(url);
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    // npm undici doesn't take Node's built-in FormData (it would send "[object FormData]"): copy it.
    let body = init?.body as unknown;
    if (body instanceof FormData) {
      const form = new UndiciFormData();
      for (const [key, value] of body.entries()) {
        if (typeof value === "string") form.append(key, value);
        else form.append(key, value as Blob, (value as File).name);
      }
      body = form;
    }
    return undiciFetch(input as never, { ...(init as object), body, dispatcher } as never) as unknown as Promise<Response>;
  }) as typeof fetch;
}

export interface TelegramSender extends PlatformSender {
  /**
   * The bot's latest business connection from getUpdates (`business_connection` updates; they arrive
   * when someone connects the bot in Telegram for Business). Fails when the bot has a webhook.
   */
  findBusinessConnection(botToken: string): Promise<{ ok: true; id: string; label: string } | { ok: false; error: string }>;
}

export function createTelegramSender(opts: TelegramSenderOptions = {}): TelegramSender {
  const doFetch = opts.fetch ?? proxiedFetch(opts.proxy ?? process.env.TELEGRAM_PROXY);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const read = opts.readFile ?? ((p: string) => readFile(p));
  const prepare = opts.prepare ?? prepareWithFfmpeg;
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

  type Inspected =
    | { ok: true; me: { id: number; username?: string }; chat: TgChat & { permissions?: Record<string, boolean> }; member: TgMember; label: string }
    | { ok: false; error: string };

  /** getMe + getChat + getChatMember: who the bot is, where it posts and with what rights. */
  async function inspect(c: TelegramCredentials): Promise<Inspected> {
    let me: { id: number; username?: string };
    try {
      me = await call(c.botToken, "getMe", {});
    } catch (e) {
      return { ok: false, error: explainTelegramError(e, "token") };
    }
    let chat: TgChat & { permissions?: Record<string, boolean> };
    try {
      chat = await call(c.botToken, "getChat", { chat_id: c.chatId });
    } catch (e) {
      return { ok: false, error: explainTelegramError(e, "chat") };
    }
    let member: TgMember;
    try {
      member = await call<TgMember>(c.botToken, "getChatMember", { chat_id: c.chatId, user_id: me.id });
    } catch (e) {
      return { ok: false, error: explainTelegramError(e, "chat") };
    }
    const title = chat.title ?? (chat.username ? `@${chat.username}` : String(chat.id));
    return { ok: true, me, chat, member, label: `@${me.username ?? me.id} → ${title}` };
  }

  async function businessConnection(c: TelegramCredentials): Promise<{ ok: true; label: string } | { ok: false; error: string }> {
    if (!c.businessConnectionId) {
      return {
        ok: false,
        error:
          "Сторис бот публикует только от имени бизнес-аккаунта: включите Business Mode у бота в @BotFather, " +
          "подключите бота в Настройки → Telegram для бизнеса → Чат-боты с правом управлять историями и нажмите «Найти подключение».",
      };
    }
    try {
      const bc = await call<TgBusinessConnection>(c.botToken, "getBusinessConnection", { business_connection_id: c.businessConnectionId });
      const who = [bc.user?.first_name, bc.user?.last_name].filter(Boolean).join(" ") || (bc.user?.username ? `@${bc.user.username}` : "бизнес-аккаунт");
      if (bc.is_enabled === false) return { ok: false, error: `Бизнес-подключение ${who} отключено: подключите бота снова` };
      if (!bc.rights?.can_manage_stories) return { ok: false, error: `У бота нет права управлять историями ${who}: включите его в настройках чат-бота` };
      return { ok: true, label: who };
    } catch (e) {
      return { ok: false, error: `Бизнес-подключение не найдено: ${explainTelegramError(e, "chat")}` };
    }
  }

  /** postStory on behalf of the connected business account (Bot API 9.0). */
  async function sendStory(c: TelegramCredentials, post: PlatformPostInput): Promise<PlatformPostResult> {
    if (!c.businessConnectionId) throw new Error("Сторис: бот не подключён к бизнес-аккаунту (нет business connection).");
    const media = post.media ?? [];
    if (media.length !== 1) throw new Error(`Сторис: нужен ровно один файл — фото или видео (сейчас ${media.length}).`);
    const m = media[0];
    const type = mediaType(m.kind, m.mimeType);
    if (type === "document") throw new Error("Сторис: файл должен быть фото или видео.");
    const text = [post.title?.trim(), post.text?.trim()].filter(Boolean).join("\n\n");
    if (Array.from(text).length > TELEGRAM_STORY_CAPTION_LIMIT) {
      throw new Error(`Подпись к сторис длиннее ${TELEGRAM_STORY_CAPTION_LIMIT} символов.`);
    }
    const copy = await prepare(type === "video" ? "story_video" : "story_photo", m.path);
    try {
      const content =
        type === "video"
          ? { type: "video", video: "attach://story", ...(copy.durationSec ? { duration: Math.min(60, copy.durationSec) } : {}) }
          : { type: "photo", photo: "attach://story" };
      const form = await fileForm(
        {
          business_connection_id: c.businessConnectionId,
          content: JSON.stringify(content),
          active_period: String(STORY_ACTIVE_PERIOD),
          caption: text || undefined,
        },
        [{ field: "story", path: copy.path, name: copy.name, mimeType: copy.mimeType }],
      );
      const story = await call<{ id: number; chat?: TgChat }>(c.botToken, "postStory", form);
      const username = story.chat?.username;
      return {
        externalUrl: username ? `https://t.me/${username}/s/${story.id}` : null,
        publishedAt: new Date(),
        platformIds: [`story:${story.id}`],
      };
    } finally {
      await copy.cleanup().catch(() => undefined);
    }
  }

  return {
    network: "telegram",
    formats: TELEGRAM_SENDER_FORMATS,

    async findBusinessConnection(botToken) {
      let updates: Array<{ update_id: number; business_connection?: TgBusinessConnection }>;
      try {
        updates = await call(botToken, "getUpdates", { allowed_updates: ["business_connection"], timeout: 0, limit: 100 });
      } catch (e) {
        if (e instanceof TelegramApiError && e.code === 409) {
          return { ok: false, error: "У бота настроен webhook — подключения через getUpdates не видны. Вставьте business connection id вручную." };
        }
        return { ok: false, error: explainTelegramError(e, "token") };
      }
      const found = updates.map((u) => u.business_connection).filter((b): b is TgBusinessConnection => !!b?.id);
      const latest = found.reverse().find((b) => b.is_enabled !== false);
      if (!latest) {
        return {
          ok: false,
          error:
            "Подключений не найдено. В Telegram: Настройки → Telegram для бизнеса → Чат-боты → добавьте бота и разрешите ему управлять историями, затем повторите.",
        };
      }
      const who = [latest.user?.first_name, latest.user?.last_name].filter(Boolean).join(" ") || (latest.user?.username ? `@${latest.user.username}` : latest.id);
      return { ok: true, id: latest.id, label: who };
    },

    async check(credentials) {
      const c = telegramCredentialsOf(credentials);
      if (!c) return { ok: false, error: "Укажите токен бота и chat id канала (@username или -100…)." };
      const r = await inspect(c);
      if (!r.ok) return r;
      const rights = chatRights(r.chat, r.member, "post");
      const bad = rights.find((x) => !x.ok);
      if (bad) return { ok: false, error: `${bad.text}.` };
      return { ok: true, label: r.label };
    },

    async readiness(credentials, format): Promise<SenderReadiness> {
      const c = telegramCredentialsOf(credentials);
      if (!c) return { ok: false, label: null, checks: [{ ok: false, level: "error", text: "Бот не настроен: укажите токен бота и chat id канала" }] };
      if (format === "story") {
        const bc = await businessConnection(c);
        return bc.ok
          ? { ok: true, label: `Сторис от имени ${bc.label}`, checks: [{ ok: true, level: "info", text: `Бот подключён к бизнес-аккаунту ${bc.label} и может публиковать истории` }] }
          : { ok: false, label: null, checks: [{ ok: false, level: "error", text: bc.error }] };
      }
      const r = await inspect(c);
      if (!r.ok) return { ok: false, label: null, checks: [{ ok: false, level: "error", text: r.error }] };
      const checks = chatRights(r.chat, r.member, format).map((x) => ({ ok: x.ok, level: x.ok ? ("info" as const) : ("error" as const), text: x.text }));
      return { ok: checks.every((x) => x.ok), label: r.label, checks };
    },

    async send(credentials, post: PlatformPostInput): Promise<PlatformPostResult> {
      const c = creds(credentials);
      const format = post.format ?? "post";
      if (format === "story") return sendStory(c, post);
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
      if (format === "short" || format === "video" || format === "video_note") {
        const videos = media.filter((m) => mediaType(m.kind, m.mimeType) === "video");
        if (videos.length !== 1 || media.length !== 1) {
          throw new Error(`${format === "video_note" ? "Кружок" : "Видео-пост"}: нужно ровно одно видео (сейчас медиа — ${media.length}).`);
        }
        const v = videos[0];
        if (format === "video_note") {
          const copy = await prepare("video_note", v.path);
          try {
            const form = await fileForm(
              { chat_id: chatId, length: copy.width ? String(copy.width) : undefined, duration: copy.durationSec ? String(Math.round(copy.durationSec)) : undefined },
              [{ field: "video_note", path: copy.path, name: copy.name, mimeType: copy.mimeType }],
            );
            sent.push(await call<TgMessage>(c.botToken, "sendVideoNote", form));
          } finally {
            await copy.cleanup().catch(() => undefined);
          }
          if (text) await sendTexts(splitText(text), sent[0]?.message_id);
        } else {
          const fits = text.length <= TELEGRAM_CAPTION_LIMIT;
          const form = await fileForm({ chat_id: chatId, caption: fits && text ? text : undefined, supports_streaming: "true" }, [
            { field: "video", path: v.path, name: v.name, mimeType: v.mimeType },
          ]);
          sent.push(await call<TgMessage>(c.botToken, "sendVideo", form));
          if (!fits && text) await sendTexts(splitText(text), sent[0]?.message_id);
        }
      } else if (media.length === 0) {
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
