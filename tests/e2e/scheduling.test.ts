/**
 * End-to-end v3: platform scheduling and OpenPost's own Telegram sender, against the real app in a
 * child process (see harness.ts) and devtools/fakeAgent.ts over /mcp.
 *
 *  - VK: the agent queues the post with the platform's delayed posting (publish.scheduled at now+1s,
 *    VERIFY_GRACE_MINUTES=0), then claims the verify task → published.
 *  - Revoking a post the agent queued → an unschedule task the agent completes.
 *  - Telegram, publishMode=openpost: a fake Bot API (TELEGRAM_API_BASE) — setTelegramSender, approve →
 *    scheduled → the publisher tick (PUBLISHER_TICK_SECONDS=1) → published with a t.me link.
 *    Needs the Publisher started in layers/app-openpost/index.ts; skipped until it is wired.
 *
 * Skip with E2E=0.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeAgent } from "../../devtools/fakeAgent.js";
import { ROOT, bootApp, waitFor, type App } from "./harness.js";

const ENABLED = process.env.E2E !== "0";
const PUBLISHER_WIRED = /createPublisher/.test(fs.readFileSync(path.join(ROOT, "layers/app-openpost/index.ts"), "utf8"));

/** A tiny Telegram Bot API: getMe / getChat / getChatMember / sendMessage / sendPhoto. */
function fakeTelegram() {
  const calls: Array<{ method: string; token: string; contentType: string; body: string }> = [];
  let nextId = 500;
  const chat = { id: -1001234567890, type: "channel", title: "E2E кофейня", username: "e2e_coffee" };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? "");
      const method = m?.[2] ?? "";
      calls.push({ method, token: m?.[1] ?? "", contentType: String(req.headers["content-type"] ?? ""), body: Buffer.concat(chunks).toString("latin1") });
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (m?.[1] !== "42:e2e-token") return send(401, { ok: false, error_code: 401, description: "Unauthorized" });
      const message = () => ({ message_id: nextId++, date: Math.floor(Date.now() / 1000), chat });
      switch (method) {
        case "getMe":
          return send(200, { ok: true, result: { id: 42, is_bot: true, username: "e2e_bot" } });
        case "getChat":
          return send(200, { ok: true, result: chat });
        case "getChatMember":
          return send(200, { ok: true, result: { status: "administrator", can_post_messages: true } });
        case "sendMessage":
        case "sendPhoto":
          return send(200, { ok: true, result: message() });
        default:
          return send(404, { ok: false, error_code: 404, description: "Not Found" });
      }
    });
  });
  return {
    calls,
    start: () => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}`))),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const V = `id status publishMode platformScheduledAt externalUrl publishedAt openTaskId currentRevisionId events { action fromStatus toStatus actorType }`;

describe.skipIf(!ENABLED)("e2e v3: platform scheduling and OpenPost's Telegram sender", () => {
  let app: App;
  const tg = fakeTelegram();
  let agent: FakeAgent;
  let lateAgent: FakeAgent;
  const ids = { project: 0, vk: 0, tg: 0 };

  beforeAll(async () => {
    const tgBase = await tg.start();
    app = await bootApp({ VERIFY_GRACE_MINUTES: "0", PUBLISHER_TICK_SECONDS: "1", TELEGRAM_API_BASE: tgBase });

    const { createProject } = await app.gql(`mutation { createProject(input: { name: "E2E v3", timezone: "Europe/Moscow" }) { id } }`);
    ids.project = createProject.id;
    const account = `mutation($p: Int!, $input: AccountInput!) { createAccount(projectId: $p, input: $input) { id publishMode senderConfigured } }`;
    ids.vk = (await app.gql(account, { p: ids.project, input: { name: "VK", socialNetwork: "vk", url: "https://vk.com/e2e" } })).createAccount.id;
    const tgAcc = await app.gql(account, { p: ids.project, input: { name: "TG", socialNetwork: "telegram", publishMode: "openpost" } });
    expect(tgAcc.createAccount).toMatchObject({ publishMode: "openpost", senderConfigured: false });
    ids.tg = tgAcc.createAccount.id;

    const { issueWorkerKey } = await app.gql(`mutation($p: [Int!]) { issueWorkerKey(name: "fake", allowedProjectIds: $p) { key } }`, { p: [ids.project] });
    const common = { url: app.base, key: issueWorkerKey.key, projectId: ids.project, log: () => undefined, schedule: ["vk"] };
    agent = new FakeAgent({ ...common, scheduleDelayMs: 1000 });
    lateAgent = new FakeAgent({ ...common, scheduleDelayMs: 3600_000 });
  }, 60_000);

  afterAll(async () => {
    await app?.stop();
    await tg.stop();
  });

  async function vkPost(name: string) {
    const { createPublication } = await app.gql(
      `mutation($input: CreatePublicationInput!) { createPublication(input: $input) { id variants { id currentRevisionId } } }`,
      { input: { projectId: ids.project, name, submit: true, variants: [{ accountId: ids.vk, content: `${name}: текст` }] } },
    );
    const v = createPublication.variants[0];
    await app.gql(`mutation($v: Int!, $r: Int!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status } }`, { v: v.id, r: v.currentRevisionId });
    return v.id as number;
  }

  const variant = async (id: number) => (await app.gql(`query($id: Int!) { variant(id: $id) { ${V} } }`, { id })).variant;

  it("VK: the agent schedules on the platform (now+1s), then verifies → published", async () => {
    const id = await vkPost("Отложка VK");
    const step = await agent.step(["publish"]);
    expect(step?.outcome).toMatchObject({ kind: "scheduled", variantId: id });
    const scheduled = await variant(id);
    expect(scheduled).toMatchObject({ status: "scheduled", publishMode: "agent" });
    expect(scheduled.platformScheduledAt).toBeTruthy();
    expect(scheduled.openTaskId).toBeTruthy(); // the verify task

    // In the calendar at its platform time.
    const at = Date.parse(scheduled.platformScheduledAt);
    const { calendar } = await app.gql(`query($p: Int!, $f: String!, $t: String!) { calendar(projectId: $p, from: $f, to: $t) { id status } }`, {
      p: ids.project,
      f: new Date(at - 60_000).toISOString(),
      t: new Date(at + 60_000).toISOString(),
    });
    expect(calendar).toContainEqual({ id, status: "scheduled" });

    const verified = await waitFor(() => agent.step(["verify"]), 10_000, 250);
    expect(verified.outcome).toMatchObject({ kind: "verified", variantId: id });
    const done = await variant(id);
    expect(done.status).toBe("published");
    expect(done.externalUrl).toMatch(/^https:\/\/example\.com\/vk\/posts\//);
    const chain = done.events.filter((e: any) => e.toStatus !== e.fromStatus).map((e: any) => e.toStatus);
    expect(chain.slice(-4)).toEqual(["approved", "publishing", "scheduled", "published"]);
  });

  it("revoking a post the agent queued → unschedule task; the agent completes it", async () => {
    const id = await vkPost("Отменим");
    expect((await lateAgent.step(["publish"]))?.outcome).toMatchObject({ kind: "scheduled" });
    const { revokeApproval } = await app.gql(`mutation($v: Int!) { revokeApproval(variantId: $v, comment: "не сейчас") { status platformScheduledAt } }`, { v: id });
    expect(revokeApproval).toEqual({ status: "pending_review", platformScheduledAt: null });
    expect(await lateAgent.step(["verify"])).toBeNull(); // the verify task is cancelled
    const step = await lateAgent.step(["unschedule"]);
    expect(step?.context.task.type).toBe("unschedule");
    expect(step?.context.task.payload).toMatchObject({ platformScheduledAt: expect.any(String) });
    expect(step?.outcome).toMatchObject({ kind: "unscheduled", variantId: id });
    const after = await variant(id);
    expect(after.events.map((e: any) => e.action)).toEqual(expect.arrayContaining(["scheduled", "unschedule_requested", "approval_revoked"]));
  });

  it.skipIf(!PUBLISHER_WIRED)("Telegram (publishMode=openpost): bot check, approve → scheduled → sent by OpenPost → published with a t.me link", async () => {
    const bad = await app.gql(`mutation($a: Int!) { setTelegramSender(accountId: $a, botToken: "1:wrong", chatId: "@e2e_coffee") { ok error } }`, { a: ids.tg });
    expect(bad.setTelegramSender.ok).toBe(false);
    expect(bad.setTelegramSender.error).toContain("токен");
    const good = await app.gql(`mutation($a: Int!) { setTelegramSender(accountId: $a, botToken: "42:e2e-token", chatId: "@e2e_coffee") { ok label error } }`, { a: ids.tg });
    expect(good.setTelegramSender).toEqual({ ok: true, label: "@e2e_bot → E2E кофейня", error: null });

    // A photo uploaded by the user.
    const upload = await fetch(`${app.base}/api/media/upload?projectId=${ids.project}&name=cover.png`, {
      method: "POST",
      headers: { Cookie: app.cookie, "Content-Type": "image/png" },
      body: new Uint8Array((await import("../../devtools/fakeAgent.js")).generatePng("tg")),
    });
    expect(upload.status).toBeLessThan(300);
    const media = (await upload.json()) as { id: number };

    const { createPublication } = await app.gql(
      `mutation($input: CreatePublicationInput!) { createPublication(input: $input) { id variants { id currentRevisionId } } }`,
      { input: { projectId: ids.project, name: "TG сам", submit: true, variants: [{ accountId: ids.tg, content: "Новый сезонный напиток!", mediaIds: [media.id] }] } },
    );
    const v = createPublication.variants[0];
    const sendsBefore = tg.calls.filter((c) => c.method === "sendPhoto").length;
    const { approveVariant } = await app.gql(
      `mutation($v: Int!, $r: Int!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status publishMode openTaskId } }`,
      { v: v.id, r: v.currentRevisionId },
    );
    expect(approveVariant).toEqual({ status: "scheduled", publishMode: "openpost", openTaskId: null });
    // The agent is never given this post.
    expect(await agent.step(["publish", "verify"])).toBeNull();

    const published = await waitFor(async () => {
      const row = await variant(v.id);
      return row.status === "published" || row.status === "failed" ? row : null;
    }, 15_000, 300);
    expect(published).toMatchObject({ status: "published", publishMode: "openpost" });
    expect(published.externalUrl).toMatch(/^https:\/\/t\.me\/e2e_coffee\/\d+$/);
    const photos = tg.calls.filter((c) => c.method === "sendPhoto");
    expect(photos.length - sendsBefore).toBe(1);
    expect(photos.at(-1)!.contentType).toMatch(/^multipart\/form-data/);
    expect(Buffer.from(photos.at(-1)!.body, "latin1").toString("utf8")).toContain("Новый сезонный напиток!"); // the caption
    const chain = published.events.filter((e: any) => e.toStatus !== e.fromStatus).map((e: any) => `${e.toStatus}:${e.actorType}`);
    expect(chain.slice(-3)).toEqual(["approved:user", "scheduled:system", "published:system"]);
  });
});
