import { describe, expect, it } from "vitest";
import { createTelegramSender, splitText, telegramMessageUrl, TELEGRAM_CAPTION_LIMIT } from "./telegram.js";

type Call = { method: string; json?: any; form?: FormData };

/** A fake Bot API: answers per method; records calls. */
function fakeApi(opts: {
  chat?: Record<string, unknown>;
  member?: Record<string, unknown>;
  getMe?: { ok: boolean; error_code?: number; description?: string };
  getChatError?: { error_code: number; description: string };
  rateLimitOnce?: string;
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
