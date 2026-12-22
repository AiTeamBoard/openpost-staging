import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { McpServer as Server } from "@nodeknit/app-mcp";
import { callerOfAgent } from "../../mcp/access.js";
import { chatgptNotesTools } from "../../mcp/tools/notes.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentTaskQuestionModel } from "../../models/AgentTaskQuestion.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { AccountModel } from "../../models/Account.js";
import { OauthGrantModel } from "../../models/OauthGrant.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectNoteVersionModel } from "../../models/ProjectNote.js";
import { PublicationModel } from "../../models/Publication.js";
import { NOTE_LIMITS, normalizeNotePath } from "../../services/notes.js";
import { resetServices } from "../../services/registry.js";
import { createTestDb } from "../db.js";
import { call, callError, installTestServices, serverWithTools } from "./helpers.js";

type Note = { path: string; version: number; size: number; content?: string; created?: boolean; versions?: Array<{ number: number; author: { name: string | null } }> };

describe("project notes and the snapshot", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let chatgpt: McpServer;
  let services: ReturnType<typeof installTestServices>;
  let owner: number;
  let project: string;
  let foreign: string;
  let agent: IMcpCaller;
  let stranger: IMcpCaller;

  const agentCaller = async (ownerId: number, name = "bot") => {
    const { key } = await services.workerKeys.issue({ type: "user", userId: ownerId, isAdmin: false }, { name, allowedProjectIds: [] });
    return callerOfAgent((await services.workerKeys.resolve(key))!);
  };

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    services = installTestServices();
    server = serverWithTools();
    chatgpt = new Server();
    for (const tool of chatgptNotesTools()) chatgpt.register(tool);
    owner = await db.fixtures.user();
    const other = await db.fixtures.user();
    project = (await db.fixtures.project(owner)).id;
    foreign = (await db.fixtures.project(other)).id;
    agent = await agentCaller(owner, "Claude");
    stranger = await agentCaller(other);
  });
  afterAll(async () => {
    await db.close();
    resetServices();
  });

  it("paths: relative text files only, ChatGPT's put into its folder", () => {
    expect(normalizeNotePath("./Планы//неделя 1.md")).toBe("Планы/неделя 1.md");
    expect(normalizeNotePath("plan.md", { folder: "chatgpt" })).toBe("chatgpt/plan.md");
    expect(normalizeNotePath("chatgpt/a/b.txt", { folder: "chatgpt" })).toBe("chatgpt/a/b.txt");
    expect(normalizeNotePath("agent/x.md", { folder: "chatgpt" })).toBe("chatgpt/agent/x.md");
    for (const bad of ["", "/etc/passwd.md", "../x.md", "a/../../x.md", "x.sh", "x", ".md", "a/.md", ".hidden.md", "a<b>.md", "a\u0000.md", "a /b.md"]) {
      expect(() => normalizeNotePath(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it("create, replace, append make versions; create refuses an existing file", async () => {
    const first = (await call(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/plan.md", content: "# План", mode: "create" })) as Note;
    expect(first).toMatchObject({ path: "chatgpt/plan.md", version: 1, created: true });
    expect((await callError(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/plan.md", content: "x", mode: "create" })).message).toMatch(/^CONFLICT/);
    await call(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/plan.md", content: "- пункт 1", mode: "append" });
    const replaced = (await call(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/plan.md", content: "# План v3" })) as Note;
    expect(replaced.version).toBe(3);

    const second = (await call(server, agent, "openpost.notes.get", { projectId: project, path: "chatgpt/plan.md", version: 2 })) as Note;
    expect(second.content).toBe("# План\n- пункт 1");
    const current = (await call(server, agent, "openpost.notes.get", { projectId: project, path: "chatgpt/plan.md" })) as Note;
    expect(current.content).toBe("# План v3");
    expect(current.versions!.map((v) => v.number)).toEqual([3, 2, 1]);
    expect(current.versions![0]!.author.name).toBe("Claude");
    const fresh = (await call(server, agent, "openpost.notes.write", { projectId: project, path: "fresh.md", content: "x" })) as { written: { mode: string } };
    expect(fresh.written.mode).toBe("create");
    await call(server, agent, "openpost.notes.delete", { projectId: project, path: "fresh.md", confirm: true });
  });

  it("expectedVersion guards against a lost update", async () => {
    const stale = await callError(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/plan.md", content: "y", expectedVersion: 1 });
    expect(stale.message).toMatch(/^CONFLICT/);
    expect(((await call(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/plan.md", content: "y", expectedVersion: 3 })) as Note).version).toBe(4);
    expect((await callError(server, agent, "openpost.notes.write", { projectId: project, path: "chatgpt/new.md", content: "y", expectedVersion: 2 })).message).toMatch(/^CONFLICT/);
  });

  it("restore brings an old text back as a new version; delete removes the file", async () => {
    const restored = (await call(server, agent, "openpost.notes.restore", { projectId: project, path: "chatgpt/plan.md", version: 1 })) as Note;
    expect(restored.version).toBe(5);
    expect(((await call(server, agent, "openpost.notes.get", { projectId: project, path: "chatgpt/plan.md" })) as Note).content).toBe("# План");
    await call(server, agent, "openpost.notes.write", { projectId: project, path: "tmp.txt", content: "z" });
    expect((await callError(server, agent, "openpost.notes.delete", { projectId: project, path: "tmp.txt" })).status).toBe(400);
    await call(server, agent, "openpost.notes.delete", { projectId: project, path: "tmp.txt", confirm: true });
    expect((await callError(server, agent, "openpost.notes.get", { projectId: project, path: "tmp.txt" })).status).toBe(404);
  });

  it("limits: size, number of notes, versions kept", async () => {
    const big = "я".repeat(NOTE_LIMITS.maxBytes / 2 + 1);
    expect((await callError(server, agent, "openpost.notes.write", { projectId: project, path: "big.md", content: big })).status).toBe(400);
    const half = "a".repeat(NOTE_LIMITS.maxBytes - 10);
    await call(server, agent, "openpost.notes.write", { projectId: project, path: "grow.md", content: half });
    expect((await callError(server, agent, "openpost.notes.write", { projectId: project, path: "grow.md", content: "b".repeat(20), mode: "append" })).status).toBe(400);

    for (let i = 0; i < NOTE_LIMITS.maxVersions + 5; i += 1) {
      await call(server, agent, "openpost.notes.write", { projectId: project, path: "busy.md", content: `v${i}` });
    }
    const busy = (await call(server, agent, "openpost.notes.get", { projectId: project, path: "busy.md" })) as Note;
    expect(busy.version).toBe(NOTE_LIMITS.maxVersions + 5);
    expect(busy.versions).toHaveLength(NOTE_LIMITS.maxVersions);
    expect(await ProjectNoteVersionModel.count({ where: { number: 1, noteId: (busy as unknown as { id: string }).id } })).toBe(0);

    const { total } = (await call(server, agent, "openpost.notes.list", { projectId: project })) as { total: number };
    for (let i = total; i < NOTE_LIMITS.maxNotes; i += 1) {
      await call(server, agent, "openpost.notes.write", { projectId: project, path: `many/${i}.md`, content: "." });
    }
    expect((await callError(server, agent, "openpost.notes.write", { projectId: project, path: "one-more.md", content: "." })).message).toMatch(/100 notes/);
    // Writing an existing note is still fine.
    await call(server, agent, "openpost.notes.write", { projectId: project, path: "many/99.md", content: "!" });
    const folder = (await call(server, agent, "openpost.notes.list", { projectId: project, folder: "chatgpt/" })) as { items: Note[] };
    expect(folder.items.map((n) => n.path)).toEqual(["chatgpt/plan.md"]);
    await ProjectNoteVersionModel.destroy({ where: {} });
    await db.sequelize.query("DELETE FROM project_notes");
  }, 60_000);

  it("another owner's agent reaches no notes", async () => {
    expect((await callError(server, stranger, "openpost.notes.list", { projectId: project })).status).toBe(403);
    expect((await callError(server, agent, "openpost.notes.write", { projectId: foreign, path: "a.md", content: "x" })).status).toBe(403);
  });

  it("ChatGPT's notes tools write only into chatgpt/ and cannot delete or restore", async () => {
    const written = (await call(chatgpt, agent, "openpost.notes.write", { projectId: project, path: "ideas/январь.md", content: "идеи" })) as Note;
    expect(written.path).toBe("chatgpt/ideas/январь.md");
    expect(((await call(chatgpt, agent, "openpost.notes.list", { projectId: project })) as { total: number }).total).toBe(1);
    expect(chatgptNotesTools().map((tool) => tool.name)).toEqual(["openpost.notes.list", "openpost.notes.get", "openpost.notes.write"]);
  });

  it("snapshot: posts by status, what's next, failures, tasks, questions, agents, notes — not the ChatGPT connection", async () => {
    const account = await AccountModel.create({ projectId: project, category: "social", name: "Канал", socialNetwork: "telegram", credentials: { token: "secret" } } as never);
    const publication = await PublicationModel.create({ projectId: project, name: "Анонс" } as never);
    const soon = new Date(Date.now() + 3600_000);
    await PostVariantModel.create({ publicationId: publication.id, accountId: account.id, content: "a", status: "approved", scheduledAt: soon } as never);
    await PostVariantModel.create({ publicationId: publication.id, accountId: account.id, content: "b", status: "pending_review" } as never);
    await PostVariantModel.create({ publicationId: publication.id, accountId: account.id, content: "c", status: "failed", errorReason: "bot is not admin" } as never);
    const otherPublication = await PublicationModel.create({ projectId: foreign, name: "Чужая" } as never);
    await PostVariantModel.create({ publicationId: otherPublication.id, content: "x", status: "failed" } as never);
    const task = await AgentTaskModel.create({ projectId: project, type: "generate", status: "pending", title: "Пост на пятницу", runAt: new Date() } as never);
    await AgentTaskModel.create({ projectId: project, type: "generate", status: "failed", title: "Сломалось", runAt: new Date(), lastError: "timeout" } as never);
    await AgentTaskQuestionModel.create({ taskId: task.id, projectId: project, question: "Какой тон?", options: [] } as never);
    const connection = await agentCaller(owner, "ChatGPT");
    const connectionId = (connection.user as { actor: { workerId: string } }).actor.workerId;
    await OauthGrantModel.create({
      userId: owner, workerId: connectionId, clientHash: "h", clientName: "ChatGPT", redirectUri: "https://chatgpt.com/x",
      codeHash: "c1", codeChallenge: "x", codeExpiresAt: new Date(),
    } as never);
    await AgentWorkerModel.update({ lastSeenAt: new Date() }, { where: { name: "Claude" } });

    const snap = (await call(server, connection, "openpost.projects.snapshot", { id: project })) as Record<string, any>;
    expect(snap.posts.byStatus).toMatchObject({ approved: 1, pending_review: 1, failed: 1, published: 0 });
    expect(snap.posts.total).toBe(3);
    expect(snap.upcoming).toHaveLength(1);
    expect(snap.upcoming[0]).toMatchObject({ publication: "Анонс", account: { name: "Канал", network: "telegram" }, status: "approved" });
    expect(snap.waitingForReview).toHaveLength(1);
    expect(snap.recentFailures).toEqual([expect.objectContaining({ errorReason: "bot is not admin" })]);
    expect(snap.tasks.open.map((t: any) => t.title)).toEqual(["Пост на пятницу"]);
    expect(snap.tasks.recentFailed[0]).toMatchObject({ title: "Сломалось", lastError: "timeout" });
    expect(snap.openQuestions[0]).toMatchObject({ question: "Какой тон?", taskId: task.id });
    expect(snap.agents.map((a: any) => [a.name, a.online])).toEqual([["Claude", true]]);
    expect(snap.notes.latest.map((n: any) => n.path)).toEqual(["chatgpt/ideas/январь.md"]);
    expect(JSON.stringify(snap)).not.toContain("secret");
    expect((await callError(server, stranger, "openpost.projects.snapshot", { id: project })).status).toBe(403);
  });
});
