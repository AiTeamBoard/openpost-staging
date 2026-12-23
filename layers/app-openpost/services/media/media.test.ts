import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { createTestDb } from "../../test/db.js";
import { createLocalDiskStorage, TOO_LARGE } from "./LocalDiskStorage.js";
import { createMediaService } from "./MediaServiceImpl.js";
import { createMediaRouter } from "../../routes/media.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { WorkflowError, forbidden, type Actor, type AgentActor, type MediaStorage, type ProjectAccess, type UserActor } from "../workflow/contracts.js";

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/** Emits `total` bytes in chunks so the limiter sees a real stream. */
function bytes(total: number, chunk = 1024): Readable {
  let sent = 0;
  return new Readable({
    read() {
      if (sent >= total) return this.push(null);
      const n = Math.min(chunk, total - sent);
      sent += n;
      this.push(Buffer.alloc(n, 0x61));
    },
  });
}

async function listFiles(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p)));
    else out.push(p);
  }
  return out;
}

async function expectCode(p: Promise<unknown>, code: WorkflowError["code"]) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof WorkflowError && e.code === code);
}

describe("LocalDiskStorage", () => {
  let testDir: string;
  let root: string;
  let storage: MediaStorage;
  beforeAll(async () => {
    testDir = await mkdtemp(path.join(os.tmpdir(), "op-media-"));
    root = path.join(testDir, "media");
    storage = createLocalDiskStorage(root);
  });
  afterAll(async () => { await rm(testDir, { recursive: true, force: true }); });

  it("streams a write and reads it back, including ranges", async () => {
    const data = Buffer.from("0123456789".repeat(1000));
    const stored = await storage.put("1/2026-11/a.bin", Readable.from([data.subarray(0, 4000), data.subarray(4000)]), { maxBytes: 1e6 });
    expect(stored).toEqual({ storagePath: "1/2026-11/a.bin", size: data.length });
    expect(await readFile(path.join(root, "1/2026-11/a.bin"))).toEqual(data);
    expect(await storage.stat("1/2026-11/a.bin")).toEqual({ size: data.length });

    const full = await storage.get("1/2026-11/a.bin");
    expect(full.size).toBe(data.length);
    expect(await readAll(full.stream)).toEqual(data);

    const part = await storage.get("1/2026-11/a.bin", { start: 10, end: 14 });
    expect((await readAll(part.stream)).toString()).toBe("01234");
    const tail = await storage.get("1/2026-11/a.bin", { start: 9995 });
    expect((await readAll(tail.stream)).toString()).toBe("56789");

    await storage.remove("1/2026-11/a.bin");
    expect(await storage.stat("1/2026-11/a.bin")).toBeNull();
    await storage.remove("1/2026-11/a.bin"); // idempotent
    await expectCode(storage.get("1/2026-11/a.bin"), "NOT_FOUND");
  });

  it("aborts at maxBytes and removes the partial file", async () => {
    const err = await storage.put("2/2026-11/big.bin", bytes(10_000), { maxBytes: 4096 }).catch((e) => e);
    expect(err).toBeInstanceOf(WorkflowError);
    expect(err.code).toBe("VALIDATION");
    expect(err.details.reason).toBe(TOO_LARGE);
    expect(await listFiles(path.join(root, "2"))).toEqual([]);
    expect(await storage.stat("2/2026-11/big.bin")).toBeNull();
  });

  it("rejects path traversal and absolute paths", async () => {
    const outsideRoot = path.join(testDir, "x");
    for (const bad of ["../x", "1/../../x", "a/./b", outsideRoot, "\\x", "C:\\x", "", "a\0b"]) {
      await expectCode(storage.put(bad, bytes(1), { maxBytes: 10 }), "VALIDATION");
      await expectCode(storage.get(bad), "VALIDATION");
      await expectCode(storage.remove(bad), "VALIDATION");
    }
    expect(existsSync(outsideRoot)).toBe(false);
  });
});

