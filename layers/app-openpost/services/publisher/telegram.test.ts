import { describe, expect, it } from "vitest";
import { chatRights, createTelegramSender, splitText, telegramMessageUrl, TELEGRAM_CAPTION_LIMIT, type PreparedFile } from "./telegram.js";

type Call = { method: string; json?: any; form?: FormData };

/** A fake Bot API: answers per method; records calls. */
function fakeApi(opts: {
  chat?: Record<string, unknown>;
  member?: Record<string, unknown>;
  getMe?: { ok: boolean; error_code?: number; description?: string };
  getChatError?: { error_code: number; description: string };
  rateLimitOnce?: string;
  business?: Record<string, unknown> | null;
  updates?: unknown[] | { error_code: number; description: string };
} = {}) {
  const calls: Call[] = [];
  let nextId = 100;
  let limited = false;
  const chat = opts.chat ?? { id: -1001234567890, type: "channel", title: "Кофейня", username: "coffee" };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const method = String(url).split("/").pop()!;
    const call: Call = { method };
    if (init.body instanceof FormData) call.form = init.body;
    else if (typeof init.body === "string") call.json = JSON.parse(init.body);
    calls.push(call);
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (opts.rateLimitOnce === method && !limited) {
      limited = true;
      return reply({ ok: false, error_code: 429, description: "Too Many Requests: retry after 1", parameters: { retry_after: 1 } }, 429);
    }
    const message = () => ({ message_id: nextId++, date: 1764583200, chat });
    switch (method) {
      case "getMe":
        if (opts.getMe && !opts.getMe.ok) return reply({ ok: false, error_code: opts.getMe.error_code, description: opts.getMe.description }, opts.getMe.error_code);
        return reply({ ok: true, result: { id: 42, is_bot: true, username: "coffee_bot" } });
      case "getChat":
        if (opts.getChatError) return reply({ ok: false, ...opts.getChatError }, opts.getChatError.error_code);
        return reply({ ok: true, result: chat });
      case "getChatMember":
        return reply({ ok: true, result: opts.member ?? { status: "administrator", can_post_messages: true } });
      case "getBusinessConnection":
        if (!opts.business) return reply({ ok: false, error_code: 400, description: "Bad Request: business connection not found" }, 400);
        return reply({ ok: true, result: opts.business });
      case "getUpdates":
        if (opts.updates && !Array.isArray(opts.updates)) return reply({ ok: false, ...opts.updates }, opts.updates.error_code);
        return reply({ ok: true, result: opts.updates ?? [] });
      case "postStory":
        return reply({ ok: true, result: { id: 7, chat: { id: 555, type: "private", username: "coffee_owner" } } });
      case "sendVideoNote":
      case "sendMessage":
      case "sendPhoto":
      case "sendVideo":
      case "sendDocument":
        return reply({ ok: true, result: message() });
      case "sendMediaGroup": {
        const media = JSON.parse(String(call.form!.get("media")));
        return reply({ ok: true, result: media.map(() => message()) });
      }
      default:
        return reply({ ok: false, error_code: 404, description: "Not Found" }, 404);
    }
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const CREDS = { botToken: "123:abc", chatId: "@coffee" };
const file = (name: string, mimeType = "image/png", kind = "image") => ({ path: `/media/${name}`, mimeType, kind, name });
const readFile = async () => new Uint8Array([1, 2, 3]);
const noSleep = async () => undefined;

describe("TelegramSender.check", () => {
  it("ok: @bot → channel title", async () => {
    const api = fakeApi();
    const sender = createTelegramSender({ fetch: api.fetchImpl, apiBase: "http://tg" });
    expect(await sender.check(CREDS)).toEqual({ ok: true, label: "@coffee_bot → Кофейня" });
    expect(api.calls.map((c) => c.method)).toEqual(["getMe", "getChat", "getChatMember"]);
    expect(api.calls[2].json).toEqual({ chat_id: "@coffee", user_id: 42 });
  });

  it("explains errors in Russian", async () => {
    const bad = createTelegramSender({ fetch: fakeApi({ getMe: { ok: false, error_code: 401, description: "Unauthorized" } }).fetchImpl });
    expect(await bad.check(CREDS)).toMatchObject({ ok: false, error: expect.stringContaining("Неверный токен") });

    const noChat = createTelegramSender({ fetch: fakeApi({ getChatError: { error_code: 400, description: "Bad Request: chat not found" } }).fetchImpl });
    expect(await noChat.check(CREDS)).toMatchObject({ ok: false, error: expect.stringContaining("администратором") });

    const notAdmin = createTelegramSender({ fetch: fakeApi({ member: { status: "member" } }).fetchImpl });
    const r = await notAdmin.check(CREDS);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.error).toContain("бот не добавлен в канал администратором".replace(/^б/, "Б"));

    expect(await createTelegramSender({ fetch: fakeApi().fetchImpl }).check({ botToken: "", chatId: "" })).toMatchObject({ ok: false });
  });
});

