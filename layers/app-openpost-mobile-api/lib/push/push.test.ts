import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../../app-openpost/test/db.js";
import { AccountModel } from "../../../app-openpost/models/Account.js";
import { PostVariantModel } from "../../../app-openpost/models/PostVariant.js";
import { PublicationModel } from "../../../app-openpost/models/Publication.js";
import { ReviewEventModel } from "../../../app-openpost/models/ReviewEvent.js";
import type { ProjectModel } from "../../../app-openpost/models/Project.js";
import { migrations as mobileMigrations } from "../../migrations/index.js";
import { MobileDeviceModel } from "../../models/MobileDevice.js";
import { setPushToken } from "../devices.js";
import { approvalLink, composeApproval, createApprovalPush, installApprovalPushHook, APPROVALS_CHANNEL } from "./approvals.js";
import { FcmPushProvider } from "./FcmPushProvider.js";
import { classifyHttpFailure, type PushMessage, type PushProvider, type PushResult } from "./types.js";

// ---- the FCM provider -----------------------------------------------------------------------------------

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const ACCOUNT = JSON.stringify({ project_id: "openpost-test", client_email: "sender@openpost-test.iam.gserviceaccount.com", private_key: privateKey });

function fakeFcm(sendAnswer: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (String(url).includes("oauth2.googleapis.com")) return new Response(JSON.stringify({ access_token: "bearer-1", expires_in: 3600 }), { status: 200 });
    return sendAnswer();
  }) as typeof fetch;
  return { calls, http };
}

describe("FCM provider", () => {
  const message: PushMessage = { token: "tok-1", notification: { title: "T", body: "B" }, data: { a: "1" }, android: { priority: "HIGH" } };

  it("is off without credentials, on with a service account (inline JSON)", () => {
    expect(new FcmPushProvider("").configured()).toBe(false);
    expect(new FcmPushProvider("{ not json").configured()).toBe(false);
    expect(new FcmPushProvider(JSON.stringify({ project_id: "x" })).configured()).toBe(false);
    expect(new FcmPushProvider(ACCOUNT).configured()).toBe(true);
  });

  it("exchanges a signed JWT for a bearer once, then posts the v1 message to the project's endpoint", async () => {
    const { calls, http } = fakeFcm(() => new Response(JSON.stringify({ name: "projects/openpost-test/messages/42" }), { status: 200 }));
    const provider = new FcmPushProvider(ACCOUNT, { fetch: http });

    expect(await provider.send(message)).toEqual({ success: true, messageId: "projects/openpost-test/messages/42" });
    await provider.send(message);

    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(1); // the bearer is cached
    const send = calls.find((c) => c.url.includes("fcm.googleapis.com"))!;
    expect(send.url).toBe("https://fcm.googleapis.com/v1/projects/openpost-test/messages:send");
    expect((send.init.headers as Record<string, string>).Authorization).toBe("Bearer bearer-1");
    expect(JSON.parse(String(send.init.body))).toEqual({ message: { token: "tok-1", notification: { title: "T", body: "B" }, data: { a: "1" }, android: { priority: "HIGH" } } });

    const assertion = new URLSearchParams(String(calls[0].init.body)).get("assertion")!;
    const [header, payload] = assertion.split(".").slice(0, 2).map((p) => JSON.parse(Buffer.from(p, "base64url").toString()));
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(payload).toMatchObject({ iss: "sender@openpost-test.iam.gserviceaccount.com", scope: "https://www.googleapis.com/auth/firebase.messaging" });
  });

  it("reads FCM's refusals as the four reasons", async () => {
    const answer = (status: number, body: string) => new FcmPushProvider(ACCOUNT, { fetch: fakeFcm(() => new Response(body, { status })).http }).send(message);
    expect(await answer(404, '{"error":{"status":"NOT_FOUND"}}')).toMatchObject({ success: false, reason: "invalid-token" });
    expect(await answer(400, '{"error":{"status":"INVALID_ARGUMENT","message":"The registration token is not a valid FCM registration token"}}')).toMatchObject({ reason: "invalid-token" });
    expect(await answer(429, '{"error":{"status":"RESOURCE_EXHAUSTED"}}')).toMatchObject({ reason: "rate-limited" });
    expect(await answer(503, "unavailable")).toMatchObject({ reason: "temporary-error" });
    // A token of another Firebase project / wrong credentials: not the install's fault, and not worth a retry.
    expect(await answer(403, '{"error":{"status":"PERMISSION_DENIED","message":"SenderId mismatch"}}')).toMatchObject({ reason: "unknown" });
    // A malformed message of ours is not a dead token.
    expect(await answer(400, '{"error":{"status":"INVALID_ARGUMENT","message":"Invalid value at message.data"}}')).toMatchObject({ reason: "unknown" });
  });

  it("a failed token exchange is a temporary error, and a network failure too", async () => {
    const down = new FcmPushProvider(ACCOUNT, { fetch: (async () => new Response("{}", { status: 500 })) as typeof fetch });
    expect(await down.send(message)).toMatchObject({ success: false, reason: "temporary-error" });
    const offline = new FcmPushProvider(ACCOUNT, { fetch: (async () => { throw new Error("ECONNRESET"); }) as typeof fetch });
    expect(await offline.send(message)).toMatchObject({ success: false, reason: "temporary-error" });
  });

  it("a refused credential is dropped from the cache, so a rotated key works without a restart", async () => {
    let status = 403;
    const { calls, http } = fakeFcm(() => new Response(status === 403 ? "denied" : JSON.stringify({ name: "ok" }), { status }));
    const provider = new FcmPushProvider(ACCOUNT, { fetch: http });
    expect((await provider.send(message)).success).toBe(false);
    status = 200;
    expect((await provider.send(message)).success).toBe(true);
    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(2);
    expect(classifyHttpFailure(401, "")).toBe("unknown");
  });
});