describe("MediaService + router", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let root: string;
  let storage: MediaStorage;
  let clock = new Date("2026-11-30T12:00:00Z");
  let mine: string;
  let foreign: string;
  let user: UserActor;
  let agent: AgentActor;
  let stranger: UserActor;
  const allowed = new Map<string, string[]>();
  const key = (a: Actor) => (a.type === "user" ? `u${a.userId}` : a.type === "agent" ? `w${a.workerId}` : "system");
  const access: ProjectAccess = {
    async projectIdsFor(a) { return a.type === "system" ? null : allowed.get(key(a)) ?? []; },
    async assertProject(a, projectId) {
      if (a.type === "system") return;
      if (!(allowed.get(key(a)) ?? []).includes(projectId)) throw forbidden();
    },
  };
  let media: ReturnType<typeof createMediaService>;

  beforeAll(async () => {
    db = await createTestDb();
    root = await mkdtemp(path.join(os.tmpdir(), "op-media-svc-"));
    storage = createLocalDiskStorage(root);
    media = createMediaService({ storage, access, now: () => clock });
    const owner = await db.fixtures.user();
    const other = await db.fixtures.user();
    mine = (await db.fixtures.project(owner)).id;
    foreign = (await db.fixtures.project(other)).id;
    user = { type: "user", userId: owner, isAdmin: false };
    agent = { type: "agent", workerId: "7", ownerId: owner, allowedProjectIds: [] };
    stranger = { type: "user", userId: other, isAdmin: false };
    allowed.set(key(user), [mine]);
    allowed.set(key(agent), [mine]);
    allowed.set(key(stranger), [foreign]);
  });
  afterAll(async () => {
    await db.close();
    await rm(root, { recursive: true, force: true });
  });

  it("rejects MIME types outside the whitelist", async () => {
    await expectCode(media.createUploadSlot(agent, { projectId: mine, name: "x.exe", mimeType: "application/x-msdownload" }), "VALIDATION");
    await expectCode(media.upload(user, { projectId: mine, name: "x.html", mimeType: "text/html", body: bytes(10) }), "VALIDATION");
    await expectCode(media.createUploadSlot(agent, { projectId: mine, name: "big.png", mimeType: "image/png", size: 21 * 1024 * 1024 }), "VALIDATION");
  });

  it("upload slot lifecycle: pending → PUT → ready; second PUT and expired slot rejected", async () => {
    const slot = await media.createUploadSlot(agent, { projectId: mine, name: "cover.png", mimeType: "image/png", generationPrompt: "a cat" });
    expect(slot.method).toBe("PUT");
    expect(slot.uploadUrl).toBe(`/api/agent/v1/uploads/${slot.mediaId}`);
    expect(slot.maxBytes).toBe(20 * 1024 * 1024);
    expect(slot.expiresAt).toBe("2026-11-30T13:00:00.000Z");
    const pending = await media.get(agent, slot.mediaId);
    expect(pending).toMatchObject({ status: "pending", kind: "image", source: "agent", url: `/media/${slot.mediaId}`, generationPrompt: "a cat" });

    await expectCode(media.receiveUpload(agent, slot.mediaId, bytes(10), "image/jpeg"), "VALIDATION");
    const ready = await media.receiveUpload(agent, slot.mediaId, bytes(3000), "image/png");
    expect(ready).toMatchObject({ status: "ready", size: 3000, mimeType: "image/png" });
    const row = (await MediaFileModel.findByPk(slot.mediaId))!;
    expect(row.storagePath).toMatch(new RegExp(`^${mine}/2026-11/[0-9a-f-]{36}\\.png$`));
    expect(row.fileUrl).toBe(`/media/${slot.mediaId}`);
    expect(await storage.stat(row.storagePath!)).toEqual({ size: 3000 });

    await expectCode(media.receiveUpload(agent, slot.mediaId, bytes(10)), "CONFLICT");

    const late = await media.createUploadSlot(agent, { projectId: mine, name: "late.mp4", mimeType: "video/mp4" });
    expect(late.maxBytes).toBe(500 * 1024 * 1024);
    const saved = clock;
    clock = new Date(saved.getTime() + 61 * 60 * 1000);
    try {
      await expectCode(media.receiveUpload(agent, late.mediaId, bytes(10)), "VALIDATION");
    } finally {
      clock = saved;
    }
    expect((await media.get(agent, late.mediaId)).status).toBe("pending");
  });

  it("denies access to a foreign project", async () => {
    await expectCode(media.createUploadSlot(agent, { projectId: foreign, name: "a.png", mimeType: "image/png" }), "FORBIDDEN");
    const theirs = await media.upload(stranger, { projectId: foreign, name: "t.pdf", mimeType: "application/pdf", body: bytes(50) });
    expect(theirs).toMatchObject({ kind: "other", source: "user", status: "ready" });
    await expectCode(media.get(user, theirs.id), "FORBIDDEN");
    await expectCode(media.remove(agent, theirs.id), "FORBIDDEN");
    await expectCode(media.list(user, { projectId: foreign }), "FORBIDDEN");
    const slot = await media.createUploadSlot(stranger, { projectId: foreign, name: "s.png", mimeType: "image/png" });
    await expectCode(media.receiveUpload(agent, slot.mediaId, bytes(10)), "FORBIDDEN");
    await expectCode(media.get(user, "00000000-0000-0000-0000-000000000000"), "NOT_FOUND");
  });

  it("upload, list and remove (row and file)", async () => {
    const dto = await media.upload(user, { projectId: mine, name: "clip.webm", mimeType: "Video/WebM; codecs=vp9", body: bytes(2048) });
    expect(dto).toMatchObject({ kind: "video", mimeType: "video/webm", size: 2048, source: "user" });
    const listed = await media.list(user, { projectId: mine, kind: "video" });
    expect(listed.items.map((m) => m.id)).toContain(dto.id);
    const storagePath = (await MediaFileModel.findByPk(dto.id))!.storagePath!;
    await media.remove(user, dto.id);
    expect(await MediaFileModel.findByPk(dto.id)).toBeNull();
    expect(await storage.stat(storagePath)).toBeNull();
  });

  it("refuses to remove media used in a revision (approved posts must not lose media)", async () => {
    const dto = await media.upload(user, { projectId: mine, name: "a.png", mimeType: "image/png", body: bytes(64) });
    const { PublicationModel } = await import("../../models/Publication.js");
    const { PostVariantModel } = await import("../../models/PostVariant.js");
    const { VariantRevisionModel } = await import("../../models/VariantRevision.js");
    const pub = await PublicationModel.create({ projectId: mine, name: "p" } as never);
    const v = await PostVariantModel.create({ publicationId: pub.id, content: "x", status: "approved" } as never);
    await VariantRevisionModel.create({ variantId: v.id, number: 1, content: "x", mediaIds: [dto.id], authorType: "agent" } as never);
    await expectCode(media.remove(user, dto.id), "CONFLICT");
    expect(await MediaFileModel.findByPk(dto.id)).not.toBeNull();
  });

  it("concurrent PUTs to one slot: the DB claim lets exactly one write; a failed write frees the slot", async () => {
    const slot = await media.createUploadSlot(agent, { projectId: mine, name: "race.png", mimeType: "image/png" });
    const results = await Promise.allSettled([
      media.receiveUpload(agent, slot.mediaId, bytes(5000, 100)),
      media.receiveUpload(agent, slot.mediaId, bytes(6000, 100)),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toMatchObject({ code: "CONFLICT" });
    const row = (await MediaFileModel.findByPk(slot.mediaId))!;
    expect(row.status).toBe("ready");
    expect(await storage.stat(row.storagePath!)).toEqual({ size: row.size });

    // A write that fails (too large) puts the slot back to pending; the next PUT gets a fresh path.
    const retry = await media.createUploadSlot(agent, { projectId: mine, name: "retry.png", mimeType: "image/png" });
    const prev = process.env.MEDIA_MAX_IMAGE_MB;
    process.env.MEDIA_MAX_IMAGE_MB = String(1 / 1024); // 1 KiB
    try {
      await expectCode(media.receiveUpload(agent, retry.mediaId, bytes(4096)), "VALIDATION");
    } finally {
      if (prev === undefined) delete process.env.MEDIA_MAX_IMAGE_MB;
      else process.env.MEDIA_MAX_IMAGE_MB = prev;
    }
    expect((await MediaFileModel.findByPk(retry.mediaId))!.status).toBe("pending");
    const done = await media.receiveUpload(agent, retry.mediaId, bytes(500));
    expect(done).toMatchObject({ status: "ready", size: 500 });
  });

  describe("router", () => {
    let server: Server;
    let base: string;
    const actors: Record<string, Actor> = {};
    beforeAll(async () => {
      actors["user-token"] = user;
      actors["agent-token"] = agent;
      const app = express();
      app.use(
        createMediaRouter({
          resolveActor: async (req) => actors[(req.headers.authorization ?? "").replace(/^Bearer /, "")] ?? null,
          media: () => media,
          storage: () => storage,
        }),
      );
      server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => { await new Promise((r) => server.close(r)); });

    it("PUT upload slot, then GET with Range → 206; 401 without actor", async () => {
      const slot = await media.createUploadSlot(agent, { projectId: mine, name: "pic.jpg", mimeType: "image/jpeg" });
      const data = Buffer.from("abcdefghijklmnopqrstuvwxyz");

      const anon = await fetch(base + slot.uploadUrl, { method: "PUT", body: data, headers: { "content-type": "image/jpeg" } });
      expect(anon.status).toBe(401);

      const put = await fetch(base + slot.uploadUrl, {
        method: "PUT",
        body: data,
        headers: { authorization: "Bearer agent-token", "content-type": "image/jpeg" },
      });
      expect(put.status).toBe(200);
      const dto = await put.json();
      expect(dto).toMatchObject({ id: slot.mediaId, status: "ready", size: data.length, url: `/media/${slot.mediaId}` });

      const again = await fetch(base + slot.uploadUrl, {
        method: "PUT",
        body: data,
        headers: { authorization: "Bearer agent-token", "content-type": "image/jpeg" },
      });
      expect(again.status).toBe(409);

      expect((await fetch(`${base}/media/${slot.mediaId}`)).status).toBe(401);

      const full = await fetch(`${base}/media/${slot.mediaId}`, { headers: { authorization: "Bearer user-token" } });
      expect(full.status).toBe(200);
      expect(full.headers.get("content-type")).toBe("image/jpeg");
      expect(full.headers.get("content-length")).toBe(String(data.length));
      expect(full.headers.get("cache-control")).toMatch(/^private/);
      const etag = full.headers.get("etag")!;
      expect(etag).toBeTruthy();
      expect(Buffer.from(await full.arrayBuffer())).toEqual(data);

      const ranged = await fetch(`${base}/media/${slot.mediaId}`, { headers: { authorization: "Bearer user-token", range: "bytes=2-5" } });
      expect(ranged.status).toBe(206);
      expect(ranged.headers.get("content-range")).toBe(`bytes 2-5/${data.length}`);
      expect(ranged.headers.get("content-length")).toBe("4");
      expect(await ranged.text()).toBe("cdef");

      const suffix = await fetch(`${base}/media/${slot.mediaId}`, { headers: { authorization: "Bearer user-token", range: "bytes=-3" } });
      expect(suffix.status).toBe(206);
      expect(await suffix.text()).toBe("xyz");

      const bad = await fetch(`${base}/media/${slot.mediaId}`, { headers: { authorization: "Bearer user-token", range: "bytes=100-" } });
      expect(bad.status).toBe(416);
      await bad.arrayBuffer();

      const cached = await fetch(`${base}/media/${slot.mediaId}`, { headers: { authorization: "Bearer user-token", "if-none-match": etag } });
      expect(cached.status).toBe(304);
    });

    it("serves an SVG sandboxed, so scripts in it never run on our origin", async () => {
      const dto = await media.upload(user, { projectId: mine, name: "logo.svg", mimeType: "image/svg+xml", body: bytes(64) });
      expect(dto).toMatchObject({ kind: "image", mimeType: "image/svg+xml" });
      const res = await fetch(`${base}/media/${dto.id}`, { headers: { authorization: "Bearer user-token" } });
      expect(res.headers.get("content-type")).toBe("image/svg+xml");
      expect(res.headers.get("content-security-policy")).toMatch(/^sandbox; default-src 'none'/);
      await res.arrayBuffer();
      await media.remove(user, dto.id);
    });

    it("maps errors: 404, 403, 400, 413", async () => {
      const auth = { authorization: "Bearer user-token" };
      expect((await fetch(`${base}/media/999999`, { headers: auth })).status).toBe(404);
      const theirs = await media.upload(stranger, { projectId: foreign, name: "t.png", mimeType: "image/png", body: bytes(10) });
      expect((await fetch(`${base}/media/${theirs.id}`, { headers: auth })).status).toBe(403);

      const badMime = await fetch(`${base}/api/media/upload?projectId=${mine}&name=a.txt`, {
        method: "POST",
        body: "hi",
        headers: { ...auth, "content-type": "text/plain" },
      });
      expect(badMime.status).toBe(400);
      expect((await badMime.json()).error).toBe("VALIDATION");

      const prev = process.env.MEDIA_MAX_IMAGE_MB;
      process.env.MEDIA_MAX_IMAGE_MB = String(1 / 1024); // 1 KiB
      try {
        const tooBig = await fetch(`${base}/api/media/upload?projectId=${mine}&name=big.png`, {
          method: "POST",
          body: Buffer.alloc(4096, 1),
          headers: { ...auth, "content-type": "image/png" },
        });
        expect(tooBig.status).toBe(413);
        await tooBig.arrayBuffer();
      } finally {
        if (prev === undefined) delete process.env.MEDIA_MAX_IMAGE_MB;
        else process.env.MEDIA_MAX_IMAGE_MB = prev;
      }

      const ok = await fetch(`${base}/api/media/upload?projectId=${mine}&name=ok.png`, {
        method: "POST",
        body: Buffer.alloc(100, 1),
        headers: { ...auth, "content-type": "image/png" },
      });
      expect(ok.status).toBe(201);
      expect(await ok.json()).toMatchObject({ source: "user", size: 100, kind: "image" });
    });
  });
});