describe("TelegramSender.send", () => {
  it("text only → sendMessage, plain text (no parse_mode), split at 4096", async () => {
    const api = fakeApi();
    const sender = createTelegramSender({ fetch: api.fetchImpl, readFile });
    const long = `${"а".repeat(3000)}\n\n${"б".repeat(3000)}`;
    const res = await sender.send(CREDS, { text: long, title: null, media: [] });
    const sends = api.calls.filter((c) => c.method === "sendMessage");
    expect(sends).toHaveLength(2);
    expect(sends.every((c) => c.json.parse_mode === undefined && c.json.text.length <= 4096)).toBe(true);
    expect(sends[0].json.text).toBe("а".repeat(3000));
    expect(res.externalUrl).toBe("https://t.me/coffee/100");
    expect(res.platformIds).toEqual(["100", "101"]);
  });

  it("one photo with a long text: photo without caption, then the text as a reply", async () => {
    const api = fakeApi();
    const sender = createTelegramSender({ fetch: api.fetchImpl, readFile });
    const text = "x".repeat(TELEGRAM_CAPTION_LIMIT + 1);
    const res = await sender.send(CREDS, { text, title: null, media: [file("a.png")] });
    const methods = api.calls.map((c) => c.method);
    expect(methods).toEqual(["getChat", "sendPhoto", "sendMessage"]);
    const photo = api.calls[1].form!;
    expect(photo.get("caption")).toBeNull();
    expect(photo.get("chat_id")).toBe("@coffee");
    expect(photo.get("photo")).toBeInstanceOf(Blob);
    expect(api.calls[2].json.reply_parameters).toMatchObject({ message_id: 100 });
    expect(res.externalUrl).toBe("https://t.me/coffee/100");
  });

  it("one video with a short caption; title goes first", async () => {
    const api = fakeApi();
    await createTelegramSender({ fetch: api.fetchImpl, readFile }).send(CREDS, {
      text: "Текст",
      title: "Заголовок",
      media: [file("v.mp4", "video/mp4", "video")],
    });
    const video = api.calls.find((c) => c.method === "sendVideo")!;
    expect(video.form!.get("caption")).toBe("Заголовок\n\nТекст");
  });

  it("2–10 media → sendMediaGroup with the caption on the first item; private chat link", async () => {
    const api = fakeApi({ chat: { id: -1009876543210, type: "channel", title: "Закрытый" } });
    const res = await createTelegramSender({ fetch: api.fetchImpl, readFile }).send(
      { botToken: "1:x", chatId: "-1009876543210" },
      { text: "Подпись", title: null, media: [file("a.png"), file("b.png"), file("c.mp4", "video/mp4", "video")] },
    );
    const group = api.calls.find((c) => c.method === "sendMediaGroup")!;
    const media = JSON.parse(String(group.form!.get("media")));
    expect(media).toEqual([
      { type: "photo", media: "attach://file0", caption: "Подпись" },
      { type: "photo", media: "attach://file1" },
      { type: "video", media: "attach://file2" },
    ]);
    expect(group.form!.get("file2")).toBeInstanceOf(Blob);
    expect(res.externalUrl).toBe("https://t.me/c/9876543210/100");
    expect(res.platformIds).toEqual(["100", "101", "102"]);
  });

  it("retries a 429 once after retry_after", async () => {
    const api = fakeApi({ rateLimitOnce: "sendMessage" });
    const slept: number[] = [];
    const res = await createTelegramSender({ fetch: api.fetchImpl, readFile, sleep: async (ms) => void slept.push(ms) }).send(CREDS, {
      text: "hi",
      title: null,
      media: [],
    });
    expect(slept).toEqual([1000]);
    expect(api.calls.filter((c) => c.method === "sendMessage")).toHaveLength(2);
    expect(res.externalUrl).toBe("https://t.me/coffee/100");
  });

  it("a second 429 is an error", async () => {
    const calls: string[] = [];
    const always429 = (async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 2 } }), { status: 429 });
    }) as unknown as typeof fetch;
    await expect(createTelegramSender({ fetch: always429, sleep: noSleep }).send(CREDS, { text: "hi", title: null, media: [] })).rejects.toThrow(/429/);
    expect(calls).toHaveLength(2);
  });
});

