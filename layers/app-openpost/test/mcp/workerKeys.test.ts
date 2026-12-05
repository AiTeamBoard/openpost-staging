import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../db.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { createWorkerKeys, hashWorkerKey, LAST_SEEN_RESOLUTION_MS } from "../../services/workerKeys.js";
import type { AgentActor, UserActor } from "../../services/workflow/contracts.js";

describe("worker keys", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  const keys = createWorkerKeys();
  let ownerId: number;
  let otherId: number;
  let owner: UserActor;
  let p1: string;
  let p2: string;
  let foreignProject: string;

  beforeAll(async () => {
    db = await createTestDb();
    ownerId = await db.fixtures.user();
    otherId = await db.fixtures.user();
    owner = { type: "user", userId: ownerId, isAdmin: false };
    p1 = (await db.fixtures.project(ownerId)).id;
    p2 = (await db.fixtures.project(ownerId)).id;
    foreignProject = (await db.fixtures.project(otherId)).id;
  });
  afterAll(async () => {
    await db.close();
  });

  it("issues opw_ keys and stores only the hash and a prefix", async () => {
    const { workerId, key } = await keys.issue(owner, { name: "bot", allowedProjectIds: [p1] });
    expect(key).toMatch(/^opw_[A-Za-z0-9_-]{43}$/);
    const row = await AgentWorkerModel.findByPk(workerId);
    expect(row!.keyHash).toBe(hashWorkerKey(key));
    expect(row!.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.keyPrefix).toBe(key.slice(0, 12));
    expect(row!.ownerId).toBe(ownerId);
    // The plaintext key is nowhere in the stored row.
    expect(JSON.stringify(row!.toJSON())).not.toContain(key);
    const [raw] = (await db.sequelize.query("SELECT * FROM agent_workers WHERE id = ?", { replacements: [workerId] })) as [unknown[], unknown];
    expect(JSON.stringify(raw)).not.toContain(key);
  });

  it("resolves an active key to its AgentActor; unknown and malformed keys to null", async () => {
    const { workerId, key } = await keys.issue(owner, { name: "bot", allowedProjectIds: [p1] });
    expect(await keys.resolve(key)).toEqual({ type: "agent", workerId, ownerId, allowedProjectIds: [p1] });
    expect(await keys.resolve(`opw_${"A".repeat(43)}`)).toBeNull();
    expect(await keys.resolve("opw_short")).toBeNull();
    expect(await keys.resolve(hashWorkerKey(key))).toBeNull();
    expect(await keys.resolve("")).toBeNull();
  });

  it("pause stops the key, active resumes it; revoke is final", async () => {
    const { workerId, key } = await keys.issue(owner, { name: "bot" });
    await keys.setStatus(owner, workerId, "paused");
    expect(await keys.resolve(key)).toBeNull();
    await keys.setStatus(owner, workerId, "active");
    expect(await keys.resolve(key)).not.toBeNull();
    await keys.setStatus(owner, workerId, "revoked");
    expect(await keys.resolve(key)).toBeNull();
    await expect(keys.setStatus(owner, workerId, "active")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(keys.rotate(owner, workerId)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rotate replaces the key at once", async () => {
    const { workerId, key } = await keys.issue(owner, { name: "bot" });
    const { key: next } = await keys.rotate(owner, workerId);
    expect(next).not.toBe(key);
    expect(await keys.resolve(key)).toBeNull();
    expect((await keys.resolve(next))?.workerId).toBe(workerId);
  });

  it("another user cannot manage the worker; an admin can", async () => {
    const { workerId } = await keys.issue(owner, { name: "bot" });
    const stranger: UserActor = { type: "user", userId: otherId, isAdmin: false };
    await expect(keys.setStatus(stranger, workerId, "revoked")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(keys.rotate(stranger, workerId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await keys.setStatus({ type: "user", userId: otherId, isAdmin: true }, workerId, "paused");
    expect((await AgentWorkerModel.findByPk(workerId))!.status).toBe("paused");
  });

  it("a user may restrict a key only to own projects", async () => {
    await expect(keys.issue(owner, { name: "x", allowedProjectIds: [foreignProject] })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("touches lastSeenAt at most once a minute", async () => {
    const { workerId, key } = await keys.issue(owner, { name: "bot" });
    await keys.resolve(key);
    const first = (await AgentWorkerModel.findByPk(workerId))!.lastSeenAt!;
    expect(first).toBeInstanceOf(Date);
    await keys.resolve(key);
    expect((await AgentWorkerModel.findByPk(workerId))!.lastSeenAt!.getTime()).toBe(first.getTime());
    await AgentWorkerModel.update({ lastSeenAt: new Date(Date.now() - LAST_SEEN_RESOLUTION_MS - 1000) }, { where: { id: workerId } });
    await keys.resolve(key);
    expect((await AgentWorkerModel.findByPk(workerId))!.lastSeenAt!.getTime()).toBeGreaterThan(first.getTime() - 1);
    expect(Date.now() - (await AgentWorkerModel.findByPk(workerId))!.lastSeenAt!.getTime()).toBeLessThan(5000);
  });

  describe("an agent issuing keys", () => {
    it("issues for its own owner; a restricted agent only for a subset of its projects", async () => {
      const restricted: AgentActor = { type: "agent", workerId: "1", ownerId, allowedProjectIds: [p1] };
      const inherited = await keys.issue(restricted, { name: "helper" });
      expect((await keys.resolve(inherited.key))!.allowedProjectIds).toEqual([p1]); // never "all"
      expect((await AgentWorkerModel.findByPk(inherited.workerId))!.ownerId).toBe(ownerId);
      await expect(keys.issue(restricted, { name: "h", allowedProjectIds: [p1, p2] })).rejects.toMatchObject({ code: "FORBIDDEN" });

      const unrestricted: AgentActor = { type: "agent", workerId: "1", ownerId, allowedProjectIds: [] };
      const all = await keys.issue(unrestricted, { name: "h" });
      expect((await keys.resolve(all.key))!.allowedProjectIds).toEqual([]);
      await expect(keys.issue(unrestricted, { name: "h", allowedProjectIds: [foreignProject] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("an ownerless agent cannot issue", async () => {
      await expect(keys.issue({ type: "agent", workerId: "1", ownerId: null, allowedProjectIds: [] }, { name: "h" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
  });
});