// ---- the text and the link ------------------------------------------------------------------------------

describe("approval push text", () => {
  it("one platform: the publication and where; several: the list, cut after three", () => {
    expect(composeApproval("ru", "Кофейня", "Новое меню", ["VK группа"])).toEqual({ title: "Кофейня", body: "Новое меню · VK группа: ждёт согласования" });
    expect(composeApproval("en", "Cafe", "New menu", ["VK"]).body).toBe("New menu · VK: waiting for approval");
    expect(composeApproval("ru", "К", "П", ["A", "B"]).body).toBe("П: ждут согласования — A, B");
    expect(composeApproval("ru", "К", "П", ["A", "B", "C", "D", "E"]).body).toBe("П: ждут согласования — A, B, C и ещё 2");
    expect(composeApproval("en", "К", "П", ["A", "B", "C", "D"]).body).toBe("П: waiting for approval — A, B, C and 1 more");
  });

  it("the link opens OpenPost's own door and names the connection by server and person", () => {
    const link = approvalLink({ server: "https://op.example.com", userId: 7, projectId: "p1", publicationId: "u1", variantId: "v1" });
    expect(link.startsWith("openpost://app/openpost/notice?")).toBe(true);
    const q = new URL(link.replace("openpost://", "http://x/")).searchParams;
    expect(Object.fromEntries(q)).toEqual({ server: "https://op.example.com", user: "7", project: "p1", pub: "u1", variant: "v1" });
    expect(new URLSearchParams(approvalLink({ server: "", userId: 1, projectId: "p", publicationId: "u", variantId: "" }).split("?")[1]).has("variant")).toBe(false);
  });
});

// ---- who gets it, and when ------------------------------------------------------------------------------

