import express, { type Request, type Response, type Router } from "express";

export const DEFAULT_IOS_APP_IDS = ["ZK66E83UL5.cx.m42.openpost"];
export const DEFAULT_ANDROID_PACKAGE = "app.openpost";

/**
 * Web-only and service paths excluded before allowed prefixes in Apple's AASA `components`.
 * Note: Apple evaluates components top-to-bottom and stops at the first match.
 */
const IOS_EXCLUDED_PATHS: Array<{ "/": string; exclude: true; comment: string }> = [
  { "/": "/project/*/notes*", exclude: true, comment: "Web-only notes" },
  { "/": "/project/*/consult*", exclude: true, comment: "Web-only ChatGPT conversations" },
  { "/": "/project/*/publication/new*", exclude: true, comment: "Web-only new publication" },
  { "/": "/profile/app*", exclude: true, comment: "Web-only QR pairing page" },
  { "/": "/login*", exclude: true, comment: "Web sign-in" },
  { "/": "/auth/*", exclude: true, comment: "Auth endpoints" },
  { "/": "/admin*", exclude: true, comment: "Adminizer panel" },
  { "/": "/api/*", exclude: true, comment: "API endpoints" },
  { "/": "/media/*", exclude: true, comment: "Media files" },
  { "/": "/mcp*", exclude: true, comment: "MCP endpoints" },
  { "/": "/chatgpt/*", exclude: true, comment: "ChatGPT OAuth/MCP" },
  { "/": "/agent/*", exclude: true, comment: "Agent assets" },
  { "/": "/graphql*", exclude: true, comment: "GraphQL endpoint" },
  { "/": "/oauth/*", exclude: true, comment: "OAuth endpoints" },
  { "/": "/.well-known/*", exclude: true, comment: "Verification files" },
  { "/": "/openpost-assets/*", exclude: true, comment: "Frontend assets" },
];

const IOS_ALLOWED_PATHS: Array<{ "/": string; comment: string }> = [
  { "/": "/project/*", comment: "Project screens and deep links" },
  { "/": "/agents", comment: "Agents directory" },
  { "/": "/profile", comment: "User profile" },
  { "/": "/assistant", comment: "AI assistant" },
  { "/": "/", comment: "Projects list" },
];

export interface WellKnownOptions {
  iosAppIds?: string;
  androidPackage?: string;
  androidSha256?: string;
}

/**
 * Normalizes a SHA-256 certificate fingerprint to `AA:BB:...` uppercase format (32 bytes).
 * Accepts colon-separated (`keytool` / `openssl`) or 64-char hex (`update.json` `"signer"`).
 * Returns null if invalid.
 */
export function normalizeSha256Fingerprint(raw: string): string | null {
  const cleaned = raw.trim().replace(/:/g, "").replace(/\s+/g, "");
  if (!/^[0-9a-fA-F]{64}$/.test(cleaned)) return null;
  const upper = cleaned.toUpperCase();
  const pairs: string[] = [];
  for (let i = 0; i < upper.length; i += 2) {
    pairs.push(upper.slice(i, i + 2));
  }
  return pairs.join(":");
}

/** Parse comma-separated iOS `<TeamID>.<BundleID>` list; `"off"` disables AASA. */
export function parseIosAppIds(raw: string | undefined): string[] {
  if (raw === undefined) return DEFAULT_IOS_APP_IDS;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_IOS_APP_IDS;
  if (trimmed.toLowerCase() === "off") return [];
  return [...new Set(trimmed.split(",").map((s) => s.trim()).filter(Boolean))];
}

/** Parse and normalize comma-separated Android SHA-256 certificate fingerprints. */
export function parseAndroidFingerprints(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const normalized = normalizeSha256Fingerprint(trimmed);
    if (!normalized) {
      console.warn(`[openpost/mobile-api] ignoring invalid APP_LINKS_ANDROID_SHA256 entry: ${trimmed}`);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export function buildAppleAppSiteAssociation(iosAppIds: string[]) {
  if (iosAppIds.length === 0) {
    return { applinks: { details: [] } };
  }
  return {
    applinks: {
      details: [
        {
          appIDs: iosAppIds,
          components: [...IOS_EXCLUDED_PATHS, ...IOS_ALLOWED_PATHS],
        },
      ],
    },
  };
}

export function buildAssetLinks(androidPackage: string, fingerprints: string[]) {
  if (!androidPackage || fingerprints.length === 0) return [];
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: androidPackage,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];
}

function sendJson(res: Response, body: unknown): void {
  res
    .status(200)
    .set("Cache-Control", "public, max-age=3600")
    .type("application/json; charset=utf-8")
    .send(JSON.stringify(body, null, 2));
}

/**
 * Public routes for iOS Universal Links and Android App Links verification.
 * Always mounted without auth or redirects.
 */
export function createWellKnownRouter(options?: WellKnownOptions): Router {
  const router = express.Router();

  const sendAasa = (_req: Request, res: Response) => {
    const appIds = parseIosAppIds(options?.iosAppIds ?? process.env.APP_LINKS_IOS_APP_IDS);
    sendJson(res, buildAppleAppSiteAssociation(appIds));
  };

  router.get("/.well-known/apple-app-site-association", sendAasa);
  router.get("/apple-app-site-association", sendAasa);

  router.get("/.well-known/assetlinks.json", (_req: Request, res: Response) => {
    const pkg = (options?.androidPackage ?? process.env.APP_LINKS_ANDROID_PACKAGE)?.trim() || DEFAULT_ANDROID_PACKAGE;
    const fingerprints = parseAndroidFingerprints(options?.androidSha256 ?? process.env.APP_LINKS_ANDROID_SHA256);
    sendJson(res, buildAssetLinks(pkg, fingerprints));
  });

  return router;
}
