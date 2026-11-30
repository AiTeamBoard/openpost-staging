import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "./db.js";
import { AccountModel } from "../models/Account.js";
import { PublicationModel } from "../models/Publication.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { VariantRevisionModel } from "../models/VariantRevision.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { canTransition } from "../services/workflow/contracts.js";

describe("v2 schema", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => { db = await createTestDb(); });
  afterAll(async () => { await db.close(); });

  it("creates the v2 graph", async () => {
    const owner = await db.fixtures.user();
    const project = await db.fixtures.project(owner, { agentPrompt: "tone" });
    const account = await AccountModel.create({ projectId: project.id, name: "Дзен", socialNetwork: "dzen", category: "blog", credentials: {} } as never);
    const plan = await ContentPlanModel.create({ projectId: project.id, name: "Блог", cron: "0 10 * * 1", brief: "статья", accountIds: [account.id] } as never);
    const pub = await PublicationModel.create({ projectId: project.id, name: "Пост", statistics: {} } as never);
    const variant = await PostVariantModel.create({ publicationId: pub.id, accountId: account.id, content: "x", status: "pending_review" } as never);
    const rev = await VariantRevisionModel.create({ variantId: variant.id, number: 1, content: "x", authorType: "agent" } as never);
    const task = await AgentTaskModel.create({ projectId: project.id, type: "generate", title: "t", runAt: new Date(), planId: plan.id } as never);
    expect(rev.id).toBeGreaterThan(0);
    expect(task.status).toBe("pending");
    expect((await PostVariantModel.findByPk(variant.id))!.needsHuman).toBe(false);
  });

  it("only a human approves", () => {
    expect(canTransition("pending_review", "approved", "user")).toBe(true);
    expect(canTransition("pending_review", "approved", "agent")).toBe(false);
    expect(canTransition("pending_review", "approved", "system")).toBe(false);
  });
});
