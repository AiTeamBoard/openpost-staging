/**
 * How the browser gets into adminizer's assistant: `POST /api/assistant/session` swaps the web session for a one-hour
 * adminizer cookie that the browser sends only under `<routePrefix>/api/ai-assistant`; adminizer's chat module then
 * talks to its own routes there. Nothing here runs at render time, so the SSR pass never touches `window`.
 */

export class AssistantApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

export interface Session {
  /** `<routePrefix>/api/ai-assistant/agent/<model>`, path only. */
  base: string;
  /** Adminizer's panel prefix (`/admin` unless configured): where its chat module is served from. */
  routePrefix: string;
  /** The id of the registered assistant. */
  model: string;
  expiresAt: number;
}

/** Refresh this long before the hour ends, so a long chat never meets an expired cookie mid-run. */
const REFRESH_BEFORE_MS = 5 * 60_000;

let session: Session | null = null;
let opening: Promise<Session> | null = null;

async function readJson(response: Response): Promise<any> {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** `/admin/api/ai-assistant/agent/openpost-assistant` → `/admin`. */
export function routePrefixOfBase(base: string): string {
  return base.replace(/\/api\/ai-assistant\/agent\/[^/]+\/?$/, "");
}

/** Opens (or reuses) the assistant session. One request at a time, however many callers ask. */
export async function ensureSession(force = false): Promise<Session> {
  if (!force && session && Date.now() < session.expiresAt - REFRESH_BEFORE_MS) return session;
  opening ??= (async () => {
    // The interface is Russian; without `lang` the server would follow the browser's Accept-Language.
    const response = await fetch("/api/assistant/session?lang=ru", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: "{}",
    });
    const body = await readJson(response);
    if (!response.ok || !body?.result) {
      const error = body?.error;
      throw new AssistantApiError(String(error?.code ?? "unavailable"), String(error?.message ?? `HTTP ${response.status}`), response.status);
    }
    const base = String(body.result.base);
    session = {
      base,
      routePrefix: routePrefixOfBase(base),
      model: String(body.result.model),
      expiresAt: Date.parse(body.result.expiresAt) || Date.now() + 55 * 60_000,
    };
    return session;
  })().finally(() => {
    opening = null;
  });
  return opening;
}

/** Forget the session (the person signed out). */
export function dropSession(): void {
  session = null;
}
