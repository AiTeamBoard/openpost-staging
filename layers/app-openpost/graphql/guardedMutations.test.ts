import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../test/db.js";
import { AccountModel } from "../models/Account.js";
import { MediaFileModel } from "../models/MediaFile.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { createWorkflowService } from "../services/workflow/WorkflowServiceImpl.js";
import { buildGuardedMutations } from "./guardedMutations.js";

let db: Awaited<ReturnType<typeof createTestDb>>;
let ownerId: number;
let projectId: number;
let accountId: number;

beforeAll(async () => {
  db = await createTestDb();
  ownerId = await db.fixtures.user();
  projectId = Number((await db.fixtures.project(ownerId)).id);
  accountId = Number(
    (await AccountModel.create({ projectId, name: "VK", socialNetwork: "vk", category: "social", credentials: {} })).id,
  );
});
afterAll(async () => {
  await db.close();
});

/** A fresh request per call (AuthService caches owned ids on the request). */
function ctx() {
  return {
    req: {
      headers: {},
      cookies: {},
      user: { id: String(ownerId), email: "", name: "", timezone: "UTC", language: "ru" },
      appManager: { sequelize: db.sequelize },
    },
  } as never;
}

const { Mutation } = buildGuardedMutations();

describe("legacy GraphQL create/update cannot write v2 workflow state", () => {
  it("updatePostVariantModel strips status/approval/publish fields and content of a variant with revisions", async () => {
    const svc = createWorkflowService();
    const user = { type: "user" as const, userId: ownerId, isAdmin: false };
    const pub = await svc.createPublication(user, {
      projectId,
      name: "p",
      variants: [{ accountId, revision: { content: "seen by the reviewer" } }],
    });
    const v = pub.variants[0];
    await Mutation.updatePostVariantModel(
      null,
      {
        id: v.id,
        input: {
          status: "approved",
          approvedRevisionId: v.currentRevisionId,
          approvedByUserId: ownerId,
          approvedAt: new Date(),
          currentRevisionId: 999,
          mediaIds: [1],
          externalUrl: "https://evil",
          screenshotMediaId: 1,
          publishedAt: new Date(),
          errorReason: "x",
          needsHuman: true,
          content: "swapped after review",
          scheduledAt: new Date("2030-01-01T00:00:00Z"),
        },
      },
      ctx(),
    );
    const row = (await PostVariantModel.findByPk(v.id))!;
    expect(row.status).toBe("pending_review");
    expect(row.approvedRevisionId).toBeNull();
    expect(row.approvedByUserId).toBeNull();
    expect(Number(row.currentRevisionId)).toBe(v.currentRevisionId);
    expect(row.externalUrl).toBeNull();
    expect(row.needsHuman).toBe(false);
    expect(row.content).toBe("seen by the reviewer");
    // non-workflow fields still update
    expect(row.scheduledAt?.toISOString()).toBe("2030-01-01T00:00:00.000Z");
  });

  it("a legacy variant without revisions keeps editable content; create strips workflow fields", async () => {
    const pub = await PublicationModel.create({ projectId, name: "legacy", status: "draft", statistics: {} } as never);
    const created = (await Mutation.createPostVariantModel(
      null,
      { input: { publicationId: pub.id, accountId, content: "old", status: "published", externalUrl: "https://x", approvedRevisionId: 5 } },
      ctx(),
    )) as PostVariantModel;
    const row = (await PostVariantModel.findByPk(created.id))!;
    expect(row.status).not.toBe("published");
    expect(row.externalUrl).toBeNull();
    expect(row.approvedRevisionId).toBeNull();
    await Mutation.updatePostVariantModel(null, { id: row.id, input: { content: "new" } }, ctx());
    expect((await PostVariantModel.findByPk(row.id))!.content).toBe("new");
  });

  it("MediaFileModel: storagePath, status and source are not writable", async () => {
    const media = await MediaFileModel.create({
      projectId, name: "a.png", fileUrl: "", mimeType: "image/png", size: 0, kind: "image", source: "agent", status: "pending", storagePath: null, metadata: {},
    } as never);
    await Mutation.updateMediaFileModel(
      null,
      { id: media.id, input: { name: "b.png", status: "ready", storagePath: "../../etc/passwd", source: "user" } },
      ctx(),
    );
    const row = (await MediaFileModel.findByPk(media.id))!;
    expect(row.name).toBe("b.png");
    expect(row.status).toBe("pending");
    expect(row.storagePath).toBeNull();
    expect(row.source).toBe("agent");

    const created = (await Mutation.createMediaFileModel(
      null,
      { input: { projectId, name: "c.png", fileUrl: "https://x/c.png", mimeType: "image/png", status: "ready", storagePath: "1/x.png", source: "agent" } },
      ctx(),
    )) as MediaFileModel;
    const c = (await MediaFileModel.findByPk(created.id))!;
    expect(c.storagePath).toBeNull();
    expect(c.source).toBe("user");
  });
});
