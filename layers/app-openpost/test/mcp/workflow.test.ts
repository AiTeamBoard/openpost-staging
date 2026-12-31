import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Readable } from "node:stream";
import express from "express";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { createTestDb } from "../db.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AccountModel } from "../../models/Account.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { RubricModel } from "../../models/Rubric.js";
import { ADMIN_KEY_CALLER, callerOfAgent } from "../../mcp/access.js";
import { OPENPOST_MCP_TOOLS } from "../../mcp/index.js";
import { OWNER_TOOL_NAMES } from "../../mcp/tools/owner.js";
import { WORKFLOW_GUIDE } from "../../mcp/tools/overview.js";
import { createMediaRouter } from "../../routes/media.js";
import { resolveActorFromRequest } from "../../services/actorFromRequest.js";
import { createLocalDiskStorage } from "../../services/media/LocalDiskStorage.js";
import { createMediaService } from "../../services/media/MediaServiceImpl.js";
import { getServices, resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type {
  AgentActor,
  MediaDTO,
  PublicationDTO,
  RevisionDTO,
  TaskContext,
  TaskDTO,
  UploadSlot,
  UserActor,
  VariantDTO,
  WorkflowService,
} from "../../services/workflow/contracts.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

/** Methods only a human may call; no MCP tool may reach them. */
const HUMAN_ONLY = [
  "approve",
  "requestChanges",
  "reject",
  "revokeApproval",
  "answerQuestion",
] as const;

describe("OpenPost MCP workflow tools: the agent flow", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let mediaRoot: string;
  let http: Server;
  let baseUrl: string;
  let server: McpServer;
  /** The real service; the test (as the human) calls it directly. */
  let workflow: WorkflowService;
  /** What the tools get: the real service, but human-only methods are recorded and refused. */
  const humanOnlyCalls: string[] = [];

  let user: UserActor;
  let agentKey: string;
  let agentActor: AgentActor;
  let agent: IMcpCaller;
  let projectId: string;
  let vkId: string;
  let tgId: string;
  let topicId: string;

  // flow state, shared by the ordered tests below
  let publication: PublicationDTO;
  let vk: VariantDTO;
  let tg: VariantDTO;
  let coverId: string;

  async function putBytes(uploadUrl: string, body: Buffer, contentType: string, key = agentKey) {
    const res = await fetch(baseUrl + uploadUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": contentType },
      body: new Uint8Array(body),
    });
    return { status: res.status, json: (await res.json()) as MediaDTO };
  }

  beforeAll(async () => {
    db = await createTestDb();
    mediaRoot = await mkdtemp(path.join(os.tmpdir(), "op-mcp-media-"));
    resetServices();
    const access = createProjectAccess();
    const storage = createLocalDiskStorage(mediaRoot);
    workflow = createWorkflowService({ access });
    const guarded = new Proxy(workflow, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && (HUMAN_ONLY as readonly string[]).includes(prop)) {
          return async () => {
            humanOnlyCalls.push(prop);
            throw new Error(`MCP tool reached human-only workflow.${prop}`);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const workerKeys = createWorkerKeys();
    setServices({
      access,
      workflow: guarded,
      storage,
      media: createMediaService({ storage, access }),
      workerKeys,
      scheduler: fakeScheduler(),
    });
    server = serverWithTools();

    const app = express();
    app.use(createMediaRouter({ resolveActor: resolveActorFromRequest, media: () => getServices().media, storage: () => storage }));
    http = app.listen(0);
    await new Promise<void>((resolve) => http.once("listening", () => resolve()));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

    const ownerId = await db.fixtures.user();
    user = { type: "user", userId: ownerId, isAdmin: false };
    projectId = String((await db.fixtures.project(ownerId, { name: "Coffee", agentPrompt: "Friendly tone" } as never)).id);
    vkId = String(
      (await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {}, url: "https://vk.com/coffee" })).id,
    );
    tgId = String((await AccountModel.create({ projectId, name: "Telegram", socialNetwork: "telegram", category: "social", credentials: {} })).id);
    topicId = String((await RubricModel.create({ projectId, name: "Announcement", prompt: "Announce it", formats: ["text", "image"] })).id);

    agentKey = (await workerKeys.issue(user, { name: "writer" })).key;
    agentActor = (await workerKeys.resolve(agentKey))!;
    agent = callerOfAgent(agentActor);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => http.close(() => resolve()));
    await db.close();
    await rm(mediaRoot, { recursive: true, force: true });
    resetServices();
  });

  it("keeps verdicts for an owner's delegate only and guides the agent", async () => {
    // Verdict tools exist only in the owner's set (owner.test.ts checks who sees it).
    const names = OPENPOST_MCP_TOOLS.map((tool) => tool.name).filter((name) => !OWNER_TOOL_NAMES.has(name));
    expect(names.filter((name) => /approv|reject|revoke|requestchanges/i.test(name))).toEqual([]);
    for (const name of [
      "openpost.tasks.claim",
      "openpost.tasks.heartbeat",
      "openpost.tasks.get",
      "openpost.tasks.list",
      "openpost.tasks.create",
      "openpost.tasks.complete",
      "openpost.tasks.fail",
      "openpost.tasks.release",
      "openpost.content.publications.create",
      "openpost.content.publications.get",
      "openpost.content.variants.add",
      "openpost.content.variants.upsert",
      "openpost.content.variants.history",
      "openpost.content.media.uploadSlot",
      "openpost.content.media.attach",
      "openpost.content.media.detach",
      "openpost.content.media.get",
      "openpost.content.media.list",
      "openpost.review.submit",
      "openpost.review.feedback",
      "openpost.publish.done",
      "openpost.publish.scheduled",
      "openpost.publish.failed",
      "openpost.publish.manual",
      "openpost.overview.publications.list",
      "openpost.overview.variants.list",
      "openpost.help.workflow",
    ]) {
      expect(names).toContain(name);
    }
    const slot = OPENPOST_MCP_TOOLS.find((tool) => tool.name === "openpost.content.media.uploadSlot")!;
    expect(slot.description).toMatch(/PUT/);
    expect(slot.description).toMatch(/Authorization: Bearer/);
    expect(slot.description).toMatch(/NOT sent in JSON/);

    const help = (await call(server, agent, "openpost.help.workflow")) as { format: string; guide: string };
    expect(help.format).toBe("markdown");
    expect(help.guide).toBe(WORKFLOW_GUIDE);
    for (const word of ["pending_review", "changes_requested", "generate", "revise", "publish", "heartbeat", "human-only", "uploadSlot", "PUT"]) {
      expect(help.guide).toContain(word);
    }
  });

  it("claim returns null when the queue is empty; the admin key cannot claim", async () => {
    expect(await call(server, agent, "openpost.tasks.claim")).toBeNull();
    expect((await callError(server, ADMIN_KEY_CALLER, "openpost.tasks.claim")).status).toBe(403);
  });

  it("generate: claim → upload via slot → publications.create with the prototype → complete", async () => {
    // The agent sets up an audience; VK takes its language, the context gives it per account.
    const audience = (await call(server, agent, "openpost.audiences.create", {
      projectId,
      name: "Coffee lovers",
      description: "Regulars of the café",
      language: "EN",
    })) as { id: string; language: string; accountIds: string[] };
    expect(audience).toMatchObject({ language: "en", accountIds: [] });
    expect(await call(server, agent, "openpost.accounts.update", { id: vkId, audienceId: audience.id })).toMatchObject({
      audienceId: audience.id,
      language: "en",
    });
    expect((await callError(server, agent, "openpost.accounts.update", { id: tgId, language: "de" })).status).toBe(400);

    const task = await workflow.createTask(user, {
      projectId,
      type: "generate",
      title: "Winter menu",
      instructions: "Announce the winter menu",
      accountIds: [vkId, tgId],
      topicId,
    });

    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["generate"] })) as TaskContext;
    expect(ctx.task).toMatchObject({ id: task.id, type: "generate", status: "claimed", workerId: agentActor.workerId });
    expect(ctx.project.agentPrompt).toBe("Friendly tone");
    expect(ctx.topic?.id).toBe(topicId);
    // Two platforms: the task starts with the first, the prototype.
    expect(ctx.accounts.map((a) => a.id)).toEqual([vkId]);
    expect(ctx.accounts[0]).toMatchObject({ audience: { id: audience.id, name: "Coffee lovers", description: "Regulars of the café" }, language: "en" });

    const beat = (await call(server, agent, "openpost.tasks.heartbeat", { taskId: task.id })) as { lockedUntil: string };
    expect(new Date(beat.lockedUntil).getTime()).toBeGreaterThan(Date.now());

    const png = Buffer.from("89504e470d0a1a0a-fake-png", "utf8");
    const slot = (await call(server, agent, "openpost.content.media.uploadSlot", {
      projectId,
      name: "cover.png",
      mimeType: "image/png",
      size: png.length,
      generationPrompt: "a cup of cocoa",
    })) as UploadSlot & { headers: Record<string, string> };
    expect(slot).toMatchObject({ method: "PUT", uploadUrl: `/api/agent/v1/uploads/${slot.mediaId}` });
    expect(slot.headers["Content-Type"]).toBe("image/png");
    expect(((await call(server, agent, "openpost.content.media.get", { mediaId: slot.mediaId })) as MediaDTO).status).toBe("pending");

    const put = await putBytes(slot.uploadUrl, png, "image/png");
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ id: slot.mediaId, status: "ready", size: png.length, source: "agent" });
    coverId = slot.mediaId;
    const library = (await call(server, agent, "openpost.content.media.list", { projectId })) as { items: MediaDTO[] };
    expect(library.items.map((m) => m.id)).toEqual([coverId]);

    publication = (await call(server, agent, "openpost.content.publications.create", {
      taskId: task.id,
      name: "Winter menu",
      variants: [
        { accountId: vkId, content: "VK: winter menu is here!", mediaIds: [coverId], note: "long form" },
      ],
    })) as PublicationDTO;
    // The second platform can't come from the agent before an approval.
    await callError(server, agent, "openpost.content.variants.add", { publicationId: publication.id, accountId: tgId, content: "TG" });
    await workflow.addVariant(user, publication.id, tgId, { content: "TG: winter menu" });
    publication = await workflow.getPublication(user, publication.id);
    expect(publication).toMatchObject({ projectId, topicId, name: "Winter menu" });
    expect(publication.variants).toHaveLength(2);
    vk = publication.variants.find((v) => v.accountId === vkId)!;
    tg = publication.variants.find((v) => v.accountId === tgId)!;
    expect(vk).toMatchObject({ status: "pending_review", mediaIds: [coverId], currentRevisionNumber: 1 });
    expect(tg.status).toBe("pending_review");

    const done = (await call(server, agent, "openpost.tasks.complete", { taskId: task.id, result: { publicationId: publication.id } })) as TaskDTO;
    expect(done).toMatchObject({ status: "done", publicationId: publication.id, result: { publicationId: publication.id } });

    const got = (await call(server, agent, "openpost.content.publications.get", { publicationId: publication.id })) as PublicationDTO;
    expect(got.variants.map((v) => v.status)).toEqual(["pending_review", "pending_review"]);
  });

  it("the human approves VK and asks for changes on Telegram; the agent cannot", async () => {
    vk = await workflow.approve(user, vk.id, vk.currentRevisionId!);
    tg = await workflow.requestChanges(user, tg.id, "Make it shorter and add the cover");
    expect(vk.status).toBe("approved");
    expect(tg.status).toBe("changes_requested");
    // The service refuses an agent even if something tried.
    await expect(workflow.approve(agentActor as never, tg.id, tg.currentRevisionId!)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const review = (await call(server, agent, "openpost.overview.publications.list", { status: ["changes_requested"] })) as {
      items: Array<PublicationDTO & { matchingVariantIds: string[] }>;
      total: number;
    };
    expect(review.total).toBe(1);
    expect(review.items[0]).toMatchObject({ id: publication.id, matchingVariantIds: [tg.id] });
    expect(review.items[0].variants).toHaveLength(2);
  });

  it("revise: claim → feedback → media.attach → variants.upsert with submit", async () => {
    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["revise"] })) as TaskContext;
    expect(ctx.task).toMatchObject({ type: "revise", variantId: tg.id });
    expect(ctx.lastFeedback).toBe("Make it shorter and add the cover");
    expect(ctx.variant?.status).toBe("generating");
    expect(ctx.currentRevision?.content).toBe("TG: winter menu");

    const note = (await call(server, agent, "openpost.review.feedback", { variantId: tg.id, comment: "Using the VK cover" })) as {
      action: string;
    };
    expect(note.action).toBe("commented");

    const attached = (await call(server, agent, "openpost.content.media.attach", {
      variantId: tg.id,
      taskId: ctx.task.id,
      mediaIds: [coverId],
    })) as { revision: RevisionDTO; variant: VariantDTO | null };
    expect(attached.revision).toMatchObject({ number: 2, content: "TG: winter menu", mediaIds: [coverId] });
    expect(attached.variant).toBeNull();

    const detached = (await call(server, agent, "openpost.content.media.detach", { variantId: tg.id, taskId: ctx.task.id, mediaIds: [coverId] })) as {
      revision: RevisionDTO;
    };
    expect(detached.revision).toMatchObject({ number: 3, mediaIds: [] });
    expect((await callError(server, agent, "openpost.content.media.detach", { variantId: tg.id, mediaIds: [coverId] })).status).toBe(400);
    await call(server, agent, "openpost.content.media.attach", { variantId: tg.id, taskId: ctx.task.id, mediaIds: [coverId] });

    const upserted = (await call(server, agent, "openpost.content.variants.upsert", {
      variantId: tg.id,
      taskId: ctx.task.id,
      content: "Winter menu ☕",
      note: "Shorter, with the cover",
      submit: true,
    })) as { revision: RevisionDTO; variant: VariantDTO };
    expect(upserted.revision).toMatchObject({ number: 5, content: "Winter menu ☕", mediaIds: [coverId], authorType: "agent" });
    expect(upserted.variant).toMatchObject({ status: "pending_review", currentRevisionNumber: 5, openTaskId: null });

    const reviseTask = (await call(server, agent, "openpost.tasks.get", { taskId: ctx.task.id })) as TaskContext;
    expect(reviseTask.task.status).toBe("done");

    const history = (await call(server, agent, "openpost.content.variants.history", { variantId: tg.id })) as {
      revisions: RevisionDTO[];
      events: Array<{ action: string }>;
    };
    expect(history.revisions.map((r) => r.number)).toEqual([1, 2, 3, 4, 5]);
    expect(history.events.map((e) => e.action)).toEqual(
      expect.arrayContaining(["created", "submitted", "changes_requested", "generation_started", "commented", "revision_added"]),
    );
    expect(history.events.at(-1)?.action).toBe("submitted");
  });

  it("publish: claim → publish.done with link and screenshot", async () => {
    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["publish"] })) as TaskContext;
    expect(ctx.task).toMatchObject({ type: "publish", variantId: vk.id });
    expect(ctx.variant?.status).toBe("publishing");
    expect(ctx.accounts[0]).toMatchObject({ id: vkId, url: "https://vk.com/coffee" });
    expect(ctx.currentRevision?.id).toBe(vk.approvedRevisionId);

    const slot = (await call(server, agent, "openpost.content.media.uploadSlot", { projectId, name: "shot.png", mimeType: "image/png" })) as UploadSlot;
    const shot = await getServices().media.receiveUpload(agentActor, slot.mediaId, Readable.from([Buffer.from("screenshot")]), "image/png");
    expect(shot.status).toBe("ready");

    expect(
      (await callError(server, agent, "openpost.publish.done", { variantId: vk.id, taskId: ctx.task.id, externalUrl: "javascript:alert(1)" })).status,
    ).toBe(400);

    const published = (await call(server, agent, "openpost.publish.done", {
      variantId: vk.id,
      taskId: ctx.task.id,
      externalUrl: "https://vk.com/wall-1_42",
      screenshotMediaId: shot.id,
      publishedAt: "2026-11-30T10:00:00.000Z",
    })) as VariantDTO;
    expect(published).toMatchObject({
      status: "published",
      externalUrl: "https://vk.com/wall-1_42",
      screenshotMediaId: shot.id,
      publishedAt: "2026-11-30T10:00:00.000Z",
    });
    const tasks = (await call(server, agent, "openpost.tasks.list", { mine: true, type: ["publish"] })) as { items: TaskDTO[] };
    expect(tasks.items.map((t) => t.status)).toEqual(["done"]);
  });

  it("publish failed with needsHuman", async () => {
    tg = await workflow.approve(user, tg.id, (await workflow.listRevisions(user, tg.id)).at(-1)!.id);
    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["publish"] })) as TaskContext;
    expect(ctx.task.variantId).toBe(tg.id);

    expect((await callError(server, agent, "openpost.publish.failed", { variantId: tg.id, taskId: ctx.task.id })).status).toBe(400);
    const failed = (await call(server, agent, "openpost.publish.failed", {
      variantId: tg.id,
      taskId: ctx.task.id,
      reason: "Telegram session expired",
      needsHuman: true,
    })) as VariantDTO;
    expect(failed).toMatchObject({ status: "failed", needsHuman: true, errorReason: "Telegram session expired" });

    const help = (await call(server, agent, "openpost.overview.variants.list", { needsHuman: true })) as { items: VariantDTO[]; total: number };
    expect(help.items.map((v) => v.id)).toEqual([tg.id]);
    // A second report on the closed task is refused.
    const again = await callError(server, agent, "openpost.publish.done", { variantId: tg.id, taskId: ctx.task.id, externalUrl: "https://t.me/x/1" });
    expect(again.status).toBe(409);
    expect(again.message).toMatch(/^(LEASE_LOST|INVALID_TRANSITION):/);
  });

  it("publish.scheduled → verify task → publish.done; a scheduled post is frozen for the agent", async () => {
    tg = await workflow.retryPublish(user, tg.id);
    const ctx = (await call(server, agent, "openpost.tasks.claim", { types: ["publish"] })) as TaskContext;
    expect(ctx.task.variantId).toBe(tg.id);
    const scheduledFor = new Date(Date.now() - 1000).toISOString();
    expect((await callError(server, agent, "openpost.publish.scheduled", { variantId: tg.id, taskId: ctx.task.id })).status).toBe(400);
    const scheduled = (await call(server, agent, "openpost.publish.scheduled", {
      variantId: tg.id,
      taskId: ctx.task.id,
      scheduledFor,
      externalUrl: "https://t.me/coffee/77",
      note: "Telegram: отложенная отправка",
    })) as VariantDTO;
    expect(scheduled).toMatchObject({ status: "scheduled", platformScheduledAt: scheduledFor, publishMode: "agent" });

    const frozen = await callError(server, agent, "openpost.content.variants.upsert", { variantId: tg.id, content: "правка" });
    expect(frozen.status).toBe(409);
    expect(frozen.message).toMatch(/^CONFLICT: .*ask the human/);

    const verify = (await call(server, agent, "openpost.tasks.claim", { types: ["verify"] })) as TaskContext;
    expect(verify.task).toMatchObject({ type: "verify", variantId: tg.id });
    expect(verify.variant?.status).toBe("scheduled");
    const done = (await call(server, agent, "openpost.publish.done", {
      variantId: tg.id,
      taskId: verify.task.id,
      externalUrl: "https://t.me/coffee/77",
    })) as VariantDTO;
    expect(done).toMatchObject({ status: "published", openTaskId: null });
  });

  it("agents can create tasks, release and fail them", async () => {
    const created = (await call(server, agent, "openpost.tasks.create", {
      projectId,
      type: "generate",
      title: "Idea: cocoa day",
      accountIds: [vkId],
      runAt: new Date(Date.now() - 1000).toISOString(),
    })) as TaskDTO;
    expect(created).toMatchObject({ status: "pending", type: "generate", accountIds: [vkId] });

    const first = (await call(server, agent, "openpost.tasks.claim", { projectId })) as TaskContext;
    expect(first.task.id).toBe(created.id);
    expect(((await call(server, agent, "openpost.tasks.release", { taskId: created.id })) as TaskDTO).status).toBe("pending");
    await call(server, agent, "openpost.tasks.claim", { projectId });
    const retried = (await call(server, agent, "openpost.tasks.fail", { taskId: created.id, error: "no ideas", retry: true })) as TaskDTO;
    expect(retried).toMatchObject({ status: "pending", lastError: "no ideas" });
    await call(server, agent, "openpost.tasks.claim", { projectId });
    expect(((await call(server, agent, "openpost.tasks.fail", { taskId: created.id, error: "still none" })) as TaskDTO).status).toBe("failed");
    expect((await callError(server, agent, "openpost.tasks.heartbeat", { taskId: created.id })).message).toMatch(/^LEASE_LOST:/);

    // variants.add on the existing publication: a duplicate account conflicts.
    const conflict = await callError(server, agent, "openpost.content.variants.add", { publicationId: publication.id, accountId: vkId, content: "x" });
    expect(conflict.status).toBe(409);
  });

  it("another owner's agent sees none of it", async () => {
    const otherOwner = await db.fixtures.user();
    const key = (await getServices().workerKeys.issue({ type: "user", userId: otherOwner, isAdmin: false }, { name: "x" })).key;
    const stranger = callerOfAgent((await getServices().workerKeys.resolve(key))!);
    expect((await callError(server, stranger, "openpost.content.publications.get", { publicationId: publication.id })).status).toBe(404);
    expect((await callError(server, stranger, "openpost.content.variants.upsert", { variantId: tg.id, content: "hijack" })).status).toBe(404);
    expect((await callError(server, stranger, "openpost.content.media.uploadSlot", { projectId, name: "a.png", mimeType: "image/png" })).status).toBe(404);
    expect(await call(server, stranger, "openpost.tasks.claim")).toBeNull();
    expect(((await call(server, stranger, "openpost.overview.variants.list")) as { total: number }).total).toBe(0);
    // Their key cannot PUT into our slot either.
    const slot = (await call(server, agent, "openpost.content.media.uploadSlot", { projectId, name: "b.png", mimeType: "image/png" })) as UploadSlot;
    expect((await putBytes(slot.uploadUrl, Buffer.from("x"), "image/png", key)).status).toBe(404);
  });

  it("no tool, called with anything, reaches a human-only workflow method", async () => {
    const fresh = await workflow.createPublication(user, {
      projectId,
      name: "Probe",
      variants: [{ accountId: vkId, revision: { content: "probe" } }],
    });
    const variantId = fresh.variants[0].id;
    const revisionId = fresh.variants[0].currentRevisionId;
    const probes = [
      { variantId, expectedRevisionId: revisionId, revisionId, comment: "ok", redo: true, approve: true, status: "approved" },
      { id: variantId, variantId, action: "approve", decision: "approved", taskId: 1 },
    ];
    for (const tool of OPENPOST_MCP_TOOLS) {
      if (/\.(delete)$/.test(tool.name)) continue; // config CRUD (D), irrelevant here
      for (const params of probes) {
        await call(server, agent, tool.name, params).catch(() => undefined);
        await call(server, ADMIN_KEY_CALLER, tool.name, params).catch(() => undefined);
      }
    }
    expect(humanOnlyCalls).toEqual([]);
    const after = (await workflow.listVariants(user, { projectId, status: ["approved"] })).items.map((v) => v.id);
    expect(after).not.toContain(variantId);
  });

  it("an agent manages the project: adapt, cancel, retry — but not what carries a human's decision", async () => {
    const source = await workflow.createPublication(user, {
      projectId,
      name: "Adapt me",
      variants: [{ accountId: vkId, revision: { content: "Привет", mediaIds: [coverId] } }],
    });
    // An agent adapts only what a human has approved.
    await workflow.approve(user, source.variants[0].id, source.variants[0].currentRevisionId!);
    const input = { publicationId: source.id, variantId: source.variants[0].id, accountId: tgId };
    const preview = await call(server, agent, "openpost.content.variants.adaptPreview", input) as { version: string };
    expect(preview.version).toBeTruthy();
    expect((await callError(server, agent, "openpost.content.variants.adapt", {
      ...input, expectedPlanVersion: "stale", note: "короче",
    })).status).toBe(409);
    const adapted = (await call(server, agent, "openpost.content.variants.adapt", {
      variantId: source.variants[0].id,
      expectedPlanVersion: preview.version,
      accountId: tgId,
      translate: false,
      frame: "9:16",
      note: "короче",
    })) as { variant: VariantDTO; task: TaskDTO };
    expect(adapted.variant).toMatchObject({ status: "draft", content: "Привет", mediaIds: [coverId], accountId: tgId });
    expect(adapted.task).toMatchObject({ type: "revise", status: "pending", variantId: adapted.variant.id });
    expect(adapted.task.instructions).toContain("9:16");
    expect(adapted.task.instructions).toContain("короче");

    expect(await call(server, agent, "openpost.tasks.reassign", { taskId: adapted.task.id, workerId: agentActor.workerId })).toMatchObject({
      assignedWorkerId: agentActor.workerId,
    });
    expect(await call(server, agent, "openpost.tasks.cancel", { taskId: adapted.task.id })).toMatchObject({ status: "cancelled" });
    expect(await call(server, agent, "openpost.content.variants.cancel", { variantId: adapted.variant.id })).toMatchObject({
      status: "cancelled",
    });

    // The whole way: adapt → claim → rework → submit → waits for a human.
    const full = await workflow.createPublication(user, {
      projectId,
      name: "Adapt and submit",
      variants: [{ accountId: vkId, revision: { content: "Привет" } }],
    });
    await workflow.approve(user, full.variants[0].id, full.variants[0].currentRevisionId!);
    const second = (await call(server, agent, "openpost.content.variants.adapt", {
      variantId: full.variants[0].id,
      accountId: tgId,
      translate: false,
      note: "короче",
    })) as { variant: VariantDTO; task: TaskDTO };
    let claimed: TaskContext | null;
    do {
      claimed = (await call(server, agent, "openpost.tasks.claim", { projectId, types: ["revise"] })) as TaskContext | null;
    } while (claimed && claimed.task.id !== second.task.id);
    expect(claimed?.variant).toMatchObject({ id: second.variant.id, status: "generating" });
    await call(server, agent, "openpost.content.variants.upsert", {
      variantId: second.variant.id,
      taskId: second.task.id,
      content: "Ок",
      submit: true,
    });
    expect((await PostVariantModel.findByPk(second.variant.id))?.status).toBe("pending_review");
    expect((await AgentTaskModel.findByPk(second.task.id))?.status).toBe("done");

    const unschedule = await workflow.createTask(user, { projectId, type: "unschedule", title: "human revoked" });
    expect((await callError(server, agent, "openpost.tasks.cancel", { taskId: unschedule.id })).status).toBe(403);

    const row = (await PostVariantModel.findByPk(source.variants[0].id))!;
    await row.update({ status: "failed", needsHuman: true });
    expect((await callError(server, agent, "openpost.publish.retry", { variantId: row.id })).status).toBe(403);
    await row.update({ needsHuman: false });
    expect(await call(server, agent, "openpost.publish.retry", { variantId: row.id })).toMatchObject({ status: "publishing" });
  });

  it("publish.manual: agent and admin key mark approved/failed variants published; unapproved/cancelled refused", async () => {
    const createApproved = async (name: string) => {
      const pub = await workflow.createPublication(user, {
        projectId,
        name,
        variants: [{ accountId: vkId, revision: { content: name } }],
      });
      return workflow.approve(user, pub.variants[0].id, pub.variants[0].currentRevisionId!);
    };

    // failed (needsHuman: true) with screenshot and publishedAt
    const failedVar = await createApproved("Manual failed");
    await PostVariantModel.update({ status: "failed", needsHuman: true, errorReason: "Captcha" }, { where: { id: failedVar.id } });
    await AgentTaskModel.update({ status: "failed", lastError: "Captcha" }, { where: { id: failedVar.openTaskId! } });
    const slot = (await call(server, agent, "openpost.content.media.uploadSlot", {
      projectId,
      name: "manual-shot.png",
      mimeType: "image/png",
    })) as UploadSlot;
    const shot = await getServices().media.receiveUpload(agentActor, slot.mediaId, Readable.from([Buffer.from("manual-shot")]), "image/png");
    expect(
      (await callError(server, agent, "openpost.publish.manual", { variantId: failedVar.id, externalUrl: "javascript:alert(1)" })).status,
    ).toBe(400);
    const doneFailed = (await call(server, agent, "openpost.publish.manual", {
      variantId: failedVar.id,
      externalUrl: "https://vk.com/wall-1_manual_failed",
      screenshotMediaId: shot.id,
      publishedAt: "2026-12-01T12:00:00.000Z",
    })) as VariantDTO;
    expect(doneFailed).toMatchObject({
      status: "published",
      needsHuman: false,
      errorReason: null,
      externalUrl: "https://vk.com/wall-1_manual_failed",
      screenshotMediaId: shot.id,
      publishedAt: "2026-12-01T12:00:00.000Z",
    });
    const history = (await call(server, agent, "openpost.content.variants.history", { variantId: failedVar.id })) as {
      events: Array<{ action: string }>;
    };
    expect(history.events.at(-1)?.action).toBe("manual_published");

    // approved by agent cancels pending publish task
    const approvedVar = await createApproved("Manual approved");
    const doneApproved = (await call(server, agent, "openpost.publish.manual", {
      variantId: approvedVar.id,
      externalUrl: "https://vk.com/wall-1_manual_approved",
    })) as VariantDTO;
    expect(doneApproved).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall-1_manual_approved", openTaskId: null });
    expect((await AgentTaskModel.findByPk(approvedVar.openTaskId!))?.status).toBe("cancelled");

    // approved by admin key (system)
    const adminVar = await createApproved("Manual admin");
    const doneAdmin = (await call(server, ADMIN_KEY_CALLER, "openpost.publish.manual", {
      variantId: adminVar.id,
      externalUrl: "https://vk.com/wall-1_manual_admin",
    })) as VariantDTO;
    expect(doneAdmin).toMatchObject({ status: "published", externalUrl: "https://vk.com/wall-1_manual_admin" });

    // unapproved and cancelled refused with 409 INVALID_TRANSITION
    const unapproved = (await workflow.createPublication(user, {
      projectId,
      name: "Unapproved",
      variants: [{ accountId: vkId, revision: { content: "wait" } }],
    })).variants[0];
    const errPending = await callError(server, agent, "openpost.publish.manual", {
      variantId: unapproved.id,
      externalUrl: "https://vk.com/wall-1_no",
    });
    expect(errPending.status).toBe(409);
    expect(errPending.message).toMatch(/^INVALID_TRANSITION:/);

    await workflow.cancelVariant(user, unapproved.id);
    const errCancelled = await callError(server, agent, "openpost.publish.manual", {
      variantId: unapproved.id,
      externalUrl: "https://vk.com/wall-1_no",
    });
    expect(errCancelled.status).toBe(409);
    expect(errCancelled.message).toMatch(/^INVALID_TRANSITION:/);

    // stranger owner's agent gets 404
    const otherOwner = await db.fixtures.user();
    const otherKey = (await getServices().workerKeys.issue({ type: "user", userId: otherOwner, isAdmin: false }, { name: "stranger" })).key;
    const stranger = callerOfAgent((await getServices().workerKeys.resolve(otherKey))!);
    const targetVar = await createApproved("Stranger target");
    expect(
      (await callError(server, stranger, "openpost.publish.manual", { variantId: targetVar.id, externalUrl: "https://vk.com/wall-1_x" })).status,
    ).toBe(404);
  });

  it("an agent connects a channel; the bot token is never returned", async () => {
    expect((await callError(server, agent, "openpost.accounts.update", { id: vkId, publishMode: "openpost" })).status).toBe(400);
    expect(await call(server, agent, "openpost.accounts.update", { id: tgId, publishMode: "openpost" })).toMatchObject({
      publishMode: "openpost",
    });
    await (await AccountModel.findByPk(tgId))!.update({ credentials: { botToken: "123:SECRET", chatId: "@coffee" } });
    const cleared = await call(server, agent, "openpost.accounts.sender.clear", { id: tgId });
    expect(cleared).toMatchObject({ senderConfigured: false });
    expect(JSON.stringify(cleared)).not.toContain("SECRET");
  });
});
