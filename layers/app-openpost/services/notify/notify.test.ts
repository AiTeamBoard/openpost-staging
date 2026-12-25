import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import type { ReviewAction, VariantStatus } from "../../models/enums.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import type { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { createNotifier, escapeHtml, type NotifierDeps } from "./index.js";

const HOUR = 3600_000;

describe("Telegram notifier", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let ownerId: number;
  let project: ProjectModel;
  let accountId: string;
  let warn: ReturnType<typeof vi.fn>;
  let error: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    db = await createTestDb();
    ownerId = await db.fixtures.user();
    project = await db.fixtures.project(ownerId, { name: "Кофейня", settings: { notify: { telegramChatIds: ["-100500"] } } } as never);
    accountId = (await AccountModel.create({ projectId: project.id, name: "VK группа", socialNetwork: "vk", category: "social", credentials: {} } as never)).id;
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await ReviewEventModel.destroy({ where: {} });
    await PostVariantModel.destroy({ where: {} });
    await PublicationModel.destroy({ where: {} });
    warn = vi.fn();
    error = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fakeSend() {
    const sent: Array<{ chatId: string; text: string }> = [];
    const send = async (chatId: string, text: string) => {
      sent.push({ chatId, text });
    };
    return { sent, send };
  }

  const make = (extra: NotifierDeps = {}) =>
    createNotifier({ publicUrl: "https://op.example.com/", remindHours: 24, log: { info() {}, warn, error }, ...extra });

  async function publication(name = "Новое меню", projectId = project.id) {
    return PublicationModel.create({ projectId, name } as never);
  }

  async function variant(pubId: string, content = "Текст поста про новое меню", status: VariantStatus = "pending_review", accId: string | null = accountId) {
    return PostVariantModel.create({ publicationId: pubId, accountId: accId, content, status } as never);
  }

  async function event(variantId: string, action: ReviewAction, extra: Partial<ReviewEventModel> = {}) {
    const toStatus: Partial<Record<ReviewAction, VariantStatus>> = {
      submitted: "pending_review",
      published: "published",
      publish_failed: "failed",
      changes_requested: "changes_requested",
    };
    return ReviewEventModel.create({ variantId, action, toStatus: toStatus[action] ?? null, actorType: "agent", data: {}, ...extra } as never);
  }

  it("a submitted event produces one message to the configured chat", async () => {
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick(); // primes the cursor
    const pub = await publication();
    const v = await variant(pub.id);
    await event(v.id, "submitted");

    expect(await n.tick()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe("-100500");
    const text = sent[0].text;
    expect(text).toContain("Кофейня");
    expect(text).toContain("Новое меню");
    expect(text).toContain("VK группа (vk)");
    expect(text).toContain("ждёт согласования");
    expect(text).toContain("Текст поста про новое меню");
    expect(text).toContain(`href="https://op.example.com/project/${project.id}/publication/${pub.id}/variant/${v.id}"`);
  });

  it("batches several events of one publication into one message", async () => {
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick();
    const pub = await publication();
    const v1 = await variant(pub.id, "Первый");
    const v2 = await variant(pub.id, "Второй", "failed");
    const v3 = await variant(pub.id, "Третий", "published");
    await event(v1.id, "submitted");
    await event(v2.id, "publish_failed", { comment: "капча на входе" });
    await event(v3.id, "published", { data: { externalUrl: "https://vk.com/wall-1_2" } });
    const other = await publication("Другая");
    await event((await variant(other.id)).id, "submitted");

    expect(await n.tick()).toBe(2);
    const main = sent.find((m) => m.text.includes("Новое меню"))!;
    expect(main.text).toContain("Первый");
    expect(main.text).toContain("требует помощи");
    expect(main.text).toContain("капча на входе");
    expect(main.text).toContain("https://vk.com/wall-1_2");
    expect(sent.find((m) => m.text.includes("Другая"))).toBeTruthy();
  });

  it("the cursor doesn't resend, and history before start is not sent", async () => {
    const pub = await publication();
    const v = await variant(pub.id);
    await event(v.id, "submitted"); // before start
    const { sent, send } = fakeSend();
    const n = make({ send });
    expect(await n.tick()).toBe(0);
    await event(v.id, "submitted");
    expect(await n.tick()).toBe(1);
    expect(await n.tick()).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("ignores other actions", async () => {
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick();
    const v = await variant((await publication()).id);
    await event(v.id, "approved");
    await event(v.id, "revision_added");
    expect(await n.tick()).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("reminds after N hours, once per period", async () => {
    const { sent, send } = fakeSend();
    const n = make({ send });
    const t0 = Date.now();
    await n.tick(new Date(t0));
    const v = await variant((await publication("Ждёт")).id);
    await event(v.id, "submitted");
    expect(await n.tick(new Date(t0 + 1000))).toBe(1); // the submitted notice itself
    sent.length = 0;

    expect(await n.tick(new Date(t0 + 23 * HOUR))).toBe(0);
    expect(await n.tick(new Date(t0 + 25 * HOUR))).toBe(1);
    expect(sent[0].text).toContain("напоминание");
    expect(sent[0].text).toContain("Ждёт");
    expect(await n.tick(new Date(t0 + 26 * HOUR))).toBe(0);
    expect(await n.tick(new Date(t0 + 30 * HOUR))).toBe(0);
    expect(await n.tick(new Date(t0 + 49 * HOUR))).toBe(1); // next period
    expect(sent).toHaveLength(2);

    await v.update({ status: "approved" });
    expect(await n.tick(new Date(t0 + 80 * HOUR))).toBe(0);
  });

  it("does not remind about variants that were already overdue at start", async () => {
    const v = await variant((await publication()).id);
    await event(v.id, "submitted");
    const { sent, send } = fakeSend();
    const n = make({ send });
    const t0 = Date.now();
    await n.tick(new Date(t0 + 25 * HOUR));
    expect(await n.tick(new Date(t0 + 26 * HOUR))).toBe(0);
    expect(await n.tick(new Date(t0 + 49 * HOUR))).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("without a bot token it logs once and does nothing", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const n = createNotifier({ token: null, log: { info() {}, warn, error } });
    await n.tick();
    const v = await variant((await publication()).id);
    await event(v.id, "submitted");
    expect(await n.tick()).toBe(0);
    expect(await n.tick()).toBe(0);
    n.start();
    n.stop();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("escapes HTML", async () => {
    expect(escapeHtml(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
    const p2 = await db.fixtures.project(ownerId, { name: "A & <B>", settings: { notify: { telegramChatIds: ["1"] } } } as never);
    const acc = await AccountModel.create({ projectId: p2.id, name: "<i>acc</i>", socialNetwork: "telegram", category: "social", credentials: {} } as never);
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick();
    const pub = await publication(`"Квоты" <b>`, p2.id);
    const v = await variant(pub.id, `<script>alert("x")</script> & co`, "pending_review", acc.id);
    await event(v.id, "submitted");
    await n.tick();
    const text = sent[0].text;
    expect(text).toContain("A &amp; &lt;B&gt;");
    expect(text).toContain("&quot;Квоты&quot; &lt;b&gt;");
    expect(text).toContain("&lt;i&gt;acc&lt;/i&gt;");
    expect(text).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co");
    expect(text).not.toContain("<script>");
  });

  it("falls back to the owner's Telegram id", async () => {
    const uid = await db.fixtures.user();
    await db.sequelize.query("UPDATE userap SET login = 'telegram_777' WHERE id = :id", { replacements: { id: uid } });
    const p = await db.fixtures.project(uid, { name: "Без настроек" } as never);
    const noTg = await db.fixtures.project(ownerId, { name: "Никому" } as never);
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick();
    await event((await variant((await publication("x", p.id)).id, "t", "pending_review", null)).id, "submitted");
    await event((await variant((await publication("y", noTg.id)).id, "t", "pending_review", null)).id, "submitted");
    expect(await n.tick()).toBe(1);
    expect(sent[0].chatId).toBe("777");
    expect(sent[0].text).toContain("без площадки");
  });

  it("skips changes_requested made by the recipient", async () => {
    const uid = await db.fixtures.user();
    await db.sequelize.query("UPDATE userap SET login = 'telegram_888' WHERE id = :id", { replacements: { id: uid } });
    const other = await db.fixtures.user();
    const p = await db.fixtures.project(uid, { name: "Доработка" } as never);
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick();
    const v = await variant((await publication("z", p.id)).id, "t", "changes_requested");
    await event(v.id, "changes_requested", { actorType: "user", userId: uid, comment: "сам" } as never);
    expect(await n.tick()).toBe(0);
    await event(v.id, "changes_requested", { actorType: "user", userId: other, comment: "коллега" } as never);
    expect(await n.tick()).toBe(1);
    expect(sent[0].text).toContain("коллега");
    expect(sent[0].text).not.toContain("сам");
  });

  it("send errors are logged and don't stop the tick", async () => {
    await project.update({ settings: { notify: { telegramChatIds: ["bad", "good"] } } });
    try {
      const sent: string[] = [];
      const n = make({
        send: async (chatId) => {
          if (chatId === "bad") throw new Error("403 blocked");
          sent.push(chatId);
        },
      });
      await n.tick();
      await event((await variant((await publication()).id)).id, "submitted");
      expect(await n.tick()).toBe(1);
      expect(sent).toEqual(["good"]);
      expect(error).toHaveBeenCalled();
    } finally {
      await project.update({ settings: { notify: { telegramChatIds: ["-100500"] } } });
    }
  });

  it("sends at most maxPerTick messages per tick, the rest next tick", async () => {
    const { sent, send } = fakeSend();
    const n = make({ send });
    await n.tick();
    for (let i = 0; i < 25; i += 1) await event((await variant((await publication(`p${i}`)).id)).id, "submitted");
    expect(await n.tick()).toBe(20);
    expect(await n.tick()).toBe(5);
    expect(await n.tick()).toBe(0);
    expect(new Set(sent.map((m) => m.text)).size).toBe(25);
  });

  it("the default sender calls the Bot API with HTML parse mode", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const n = make({ token: "123:abc" });
    await n.tick();
    await event((await variant((await publication()).id)).id, "submitted");
    expect(await n.tick()).toBe(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    const body = JSON.parse(String(init.body));
    expect(body.chat_id).toBe("-100500");
    expect(body.parse_mode).toBe("HTML");
  });
});
