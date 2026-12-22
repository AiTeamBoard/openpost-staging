import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ConsultThreadModel } from "../../models/Consult.js";
import { ProjectNoteModel } from "../../models/ProjectNote.js";
import { PublicationModel } from "../../models/Publication.js";
import { createLiveRouter, LIVE_PATH, LIVE_STATUS_PATH } from "../../routes/live.js";
import { createProjectAccess } from "../workflow/access.js";
import type { Actor } from "../workflow/contracts.js";
import { createLiveBus, type LiveBatch } from "./bus.js";
import { installLiveHooks } from "./modelHooks.js";

const db = await createTestDb();
const bus = createLiveBus({ coalesceMs: 5 });
let batches: LiveBatch[] = [];
let uninstall: () => void;
let clock = 0;

beforeAll(() => {
  uninstall = installLiveHooks({ bus, now: () => clock });
  bus.subscribe((b) => batches.push(b));
});
afterAll(async () => {
  uninstall();
  await db.close();
});
beforeEach(() => {
  batches = [];
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait until the bus goes quiet: hooks resolve the project with a DB query, slower under load. */
async function settle() {
  let seen = -1;
  while (seen !== batches.length) {
    seen = batches.length;
    await sleep(100);
  }
}

describe("live model hooks", () => {
  it("publishes project-scoped changes, resolving the project through the publication", async () => {
    const owner = await db.fixtures.user();
    const project = await db.fixtures.project(owner);
    const pub = await PublicationModel.create({ projectId: project.id, name: "Hello" } as never);
    await settle();
    expect(batches.flatMap((b) => b.entities)).toEqual(expect.arrayContaining(["project", "publication"]));
    expect(batches.flatMap((b) => b.projectIds)).toContain(String(project.id));

    batches = [];
    await PublicationModel.update({ name: "Bye" } as never, { where: { id: pub.id } });
    await settle();
    expect(batches).toEqual([{ entities: ["publication"], projectIds: [String(project.id)] }]);
  });

  it("a conversation and a note reach their project's tabs; a conversation heartbeat is throttled", async () => {
    const owner = await db.fixtures.user();
    const project = await db.fixtures.project(owner);
    await settle();
    batches = [];
    await ProjectNoteModel.create({ projectId: project.id, path: "chatgpt/plan.md", currentNumber: 1, size: 1 } as never);
    await settle();
    expect(batches.flatMap((b) => b.entities)).toContain("note");
    expect(batches.flatMap((b) => b.projectIds)).toEqual([String(project.id)]);

    const thread = await ConsultThreadModel.create({ projectId: project.id, title: "q", lastActivityAt: new Date() } as never);
    await settle();
    batches = [];
    await thread.update({ lastSeq: 1, lastFrom: "chatgpt", lastActivityAt: new Date() });
    await settle();
    expect(batches).toEqual([{ entities: ["consult"], projectIds: [String(project.id)] }]);

    batches = [];
    clock += 60_000;
    await thread.update({ leaseUntil: new Date(Date.now() + 1000) });
    await thread.update({ leaseUntil: new Date(Date.now() + 2000) });
    await settle();
    expect(batches.flatMap((b) => b.entities)).toEqual(["consult"]);
  });

  it("waits for commit and drops rolled-back writes", async () => {
    const owner = await db.fixtures.user();
    const project = await db.fixtures.project(owner);
    await settle();
    batches = [];
    await db.sequelize
      .transaction(async (t) => {
        await PublicationModel.create({ projectId: project.id, name: "x" } as never, { transaction: t });
        throw new Error("rollback");
      })
      .catch(() => undefined);
    await settle();
    expect(batches).toEqual([]);
  });

  it("throttles heartbeat-only updates", async () => {
    const w = await AgentWorkerModel.create({ ownerId: null, name: "bot", keyPrefix: "opw_t", keyHash: randomUUID() } as never);
    await settle();
    batches = [];
    await w.update({ lastSeenAt: new Date() });
    await w.update({ lastSeenAt: new Date(Date.now() + 1000) });
    await settle();
    expect(batches).toEqual([{ entities: ["worker"], projectIds: [null] }]);
    batches = [];
    clock += 60_000;
    await w.update({ lastSeenAt: new Date(Date.now() + 2000) }); // throttle window passed
    await settle();
    expect(batches).toEqual([{ entities: ["worker"], projectIds: [null] }]);
    batches = [];
    await w.update({ name: "renamed" }); // a real change is never throttled
    await settle();
    expect(batches).toEqual([{ entities: ["worker"], projectIds: [null] }]);
  });
});

describe("GET /graphql/live", () => {
  it("streams only the user's projects and rejects anonymous callers", async () => {
    const owner = await db.fixtures.user();
    const other = await db.fixtures.user();
    const mine = await db.fixtures.project(owner);
    const theirs = await db.fixtures.project(other);
    await settle();

    const app = express();
    app.use(
      createLiveRouter({
        resolveActor: async (req) => (req.headers["x-user"] ? ({ type: "user", userId: Number(req.headers["x-user"]), isAdmin: false } as Actor) : null),
        access: () => createProjectAccess(),
        bus: () => bus,
        version: "v-test",
      }),
    );
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await fetch(base + LIVE_PATH)).status).toBe(401);
      expect(await (await fetch(base + LIVE_STATUS_PATH)).json()).toEqual({ version: "v-test", authenticated: false });
      expect(await (await fetch(base + LIVE_STATUS_PATH, { headers: { "x-user": String(owner) } })).json()).toEqual({
        version: "v-test",
        authenticated: true,
      });

      const ctrl = new AbortController();
      const res = await fetch(base + LIVE_PATH, { headers: { "x-user": String(owner) }, signal: ctrl.signal });
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const readUntil = async (needle: string) => {
        while (!text.includes(needle)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
        }
      };
      await readUntil("event: ready");
      expect(text).toContain('data: {"version":"v-test"}');

      await PublicationModel.create({ projectId: theirs.id, name: "secret" } as never);
      await settle();
      await PublicationModel.create({ projectId: mine.id, name: "mine" } as never);
      await readUntil("event: changes");
      await settle();
      ctrl.abort();

      const events = text.split("\n\n").filter((e) => e.startsWith("event: changes"));
      expect(events).toHaveLength(1);
      expect(JSON.parse(events[0].split("data: ")[1])).toEqual({ entities: ["publication"], projectIds: [String(mine.id)] });
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });
});
