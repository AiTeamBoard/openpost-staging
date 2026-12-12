import type { Request, Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ADMINIZER_COOKIE, type OpenedSession } from "../../app-openpost/assistant/session.js";
import { MobileError } from "../lib/errors.js";

/**
 * The app's way to adminizer's agent routes: `/api/mobile/assistant/agent/<route>`, authorised by the device
 * token like the rest of the mobile API. The server, not the app, holds adminizer's credential: it opens the
 * session for the person (the same check as the web door) and calls the agent's own route on this process with
 * adminizer's cookie. So the app needs no cookie — a browser build could not send one — and the one credential
 * a device holds is the device token, revocable on its own.
 *
 * Only the routes the chat uses are open; everything else of adminizer (changing the model, the admin pages)
 * is not reachable this way. The answers are the agent's own, byte for byte, except one thing: the address of a
 * run's stream in the answer to `POST runs` names this proxy, not adminizer's route.
 */
export const AGENT_PROXY_BASE = "/api/mobile/assistant/agent";

const SEGMENT = "[A-Za-z0-9._~-]{1,128}";
const ROUTES: Array<{ method: string; path: RegExp }> = [
  { method: "GET", path: /^status$/ },
  { method: "GET", path: /^meta$/ },
  { method: "GET", path: /^history$/ },
  { method: "GET", path: /^conversations$/ },
  { method: "POST", path: /^conversations$/ },
  { method: "POST", path: new RegExp(`^conversations/${SEGMENT}/select$`) },
  { method: "DELETE", path: new RegExp(`^conversations/${SEGMENT}$`) },
  { method: "POST", path: /^runs$/ },
  { method: "GET", path: new RegExp(`^runs/${SEGMENT}/stream$`) },
];

/** Whether [method] [rest] (the path after the proxy's base, no leading slash) is a route of the chat. */
export function isAgentRoute(method: string, rest: string): boolean {
  return ROUTES.some((r) => r.method === method && r.path.test(rest));
}

/** Headers of the agent's answer that mean something to the app; the rest (cookies, hop-by-hop) stays behind. */
const PASSED = ["content-type", "cache-control", "x-accel-buffering", "retry-after"];

export async function proxyAgent(req: Request, res: Response, opened: OpenedSession, rest: string, lang: "ru" | "en"): Promise<void> {
  const method = req.method.toUpperCase();
  if (!isAgentRoute(method, rest)) {
    throw new MobileError("not_found", lang === "en" ? "No such method" : "Нет такого метода");
  }
  const port = req.socket.localPort;
  const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  const target = `http://127.0.0.1:${port}${opened.base}/${rest}${query}`;

  const headers: Record<string, string> = {
    cookie: `${ADMINIZER_COOKIE}=${opened.token}`,
    accept: req.get("accept") ?? "*/*",
  };
  const acceptLanguage = req.get("accept-language");
  if (acceptLanguage) headers["accept-language"] = acceptLanguage;
  const lastEventId = req.get("last-event-id");
  if (lastEventId) headers["last-event-id"] = lastEventId;

  let body: string | ReadableStream | undefined;
  if (method === "POST") {
    if (req.is("application/json")) {
      // The router's JSON parser has read the stream: send what it made of it.
      headers["content-type"] = "application/json";
      body = JSON.stringify(req.body ?? {});
    } else if (req.headers["content-type"]) {
      headers["content-type"] = String(req.headers["content-type"]);
      body = Readable.toWeb(req) as unknown as ReadableStream;
    }
  }

  // The person leaves (or the app drops the connection): stop reading. The run itself goes on in the agent.
  const gone = new AbortController();
  res.on("close", () => gone.abort());

  let upstream: globalThis.Response;
  try {
    const init: RequestInit & { duplex?: "half" } = { method, headers, body: body as never, redirect: "manual", signal: gone.signal };
    // Node's fetch wants `duplex` for a streamed body.
    if (body && typeof body !== "string") init.duplex = "half";
    upstream = await fetch(target, init);
  } catch (error) {
    if (gone.signal.aborted) return;
    throw new MobileError("unavailable", lang === "en" ? "The assistant did not answer" : "Ассистент не ответил", { retryable: true });
  }

  // The session was opened a moment ago: adminizer refusing it is not the person's sign-out. 401 would make the app
  // drop the connection, so the app is told the assistant is unavailable instead.
  if (upstream.status === 401 || upstream.status === 403) {
    await upstream.body?.cancel().catch(() => undefined);
    throw new MobileError("unavailable", lang === "en" ? "The assistant refused the session" : "Ассистент не принял сессию", { retryable: true });
  }

  if (method === "POST" && rest === "runs" && upstream.ok) {
    const text = await upstream.text();
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed.runId === "string") parsed.stream = `${AGENT_PROXY_BASE}/runs/${encodeURIComponent(parsed.runId)}/stream`;
    res.status(upstream.status).setHeader("Cache-Control", "no-store");
    res.type("application/json").send(parsed ? JSON.stringify(parsed) : text);
    return;
  }

  res.status(upstream.status);
  for (const name of PASSED) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  if (!res.getHeader("cache-control")) res.setHeader("Cache-Control", "no-store");
  if (!upstream.body) {
    res.end();
    return;
  }
  // `flushHeaders` first: an event stream with no event yet must still reach the app as a stream.
  res.flushHeaders?.();
  await pipeline(Readable.fromWeb(upstream.body as never), res).catch(() => undefined);
}