describe("helpers", () => {
  it("telegramMessageUrl", () => {
    expect(telegramMessageUrl({ id: -100555, username: "pub" }, 7)).toBe("https://t.me/pub/7");
    expect(telegramMessageUrl({ id: -100555 }, 7)).toBe("https://t.me/c/555/7");
    expect(telegramMessageUrl({ id: 12345 }, 7)).toBeNull();
  });

  it("splitText keeps chunks under the limit", () => {
    const parts = splitText("слово ".repeat(2000), 4096);
    expect(parts.length).toBe(3);
    expect(parts.every((p) => p.length <= 4096)).toBe(true);
    expect(splitText("коротко")).toEqual(["коротко"]);
  });
});

const prepared: string[] = [];
const fakePrepare = async (kind: string, path: string): Promise<PreparedFile> => {
  prepared.push(`${kind}:${path}`);
  const video = kind !== "story_photo";
  return {
    path: `/tmp/${kind}`,
    mimeType: video ? "video/mp4" : "image/jpeg",
    name: video ? "x.mp4" : "x.jpg",
    width: kind === "video_note" ? 480 : undefined,
    height: kind === "video_note" ? 480 : undefined,
    durationSec: video ? 12.5 : undefined,
    cleanup: async () => undefined,
  };
};

describe("TelegramSender formats", () => {
  const BIZ = { ...CREDS, businessConnectionId: "bc1" };

  it("short: exactly one video via sendVideo, streaming, caption", async () => {
    const api = fakeApi();
    const sender = createTelegramSender({ fetch: api.fetchImpl, readFile, sleep: noSleep });
    const r = await sender.send(CREDS, { format: "short", text: "Смотрите", title: null, media: [file("a.mp4", "video/mp4", "video")] });
    expect(api.calls.map((c) => c.method)).toEqual(["getChat", "sendVideo"]);
    expect(api.calls[1].form!.get("caption")).toBe("Смотрите");
    expect(api.calls[1].form!.get("supports_streaming")).toBe("true");
    expect(r.externalUrl).toBe("https://t.me/coffee/100");
    await expect(
      sender.send(CREDS, { format: "short", text: "", title: null, media: [file("a.png"), file("b.mp4", "video/mp4", "video")] }),
    ).rejects.toThrow(/ровно одно видео/);
  });

  it("video_note: square copy via sendVideoNote, the text as a reply", async () => {
    const api = fakeApi();
    prepared.length = 0;
    const sender = createTelegramSender({ fetch: api.fetchImpl, readFile, sleep: noSleep, prepare: fakePrepare });
    await sender.send(CREDS, { format: "video_note", text: "Подпись", title: null, media: [file("a.mp4", "video/mp4", "video")] });
    expect(prepared).toEqual(["video_note:/media/a.mp4"]);
    expect(api.calls.map((c) => c.method)).toEqual(["getChat", "sendVideoNote", "sendMessage"]);
    expect(api.calls[1].form!.get("length")).toBe("480");
    expect(api.calls[1].form!.get("caption")).toBeNull();
    expect(api.calls[2].json.reply_parameters.message_id).toBe(100);
  });

  it("story: postStory from the business account, 24 h, story link", async () => {
    const api = fakeApi();
    prepared.length = 0;
    const sender = createTelegramSender({ fetch: api.fetchImpl, readFile, sleep: noSleep, prepare: fakePrepare });
    const r = await sender.send(BIZ, { format: "story", text: "Акция", title: null, media: [file("a.mp4", "video/mp4", "video")] });
    expect(prepared).toEqual(["story_video:/media/a.mp4"]);
    expect(api.calls.map((c) => c.method)).toEqual(["postStory"]);
    const form = api.calls[0].form!;
    expect(form.get("business_connection_id")).toBe("bc1");
    expect(form.get("active_period")).toBe("86400");
    expect(JSON.parse(String(form.get("content")))).toEqual({ type: "video", video: "attach://story", duration: 12.5 });
    expect(r.externalUrl).toBe("https://t.me/coffee_owner/s/7");
    await expect(sender.send(CREDS, { format: "story", text: "", title: null, media: [file("a.png")] })).rejects.toThrow(/бизнес/);
  });

  it("readiness: story needs a business connection with can_manage_stories", async () => {
    const none = createTelegramSender({ fetch: fakeApi().fetchImpl });
    expect((await none.readiness!(CREDS, "story")).ok).toBe(false);
    const noRight = createTelegramSender({ fetch: fakeApi({ business: { id: "bc1", is_enabled: true, rights: {} } }).fetchImpl });
    const r1 = await noRight.readiness!(BIZ, "story");
    expect(r1.ok).toBe(false);
    expect(r1.checks[0].text).toContain("историями");
    const good = createTelegramSender({
      fetch: fakeApi({ business: { id: "bc1", is_enabled: true, user: { first_name: "Анна" }, rights: { can_manage_stories: true } } }).fetchImpl,
    });
    expect(await good.readiness!(BIZ, "story")).toMatchObject({ ok: true, label: "Сторис от имени Анна" });
  });

  it("findBusinessConnection: the latest enabled one from getUpdates; webhook → manual", async () => {
    const tg = createTelegramSender({
      fetch: fakeApi({
        updates: [
          { update_id: 1, business_connection: { id: "old", is_enabled: true, user: { first_name: "A" } } },
          { update_id: 2, business_connection: { id: "new", is_enabled: true, user: { first_name: "B" } } },
          { update_id: 3, business_connection: { id: "off", is_enabled: false } },
        ],
      }).fetchImpl,
    });
    expect(await tg.findBusinessConnection("t")).toEqual({ ok: true, id: "new", label: "B" });
    const hook = createTelegramSender({ fetch: fakeApi({ updates: { error_code: 409, description: "Conflict: webhook is active" } }).fetchImpl });
    expect(await hook.findBusinessConnection("t")).toMatchObject({ ok: false, error: expect.stringContaining("webhook") });
  });

  it("chatRights: channel admin; group member by the group's permissions", () => {
    expect(chatRights({ type: "channel" }, { status: "administrator", can_post_messages: true }, "short")[0].ok).toBe(true);
    expect(chatRights({ type: "channel" }, { status: "member" }, "post")[0].ok).toBe(false);
    const group = { type: "supergroup", permissions: { can_send_messages: true, can_send_videos: false, can_send_video_notes: true } };
    expect(chatRights(group, { status: "member" }, "video_note").every((x) => x.ok)).toBe(true);
    expect(chatRights(group, { status: "member" }, "short").some((x) => !x.ok)).toBe(true);
    expect(chatRights(group, { status: "restricted", can_send_messages: false }, "post")[0].ok).toBe(false);
    expect(chatRights(group, { status: "left" }, "post")[0].ok).toBe(false);
  });
});