describe("«ждёт согласования» → push", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let ownerId: number;
  let adminId: number;
  let strangerId: number;
  let project: ProjectModel;
  let vk: AccountModel;
  let tg: AccountModel;
  let sent: PushMessage[];
  let answer: (m: PushMessage) => PushResult;
  let warn: ReturnType<typeof vi.fn>;
  let tokenSeq = 0;

  const provider = (configured = true): PushProvider => ({
    name: "fake",
    configured: () => configured,
    send: async (m) => {
      sent.push(m);
      return answer(m);
    },
  });

  beforeAll(async () => {
    db = await createTestDb();
    const qi = db.sequelize.getQueryInterface();
    for (const m of mobileMigrations) await m.up({ context: qi });
    db.sequelize.addModels([MobileDeviceModel] as never);
    ownerId = await db.fixtures.user();
    adminId = await db.fixtures.user({ isAdmin: true });
    strangerId = await db.fixtures.user();
    project = await db.fixtures.project(ownerId, { name: "Кофейня" } as never);
    vk = await AccountModel.create({ projectId: project.id, name: "VK группа", socialNetwork: "vk", category: "social", credentials: {} } as never);
    tg = await AccountModel.create({ projectId: project.id, name: "Telegram канал", socialNetwork: "telegram", category: "messenger", credentials: {} } as never);
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await MobileDeviceModel.destroy({ where: {} });
    await PostVariantModel.destroy({ where: {} });
    await PublicationModel.destroy({ where: {} });
    sent = [];
    answer = () => ({ success: true, messageId: "m" });
    warn = vi.fn();
  });

  async function device(owner: number, token: string | null) {
    tokenSeq += 1;
    return MobileDeviceModel.create({ ownerId: owner, name: `Phone ${tokenSeq}`, platform: "android", connectedVia: "password", tokenHash: `hash-${tokenSeq}`, pushToken: token } as never);
  }
  async function submitted(accounts: AccountModel[], status = "pending_review") {
    const pub = await PublicationModel.create({ projectId: project.id, name: "Новое меню" } as never);
    const variants = [];
    for (const a of accounts) variants.push(await PostVariantModel.create({ publicationId: pub.id, accountId: a.id, content: "Текст", status } as never));
    return { pub, variants };
  }
  const make = (over: Parameters<typeof createApprovalPush>[0] = {}, languages: Record<number, string> = {}) =>
    createApprovalPush({
      provider: () => provider(),
      delayMs: 60_000,
      adminIds: async () => [adminId],
      personOf: async (id) => ({ language: languages[id] ?? "ru" }),
      serverUrl: () => "https://op.example.com",
      log: { warn, error: warn },
      ...over,
    });

  it("the owner's and the administrator's phones get one push; a phone without a token, and a stranger, do not", async () => {
    await device(ownerId, "tok-owner");
    await device(ownerId, null);
    await device(adminId, "tok-admin");
    await device(strangerId, "tok-stranger");
    const { pub, variants } = await submitted([vk]);

    const push = make();
    push.notice(variants[0].id, null);
    expect(await push.flush()).toBe(2);

    expect(sent.map((m) => m.token).sort()).toEqual(["tok-admin", "tok-owner"]);
    const m = sent.find((x) => x.token === "tok-owner")!;
    expect(m.notification).toEqual({ title: "Кофейня", body: "Новое меню · VK группа: ждёт согласования" });
    expect(m.data).toMatchObject({
      // Superizer's envelope: without schemaVersion + appId the app drops the message.
      schemaVersion: "1",
      appId: "openpost",
      title: "Кофейня",
      body: "Новое меню · VK группа: ждёт согласования",
      type: "approval",
      kind: "submitted",
      server: "https://op.example.com",
      userId: String(ownerId),
      projectId: String(project.id),
      publicationId: String(pub.id),
      variantId: String(variants[0].id),
      count: "1",
    });
    expect(m.data!.link).toBe(approvalLink({ server: "https://op.example.com", userId: ownerId, projectId: String(project.id), publicationId: String(pub.id), variantId: String(variants[0].id) }));
    // Every FCM data value is a string.
    expect(Object.values(m.data!).every((v) => typeof v === "string")).toBe(true);
    expect(m.android).toMatchObject({ priority: "HIGH", collapseKey: `pub-${pub.id}`, notification: { channelId: APPROVALS_CHANNEL } });
    expect(m.apns?.headers?.["apns-collapse-id"]).toBe(`pub-${pub.id}`);
    expect(m.apns?.headers?.["apns-collapse-id"]!.length).toBeLessThanOrEqual(64);
  });

  it("the variants of one publication make one push, naming the platforms", async () => {
    await device(ownerId, "tok-owner");
    const { variants } = await submitted([vk, tg]);
    const push = make();
    variants.forEach((v) => push.notice(v.id, null));
    expect(await push.flush()).toBe(1);
    expect(sent[0].notification!.body).toBe("Новое меню: ждут согласования — VK группа, Telegram канал");
    expect(sent[0].data!.variantId).toBe(""); // no single variant to open: the publication
    expect(sent[0].data!.count).toBe("2");
  });

  it("not the person who submitted it, and not what was approved before the push went out", async () => {
    await device(ownerId, "tok-owner");
    await device(adminId, "tok-admin");
    const { variants } = await submitted([vk, tg]);
    await variants[1].update({ status: "approved" } as never);
    const push = make();
    push.notice(variants[0].id, adminId);
    push.notice(variants[1].id, adminId);
    await push.flush();
    expect(sent.map((m) => m.token)).toEqual(["tok-owner"]); // the admin did it themselves
    expect(sent[0].notification!.body).toContain("VK группа");
    expect(sent[0].notification!.body).not.toContain("Telegram");
  });

  it("speaks the person's language", async () => {
    await device(ownerId, "tok-owner");
    const { variants } = await submitted([vk]);
    const push = make({}, { [ownerId]: "en-US" });
    push.notice(variants[0].id, null);
    await push.flush();
    expect(sent[0].notification!.body).toBe("Новое меню · VK группа: waiting for approval");
  });

  it("a blocked account hears nothing", async () => {
    await device(ownerId, "tok-owner");
    const { variants } = await submitted([vk]);
    const push = make({ personOf: async () => null });
    push.notice(variants[0].id, null);
    expect(await push.flush()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("without FCM credentials nothing is collected or sent", async () => {
    await device(ownerId, "tok-owner");
    const { variants } = await submitted([vk]);
    const push = make({ provider: () => provider(false) });
    push.notice(variants[0].id, null);
    expect(await push.flush()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("a token FCM reports dead is forgotten; the sign-in stays; other failures are only logged", async () => {
    const dead = await device(ownerId, "tok-dead");
    const flaky = await device(adminId, "tok-flaky");
    answer = (m) => (m.token === "tok-dead" ? { success: false, reason: "invalid-token" } : { success: false, reason: "rate-limited", error: "slow down" });
    const { variants } = await submitted([vk]);
    const push = make();
    push.notice(variants[0].id, null);
    expect(await push.flush()).toBe(0);
    expect((await MobileDeviceModel.findByPk(dead.id))!.pushToken).toBeNull();
    expect((await MobileDeviceModel.findByPk(flaky.id))!.pushToken).toBe("tok-flaky");
    expect(warn.mock.calls.some((c) => String(c[0]).includes("rate-limited"))).toBe(true);
  });

  it("one phone signed in twice as one person is notified once", async () => {
    await device(ownerId, "tok-same");
    await device(ownerId, "tok-same");
    const { variants } = await submitted([vk]);
    const push = make();
    push.notice(variants[0].id, null);
    await push.flush();
    expect(sent).toHaveLength(1);
  });

  it("the hook: a submitted review event is noticed (after the commit), other actions are not", async () => {
    const notice = vi.fn();
    const uninstall = installApprovalPushHook({ notice, flush: async () => 0, stop() {} });
    try {
      const { variants } = await submitted([vk]);
      await ReviewEventModel.create({ variantId: variants[0].id, action: "approved", actorType: "user", userId: ownerId, data: {} } as never);
      expect(notice).not.toHaveBeenCalled();
      await ReviewEventModel.create({ variantId: variants[0].id, action: "submitted", actorType: "user", userId: ownerId, data: {} } as never);
      expect(notice).toHaveBeenCalledWith(String(variants[0].id), ownerId);
      await ReviewEventModel.create({ variantId: variants[0].id, action: "submitted", actorType: "agent", data: {} } as never);
      expect(notice).toHaveBeenLastCalledWith(String(variants[0].id), null);
    } finally {
      uninstall();
    }
  });

  it("setPushToken: the token moves to the newest sign-in of the person and can be cleared", async () => {
    const older = await device(ownerId, "tok-phone");
    const newer = await device(ownerId, null);
    const other = await device(adminId, "tok-phone"); // another person on the same phone keeps theirs
    await setPushToken(newer, "tok-phone");
    expect((await MobileDeviceModel.findByPk(older.id))!.pushToken).toBeNull();
    expect((await MobileDeviceModel.findByPk(newer.id))!.pushToken).toBe("tok-phone");
    expect((await MobileDeviceModel.findByPk(other.id))!.pushToken).toBe("tok-phone");
    await setPushToken(newer, null);
    expect((await MobileDeviceModel.findByPk(newer.id))!.pushToken).toBeNull();
  });
});
