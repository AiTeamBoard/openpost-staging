import { readFileSync } from "node:fs";

/**
 * Push for the OpenPost app: one message model, one result model, one transport (FCM HTTP v1).
 *
 * The message is deliberately shaped like an FCM v1 `message` — `token`, `notification`, `data`, `android`,
 * `apns` — rather than a friendlier invention of ours: FCM is the only road (Android and iOS both register
 * an FCM token; Google talks to Apple), so any shape of our own would only be translated back. Same shape
 * as Agentiz's `lib/push`, so a push gateway can be put in front of it later without touching the sender.
 */

export interface PushMessage {
  token: string;
  notification?: { title?: string; body?: string };
  /** String-valued: all FCM and APNs carry. The app routes on this half. */
  data?: Record<string, string>;
  android?: { priority?: "HIGH" | "NORMAL"; collapseKey?: string; ttl?: string; notification?: { channelId?: string; [k: string]: unknown }; [k: string]: unknown };
  apns?: { headers?: Record<string, string>; payload?: { aps?: Record<string, unknown>; [k: string]: unknown } };
}

/**
 * Why a send failed, in the only four categories the caller acts on:
 * `invalid-token` — the install is gone, forget the token, never retry; `rate-limited` / `temporary-error` —
 * retryable (we do not retry: a missed push is still in the app's list); `unknown` — bad credentials or a
 * malformed message, which a retry would only repeat.
 */
export type PushFailureReason = "invalid-token" | "rate-limited" | "temporary-error" | "unknown";

export type PushResult = { success: true; messageId: string } | { success: false; reason: PushFailureReason; error?: string };

export interface PushProvider {
  readonly name: string;
  /** False without credentials: the caller then sends nothing at all — a server without push is a supported server. */
  configured(): boolean;
  send(message: PushMessage): Promise<PushResult>;
}

export const PUSH_HTTP_TIMEOUT_MS = 10_000;

export function pushFailure(reason: PushFailureReason, error?: string): PushResult {
  return { success: false, reason, ...(error ? { error } : {}) };
}

/** A credential given inline (JSON / PEM) or as a path to a file. */
export function credentialSource(value: string | undefined | null): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith("{") || raw.includes("-----BEGIN")) return raw;
  try {
    return readFileSync(raw, "utf8");
  } catch (error) {
    console.warn(`[openpost/push] credential at ${raw} could not be read:`, (error as Error).message);
    return null;
  }
}

/** FCM's answers → the four reasons. `UNREGISTERED` / 404 is a dead token; 429 and 5xx are worth another try later. */
export function classifyHttpFailure(status: number, body: string): PushFailureReason {
  if (status === 404) return "invalid-token";
  if (/UNREGISTERED|registration-token-not-registered/i.test(body)) return "invalid-token";
  // INVALID_ARGUMENT naming the token is a malformed token; naming anything else is our message.
  if (status === 400 && /INVALID_ARGUMENT/i.test(body) && /registration token|"token"|token is not a valid/i.test(body)) return "invalid-token";
  if (status === 429 || /QUOTA_EXCEEDED|RESOURCE_EXHAUSTED/i.test(body)) return "rate-limited";
  if (status >= 500) return "temporary-error";
  // 401/403 (credentials, or SENDER_ID_MISMATCH: a token of another Firebase project) and the rest.
  return "unknown";
}
