import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTelegramSender } from "./telegram.js";

/** A fake Bot API and an HTTP CONNECT proxy in front of it (like a corporate HTTP proxy). */
let api: Server;
let proxy: Server;
const seen: string[] = [];
const tunnels: string[] = [];

beforeAll(async () => {
  api = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const method = String(req.url).split("/").pop()!;
      seen.push(`${method} ${String(req.headers["content-type"]).split(";")[0]} ${body.includes("photo") ? "has-photo" : ""}`.trim());
      const chat = { id: -1001, type: "channel", title: "Кофейня", username: "coffee" };
      const result =
        method === "getMe" ? { id: 42, username: "coffee_bot" } : method === "getChat" ? chat : method === "getChatMember" ? { status: "administrator" } : { message_id: 7, date: 1, chat };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, result }));
    });
  });
  proxy = createServer();
  proxy.on("connect", (req, socket, head) => {
    tunnels.push(String(req.url));
    const [host, port] = String(req.url).split(":");
    const upstream = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
});

afterAll(() => {
  api.close();
  proxy.close();
});

describe("TelegramSender through TELEGRAM_PROXY", () => {
  it("check (JSON) and a photo upload (multipart) go through the CONNECT proxy", async () => {
    const apiPort = (api.address() as AddressInfo).port;
    const sender = createTelegramSender({
      apiBase: `http://127.0.0.1:${apiPort}`,
      proxy: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      readFile: async () => new Uint8Array([1, 2, 3]),
    });
    expect(await sender.check({ botToken: "1:a", chatId: "@coffee" })).toEqual({ ok: true, label: "@coffee_bot → Кофейня" });
    const r = await sender.send(
      { botToken: "1:a", chatId: "@coffee" },
      { text: "Привет", title: null, media: [{ path: "/x.png", mimeType: "image/png", kind: "image", name: "x.png" }] },
    );
    expect(r.externalUrl).toBe("https://t.me/coffee/7");
    expect(tunnels.length).toBeGreaterThan(0);
    expect(tunnels.every((t) => t === `127.0.0.1:${apiPort}`)).toBe(true);
    expect(seen).toEqual([
      "getMe application/json",
      "getChat application/json",
      "getChatMember application/json",
      "getChat application/json",
      "sendPhoto multipart/form-data has-photo",
    ]);
  });
});
