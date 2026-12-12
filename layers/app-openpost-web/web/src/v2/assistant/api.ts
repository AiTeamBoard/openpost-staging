import type { AgentEvent } from "./protocol";

/**
 * The browser's side of the assistant: a short adminizer session from `POST /api/assistant/session`, then adminizer's
 * own agent routes (`<prefix>/api/ai-assistant/agent/openpost-assistant/…`). Nothing here runs at render time — only
 * from effects and handlers — so the SSR pass never touches `window`.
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

export interface AssistantSchema {
  title?: string;
  welcomeHint?: string;
  composerPlaceholder?: string;
  suggestions?: string[];
  connectionScreens?: Record<string, { title?: string; description?: string } | undefined>;
}

export interface AssistantStatus {
  state: "ready" | "registering" | "waiting_retry" | "setup_required" | "error" | string;
  lastError?: string | null;
  locale?: string;
  schema?: AssistantSchema;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

interface Session {
  base: string;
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
    session = { base: String(body.result.base), expiresAt: Date.parse(body.result.expiresAt) || Date.now() + 55 * 60_000 };
    return session;
  })().finally(() => {
    opening = null;
  });
  return opening;
}

/** Forget the session (the person signed out, or the chat is left). */
export function dropSession(): void {
  session = null;
}

/**
 * A request to the agent routes. An answer that is not JSON, or 401/403, usually means the one-hour cookie ran out
 * (adminizer answers a missing cookie with its login page): the session is renewed and the call repeated once.
 */
async function agent<T>(path: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const current = await ensureSession(attempt > 0);
    const response = await fetch(`${current.base}${path}`, {
      ...init,
      credentials: "same-origin",
      headers: { accept: "application/json", ...(init.headers as Record<string, string> | undefined) },
    });
    const body = await readJson(response);
    const stale = response.status === 401 || response.status === 403 || (response.ok && body === null);
    if (stale && attempt === 0) {
      dropSession();
      continue;
    }
    if (!response.ok || body === null) {
      throw new AssistantApiError(
        response.status === 503 ? "unavailable" : response.status === 403 ? "forbidden" : "error",
        String(body?.error ?? `HTTP ${response.status}`),
        response.status,
      );
    }
    return body as T;
  }
}

export const getStatus = () => agent<AssistantStatus>("/status");
export const getHistory = () => agent<{ messages: unknown[] }>("/history");
export const listConversations = () => agent<{ activeId: string; conversations: ConversationSummary[] }>("/conversations");
export const createConversation = () =>
  agent<{ conversation: ConversationSummary }>("/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
export const selectConversation = (id: string) =>
  agent<{ conversation: ConversationSummary }>(`/conversations/${encodeURIComponent(id)}/select`, { method: "POST" });

/** Starts a turn; the answer arrives on the stream. */
export async function startRun(message: string): Promise<{ runId: string; stream: string }> {
  const form = new FormData();
  form.append("message", message);
  return agent("/runs", { method: "POST", body: form });
}

/**
 * Follows one run to its end. EventSource reconnects by itself and the server resumes from Last-Event-ID, so no
 * event repeats. Resolves on `done`/`error`, when the browser gives up, or on abort; `onEvent` sees every event.
 */
export function followRun(stream: string, onEvent: (event: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const source = new EventSource(stream, { withCredentials: true });
    const finish = () => {
      signal?.removeEventListener("abort", finish);
      source.close();
      resolve();
    };
    source.addEventListener("agent", (message) => {
      let event: AgentEvent;
      try {
        event = JSON.parse((message as MessageEvent).data);
      } catch {
        return;
      }
      onEvent(event);
      if (event.type === "done" || event.type === "error") finish();
    });
    // CLOSED: the browser will not retry (e.g. the run is gone); CONNECTING is a transparent retry.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) {
        onEvent({ type: "error", error: "Connection lost" });
        finish();
      }
    };
    if (signal?.aborted) finish();
    else signal?.addEventListener("abort", finish);
  });
}
