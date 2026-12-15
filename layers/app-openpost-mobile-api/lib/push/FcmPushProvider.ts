import { createSign } from "node:crypto";
import { classifyHttpFailure, credentialSource, PUSH_HTTP_TIMEOUT_MS, pushFailure, type PushMessage, type PushProvider, type PushResult } from "./types.js";

/**
 * FCM HTTP v1, spoken directly with the project's own service account (`FCM_SERVICE_ACCOUNT`: the JSON
 * inline, or a path to it).
 *
 * The v1 API wants an OAuth2 access token, not the old server key: a service-account JWT (RS256, signed with
 * `node:crypto` — a JWT is a header, a payload and a signature, not worth a dependency) is exchanged for a
 * bearer token and cached until shortly before it expires. State is per instance so a test builds its own.
 */

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

export interface FcmDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

const b64url = (input: string | Buffer) => Buffer.from(input).toString("base64url");

export function signJwt(payload: Record<string, unknown>, privateKey: string): string {
  const signingInput = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(payload))}`;
  return `${signingInput}.${b64url(createSign("RSA-SHA256").update(signingInput).end().sign(privateKey))}`;
}

/** Our message *is* an FCM v1 message; this only drops keys that were never set (FCM rejects an explicit null). */
export function toFcmMessage(message: PushMessage): Record<string, unknown> {
  return {
    token: message.token,
    ...(message.notification ? { notification: message.notification } : {}),
    ...(message.data ? { data: message.data } : {}),
    ...(message.android ? { android: message.android } : {}),
    ...(message.apns ? { apns: message.apns } : {}),
  };
}

export class FcmPushProvider implements PushProvider {
  readonly name = "fcm";
  private account: ServiceAccount | null | undefined;
  private cachedToken: { value: string; expiresAt: number } | null = null;
  private readonly http: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly rawCredential: string | undefined = process.env.FCM_SERVICE_ACCOUNT,
    deps: FcmDeps = {},
  ) {
    this.http = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
  }

  configured(): boolean {
    return this.serviceAccount() !== null;
  }

  async send(message: PushMessage): Promise<PushResult> {
    const sa = this.serviceAccount();
    if (!sa) return pushFailure("unknown", "FCM is not configured");

    let bearer: string;
    try {
      bearer = await this.accessToken(sa);
    } catch (error) {
      // A call to Google: a failure here is usually theirs (or the network), not our credentials.
      return pushFailure("temporary-error", (error as Error).message);
    }

    let response: Response;
    try {
      response = await this.http(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: toFcmMessage(message) }),
        signal: AbortSignal.timeout(PUSH_HTTP_TIMEOUT_MS),
      });
    } catch (error) {
      return pushFailure("temporary-error", (error as Error).message);
    }

    if (response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { name?: string };
      return { success: true, messageId: payload.name ?? "" };
    }
    const body = await response.text().catch(() => "");
    // Rejected credentials: forget the cached bearer so a rotated key is picked up without a restart.
    if (response.status === 401 || response.status === 403) this.cachedToken = null;
    return pushFailure(classifyHttpFailure(response.status, body), `FCM ${response.status}: ${body.slice(0, 300)}`);
  }

  private serviceAccount(): ServiceAccount | null {
    if (this.account !== undefined) return this.account;
    const raw = credentialSource(this.rawCredential);
    if (!raw) return (this.account = null);
    try {
      const parsed = JSON.parse(raw) as ServiceAccount;
      if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
        throw new Error("service account is missing project_id, client_email or private_key");
      }
      // Escaped newlines survive an env var; the PEM parser needs real ones.
      parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
      this.account = parsed;
    } catch (error) {
      console.error("[openpost/push] FCM_SERVICE_ACCOUNT is not usable:", (error as Error).message);
      this.account = null;
    }
    return this.account;
  }

  private async accessToken(sa: ServiceAccount): Promise<string> {
    // A minute of slack: a token that expires in transit is indistinguishable from a bad one.
    if (this.cachedToken && this.cachedToken.expiresAt > this.now() + 60_000) return this.cachedToken.value;
    const iat = Math.floor(this.now() / 1000);
    const assertion = signJwt({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }, sa.private_key);
    const response = await this.http(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(PUSH_HTTP_TIMEOUT_MS),
    });
    const payload = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!response.ok || !payload.access_token) {
      throw new Error(`FCM token exchange failed (${response.status}): ${payload.error_description ?? "no access_token"}`);
    }
    this.cachedToken = { value: payload.access_token, expiresAt: this.now() + (payload.expires_in ?? 3600) * 1000 };
    return this.cachedToken.value;
  }
}
