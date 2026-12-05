import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import type { PlatformPostInput, PlatformSender, UserActor } from "../workflow/contracts.js";
import { sendMarkerOf, setSendMarker, createWorkflowService } from "../workflow/WorkflowServiceImpl.js";
import { createPublisher } from "./Publisher.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
let mediaRoot: string;
beforeAll(async () => {
  db = await createTestDb();
  mediaRoot = mkdtempSync(join(tmpdir(), "openpost-publisher-"));
});
afterAll(async () => {
  await db.close();
  rmSync(mediaRoot, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-01T10:00:00Z");

function fakeSender(opts: { delayMs?: number; fail?: string } = {}) {
  const calls: Array<{ credentials: Record<string, unknown>; post: PlatformPostInput }> = [];
  const sender: PlatformSender = {
    network: "telegram",
    async check() {
      return { ok: true, label: "@bot → chan" };
    },
    async send(credentials, post) {
      calls.push({ credentials, post });
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.fail) throw new Error(opts.fail);
      return { externalUrl: `https://t.me/chan/${calls.length}`, publishedAt: new Date(T0), platformIds: [String(calls.length)] };
    },
  };
  return { sender, calls };
}

async function world() {
  const ownerId = await db.fixtures.user();
  const projectId = String((await db.fixtures.project(ownerId)).id);
  const tg = await AccountModel.create({
    projectId, name: "TG", socialNetwork: "telegram", category: "social", publishMode: "openpost",
    credentials: { botToken: "1:abc", chatId: "@chan" },
  });
  const user: UserActor = { type: "user", userId: ownerId, isAdmin: false };
  mkdirSync(join(mediaRoot, String(projectId)), { recursive: true });
  writeFileSync(join(mediaRoot, String(projectId), "a.png"), "PNG");
  const media = await MediaFileModel.create({
    projectId, name: "a.png", fileUrl: "", mimeType: "image/png", size: 3, metadata: {}, kind: "image", source: "user",
    status: "ready", storagePath: `${projectId}/a.png`,
  } as never);
  return { projectId, tgId: String(tg.id), user, mediaId: String(media.id) };
}

async function scheduledVariant(w: Awaited<ReturnType<typeof world>>, scheduledAt: Date | null = null) {
  const svc = createWorkflowService({ now: () => new Date(T0) });
  const pub = await svc.createPublication(w.user, {
    projectId: w.projectId,
    name: "Пост",
    scheduledAt,
    submit: true,
    variants: [{ accountId: w.tgId, revision: { content: "Привет, канал", title: "Заголовок", mediaIds: [w.mediaId] } }],
  });
  const v = pub.variants[0];
  const approved = await svc.approve(w.user, v.id, v.currentRevisionId!);
  expect(approved.status).toBe("scheduled");
  return { svc, variantId: v.id };
}

describe("Publisher (publishMode=openpost)", () => {
  it("sends due variants: scheduled → published with the link; files from MEDIA_ROOT; not before its time", async () => {
    const w = await world();
    const later = new Date(T0 + 3600_000);
    const { variantId } = await scheduledVariant(w, later);
    const { sender, calls } = fakeSender();
    const publisher = createPublisher({ senders: [sender], mediaRoot, log: () => undefined });

    expect(await publisher.tick(new Date(T0))).toBe(0);
    expect(calls).toHaveLength(0);
    expect(await publisher.tick(later)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].credentials).toMatchObject({ botToken: "1:abc", chatId: "@chan" });
    expect(calls[0].post).toMatchObject({ text: "Привет, канал", title: "Заголовок" });
    expect(calls[0].post.media).toEqual([{ path: join(mediaRoot, `${w.projectId}/a.png`), mimeType: "image/png", kind: "image", name: "a.png" }]);

    const row = (await PostVariantModel.findByPk(variantId))!;
    expect(row).toMatchObject({ status: "published", externalUrl: "https://t.me/chan/1", needsHuman: false });
    expect(sendMarkerOf(row)).toBeNull();
    const ev = await ReviewEventModel.findOne({ where: { variantId, action: "published" } });
    expect(ev).toMatchObject({ fromStatus: "scheduled", toStatus: "published", actorType: "system" });
    expect(ev!.data).toMatchObject({ platformIds: ["1"], sender: "openpost" });
    expect(await publisher.tick(later)).toBe(0); // nothing left
  });

  it("two publishers ticking concurrently send once", async () => {
    const w = await world();
    const { variantId } = await scheduledVariant(w);
    const { sender, calls } = fakeSender({ delayMs: 30 });
    const a = createPublisher({ senders: [sender], mediaRoot, log: () => undefined });
    const b = createPublisher({ senders: [sender], mediaRoot, log: () => undefined });
    const now = new Date(T0 + 1000);
    const counts = await Promise.all([a.tick(now), b.tick(now), a.tick(now)]);
    expect(calls.filter((c) => c.post.text === "Привет, канал" && c.credentials.chatId === "@chan")).toHaveLength(1);
    expect(counts.reduce((x, y) => x + y, 0)).toBe(1);
    expect((await PostVariantModel.findByPk(variantId))!.status).toBe("published");
    expect(await ReviewEventModel.count({ where: { variantId, action: "publish_started" } })).toBe(1);
  });

  it("a send error → failed with needsHuman and the reason", async () => {
    const w = await world();
    const { variantId } = await scheduledVariant(w);
    const { sender } = fakeSender({ fail: "chat not found" });
    await createPublisher({ senders: [sender], mediaRoot, log: () => undefined }).tick(new Date(T0 + 1000));
    const row = (await PostVariantModel.findByPk(variantId))!;
    expect(row).toMatchObject({ status: "failed", needsHuman: true });
    expect(row.errorReason).toContain("chat not found");
    expect(await ReviewEventModel.count({ where: { variantId, action: "publish_failed", actorType: "system" } })).toBe(1);
  });

  it("guard: the approved revision must be the current one", async () => {
    const w = await world();
    const { variantId } = await scheduledVariant(w);
    await PostVariantModel.update({ approvedRevisionId: 424242 }, { where: { id: variantId } });
    const { sender, calls } = fakeSender();
    await createPublisher({ senders: [sender], mediaRoot, log: () => undefined }).tick(new Date(T0 + 1000));
    expect(calls).toHaveLength(0);
    expect((await PostVariantModel.findByPk(variantId))!).toMatchObject({ status: "failed", needsHuman: true });
  });

  it("a claim held by another instance is skipped; a stale one fails the variant (never re-sent)", async () => {
    const w = await world();
    const { variantId } = await scheduledVariant(w);
    const row = (await PostVariantModel.findByPk(variantId))!;
    const now = new Date(T0 + 1000);
    setSendMarker(row, { token: "other", claimedAt: now.toISOString(), until: new Date(now.getTime() + 60_000).toISOString() });
    await row.save();
    const { sender, calls } = fakeSender();
    const publisher = createPublisher({ senders: [sender], mediaRoot, log: () => undefined });
    await publisher.tick(now);
    expect(calls).toHaveLength(0);
    expect((await PostVariantModel.findByPk(variantId))!.status).toBe("scheduled");

    await publisher.tick(new Date(now.getTime() + 120_000));
    expect(calls).toHaveLength(0);
    const after = (await PostVariantModel.findByPk(variantId))!;
    expect(after).toMatchObject({ status: "failed", needsHuman: true });
    expect(after.errorReason).toContain("Проверьте канал");
  });

  it("retryPublish of a failed openpost variant is sent by the next tick", async () => {
    const w = await world();
    const { svc, variantId } = await scheduledVariant(w);
    const failing = fakeSender({ fail: "boom" });
    await createPublisher({ senders: [failing.sender], mediaRoot, log: () => undefined }).tick(new Date(T0 + 1000));
    expect((await PostVariantModel.findByPk(variantId))!.status).toBe("failed");
    const retried = await svc.retryPublish(w.user, variantId);
    expect(retried.status).toBe("publishing");
    const { sender, calls } = fakeSender();
    expect(await createPublisher({ senders: [sender], mediaRoot, log: () => undefined }).tick(new Date(T0 + 2000))).toBe(1);
    expect(calls).toHaveLength(1);
    const row = (await PostVariantModel.findByPk(variantId))!;
    expect(row.status).toBe("published");
    const ev = await ReviewEventModel.findOne({ where: { variantId, action: "published" } });
    expect(ev?.fromStatus).toBe("publishing");
  });
});
