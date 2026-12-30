import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
import {
  buildAppleAppSiteAssociation,
  buildAssetLinks,
  createWellKnownRouter,
  DEFAULT_ANDROID_PACKAGE,
  DEFAULT_IOS_APP_IDS,
  normalizeSha256Fingerprint,
  parseAndroidFingerprints,
  parseIosAppIds,
} from "../layers/app-openpost-mobile-api/http/wellKnown.js";
import { REVIEW_PATH } from "../layers/app-openpost/services/notify/TelegramNotifier.js";
import { isProtectedPath } from "../layers/app-openpost-web/protectedPaths.js";
import { publicationShareUrl, videoReviewShareUrl } from "../layers/app-openpost-web/web/src/v2/share.js";

const servers: Array<ReturnType<express.Express["listen"]>> = [];

async function startRouter(options?: Parameters<typeof createWellKnownRouter>[0]) {
  const app = express();
  app.use(createWellKnownRouter(options));
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

describe("Universal Links / App Links well-known endpoints", () => {
  it("are not blocked by authGuard protectedPaths", () => {
    expect(isProtectedPath("/.well-known/apple-app-site-association")).toBe(false);
    expect(isProtectedPath("/apple-app-site-association")).toBe(false);
    expect(isProtectedPath("/.well-known/assetlinks.json")).toBe(false);
  });

  it("serves AASA at both well-known and root alias with excludes before allowed paths", async () => {
    const base = await startRouter({ iosAppIds: "ZK66E83UL5.cx.m42.openpost,TEAM2.cx.m42.staging" });
    for (const path of ["/.well-known/apple-app-site-association", "/apple-app-site-association"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
      const body = (await res.json()) as {
        applinks: { details: Array<{ appIDs: string[]; components: Array<{ "/": string; exclude?: boolean }> }> };
      };
      expect(body.applinks.details).toHaveLength(1);
      const detail = body.applinks.details[0]!;
      expect(detail.appIDs).toEqual(["ZK66E83UL5.cx.m42.openpost", "TEAM2.cx.m42.staging"]);

      const firstAllowedIdx = detail.components.findIndex((c) => !c.exclude);
      const lastExcludeIdx = detail.components.findLastIndex((c) => c.exclude === true);
      expect(lastExcludeIdx).toBeGreaterThanOrEqual(0);
      expect(firstAllowedIdx).toBeGreaterThan(lastExcludeIdx);

      const excluded = detail.components.filter((c) => c.exclude).map((c) => c["/"]);
      expect(excluded).toContain("/project/*/notes*");
      expect(excluded).toContain("/project/*/consult*");
      expect(excluded).toContain("/project/*/publication/new*");
      expect(excluded).toContain("/profile/app*");
      expect(excluded).toContain("/login*");
      expect(excluded).toContain("/api/*");

      const allowed = detail.components.filter((c) => !c.exclude).map((c) => c["/"]);
      expect(allowed).toEqual(["/project/*", "/agents", "/profile", "/assistant", "/"]);
    }
  });

  it("disables AASA when APP_LINKS_IOS_APP_IDS=off and defaults to OpenPost appID", () => {
    expect(parseIosAppIds(undefined)).toEqual(DEFAULT_IOS_APP_IDS);
    expect(parseIosAppIds("  ")).toEqual(DEFAULT_IOS_APP_IDS);
    expect(parseIosAppIds("off")).toEqual([]);
    expect(parseIosAppIds("OFF")).toEqual([]);
    expect(buildAppleAppSiteAssociation([])).toEqual({ applinks: { details: [] } });
  });

  it("normalizes Android SHA-256 fingerprints from both colon and 64-hex signer formats", () => {
    const hex64 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const expected = "01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF";
    expect(normalizeSha256Fingerprint(hex64)).toBe(expected);
    expect(normalizeSha256Fingerprint(expected.toLowerCase())).toBe(expected);
    expect(normalizeSha256Fingerprint("  " + expected + "  ")).toBe(expected);
    expect(normalizeSha256Fingerprint("bad")).toBeNull();
    expect(normalizeSha256Fingerprint("01:23:45")).toBeNull();

    const deduped = parseAndroidFingerprints(`${hex64}, ${expected}, invalid`);
    expect(deduped).toEqual([expected]);
  });

  it("serves empty array for assetlinks.json without fingerprints and valid payload with multiple", async () => {
    const emptyBase = await startRouter({ androidSha256: "" });
    const emptyRes = await fetch(`${emptyBase}/.well-known/assetlinks.json`);
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual([]);

    const fp1 = "aa".repeat(32);
    const fp2 = "BB:".repeat(31) + "BB";
    const base = await startRouter({ androidPackage: DEFAULT_ANDROID_PACKAGE, androidSha256: `${fp1},${fp2}` });
    const res = await fetch(`${base}/.well-known/assetlinks.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual(
      buildAssetLinks(DEFAULT_ANDROID_PACKAGE, [normalizeSha256Fingerprint(fp1)!, normalizeSha256Fingerprint(fp2)!]),
    );
    const body = (await buildAssetLinks(DEFAULT_ANDROID_PACKAGE, [normalizeSha256Fingerprint(fp1)!]));
    expect(body[0]?.relation).toEqual(["delegate_permission/common.handle_all_urls"]);
  });
});

describe("TelegramNotifier and web share URLs", () => {
  const pid = "11111111-1111-1111-1111-111111111111";
  const pubId = "22222222-2222-2222-2222-222222222222";
  const vid = "33333333-3333-3333-3333-333333333333";
  const revId = "44444444-4444-4444-4444-444444444444";
  const noteId = "55555555-5555-5555-5555-555555555555";

  it("includes /variant/:vid in Telegram REVIEW_PATH when targeting one variant", () => {
    expect(REVIEW_PATH(pid, pubId)).toBe(`/project/${pid}/publication/${pubId}`);
    expect(REVIEW_PATH(pid, pubId, vid)).toBe(`/project/${pid}/publication/${pubId}/variant/${vid}`);
  });

  it("keeps publication share URL free of ?video=1", () => {
    const url = publicationShareUrl("https://openpost.m42.cx", pid, pubId, vid);
    expect(url).toBe(`https://openpost.m42.cx/project/${pid}/publication/${pubId}/variant/${vid}`);
    expect(url).not.toContain("video=1");
  });

  it("formats canonical video review share URL without legacy ?variant=", () => {
    const url = videoReviewShareUrl("https://openpost.m42.cx", {
      projectId: pid,
      publicationId: pubId,
      variantId: vid,
      revisionId: revId,
      noteId,
      time: 12.5,
    });
    expect(url).toBe(
      `https://openpost.m42.cx/project/${pid}/publication/${pubId}/variant/${vid}/revision/${revId}/note/${noteId}?video=1&t=12.5`,
    );
    expect(url).not.toContain("variant=");

    const whole = videoReviewShareUrl("https://openpost.m42.cx", {
      projectId: pid,
      publicationId: pubId,
      variantId: vid,
      time: 12.0,
    });
    expect(whole).toBe(`https://openpost.m42.cx/project/${pid}/publication/${pubId}/variant/${vid}?video=1&t=12`);
  });
});
