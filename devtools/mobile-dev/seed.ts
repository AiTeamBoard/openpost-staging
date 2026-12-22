/**
 * Seeds a running LOCAL OpenPost server for the mobile app's development (devtools/mobile-dev/run.sh).
 *
 *   tsx devtools/mobile-dev/seed.ts --base http://127.0.0.1:17280 --db .dev-mobile/main/openpost.sqlite \
 *       --profile main|second --assets .dev-mobile/assets
 *
 * Users go straight into adminizer's `userap` table (there is no API for them); everything else goes
 * through the real HTTP APIs, as the web and an agent would do it: GraphQL v2 with the web cookie for
 * the person, POST /api/media/upload for files, /mcp with worker keys for the agent. Assumes a fresh
 * database (run.sh resets it). Refuses any host but localhost.
 */
import fs from "node:fs";
import path from "node:path";
import { Sequelize } from "sequelize";
import { hashPassword } from "../../layers/app-openpost/services/AuthService.js";

// ---- arguments ------------------------------------------------------------------------------

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : fallback;
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

const BASE = arg("base").replace(/\/+$/, "");
const DB = path.resolve(arg("db"));
const PROFILE = arg("profile", "main") as "main" | "second";
const ASSETS = path.resolve(arg("assets"));

const host = new URL(BASE).hostname;
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) throw new Error(`Refusing to seed a non-local server: ${BASE}`);
if (!DB.includes(`${path.sep}.dev-mobile${path.sep}`)) throw new Error(`Refusing a database outside .dev-mobile: ${DB}`);
process.env.AP_PASSWORD_SALT ||= "FIXTURE";

const log = (...a: unknown[]) => console.log("  ·", ...a);
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ---- users (adminizer's table) ----------------------------------------------------------

interface SeedUser {
  login: string;
  email: string;
  name: string;
  password: string;
}

async function createUsers(users: SeedUser[]): Promise<void> {
  const sequelize = new Sequelize({ dialect: "sqlite", storage: DB, logging: false });
  try {
    const qi = sequelize.getQueryInterface();
    const now = new Date();
    for (const u of users) {
      const values = {
        fullName: u.name,
        email: u.email,
        passwordHashed: hashPassword(u.login, u.password),
        timezone: "Europe/Moscow",
        locale: "ru",
        isDeleted: false,
        isActive: true,
        isAdministrator: false,
        isConfirmed: true,
        updatedAt: now,
      };
      const [rows] = (await sequelize.query("SELECT id FROM userap WHERE login = ?", { replacements: [u.login] })) as [unknown[], unknown];
      if (rows.length) await qi.bulkUpdate("userap", values, { login: u.login });
      else await qi.bulkInsert("userap", [{ login: u.login, createdAt: now, ...values }]);
    }
  } finally {
    await sequelize.close();
  }
}

// ---- the person: web cookie + GraphQL v2 --------------------------------------------------

/**
 * The dev database is SQLite, and the server processes videos while we write: now and then a write answers
 * «database is locked». It did not happen then, so it is asked again.
 */
async function retryBusy<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 8 || !String(error).includes("SQLITE_BUSY")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
    }
  }
}

class Person {
  constructor(public readonly label: string, private cookie: string) {}

  static async signIn(email: string, password: string): Promise<Person> {
    const res = await fetch(`${BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email, password }),
      redirect: "manual",
    });
    const token = /openpost_token=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
    if (!token) throw new Error(`web sign-in failed for ${email}: HTTP ${res.status}`);
    return new Person(email, `openpost_token=${token}`);
  }

  async gql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    return retryBusy(() => this.gqlOnce<T>(query, variables));
  }

  private async gqlOnce<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${BASE}/graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: this.cookie },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await res.json()) as { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };
    if (body.errors?.length) {
      throw new Error(`GraphQL (${this.label}): ${body.errors.map((e) => `${e.extensions?.code ?? "?"} ${e.message}`).join("; ")}\n${query.slice(0, 200)}`);
    }
    return body.data as T;
  }

  async upload(projectId: string, file: string): Promise<string> {
    const name = path.basename(file);
    const type = name.endsWith(".mp4") ? "video/mp4" : name.endsWith(".png") ? "image/png" : "image/jpeg";
    const res = await fetch(`${BASE}/api/media/upload?projectId=${projectId}&name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "Content-Type": type, Cookie: this.cookie },
      body: fs.readFileSync(file),
    });
    if (res.status !== 201) throw new Error(`upload ${name}: HTTP ${res.status} ${await res.text()}`);
    return String(((await res.json()) as { id: string }).id);
  }

  // Small GraphQL helpers.
  async project(input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($i: ProjectInput!) { createProject(input: $i) { id } }`, { i: input })).createProject.id;
  }
  async audience(projectId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($p: ID!, $i: AudienceInput!) { createAudience(projectId: $p, input: $i) { id } }`, { p: projectId, i: input }))
      .createAudience.id;
  }
  async account(projectId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($p: ID!, $i: AccountInput!) { createAccount(projectId: $p, input: $i) { id } }`, { p: projectId, i: input }))
      .createAccount.id;
  }
  async topic(projectId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($p: ID!, $i: TopicInput!) { createTopic(projectId: $p, input: $i) { id } }`, { p: projectId, i: input }))
      .createTopic.id;
  }
  async postType(projectId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($p: ID!, $i: PostTypeInput!) { createPostType(projectId: $p, input: $i) { id } }`, { p: projectId, i: input }))
      .createPostType.id;
  }
  async chunk(projectId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($p: ID!, $i: ChunkInput!) { createChunk(projectId: $p, input: $i) { id } }`, { p: projectId, i: input }))
      .createChunk.id;
  }
  async plan(projectId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($p: ID!, $i: ContentPlanInput!) { createContentPlan(projectId: $p, input: $i) { id } }`, { p: projectId, i: input }))
      .createContentPlan.id;
  }
  async workerKey(name: string, allowedProjectIds: string[] = []): Promise<string> {
    return (await this.gql(`mutation($n: String!, $p: [ID!]) { issueWorkerKey(name: $n, allowedProjectIds: $p) { key } }`, { n: name, p: allowedProjectIds }))
      .issueWorkerKey.key;
  }
  async task(input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($i: CreateTaskInput!) { createTask(input: $i) { id } }`, { i: input })).createTask.id;
  }
  /** A publication with several platforms, submitted for review (agents make one platform first, people may make several). */
  async publication(projectId: string, name: string, variants: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
    const data = await this.gql(`mutation($i: CreatePublicationInput!) { createPublication(input: $i) { id variants { id accountId } } }`, {
      i: { projectId, name, submit: true, ...extra, variants: variants.map(({ note: _note, ...v }) => v) },
    });
    return data.createPublication as { id: string; variants: Array<{ id: string; accountId: string }> };
  }
  async revisionOf(variantId: string): Promise<string> {
    return (await this.gql(`query($v: ID!) { variant(id: $v) { currentRevisionId } }`, { v: variantId })).variant.currentRevisionId;
  }
  async approve(variantId: string, comment?: string): Promise<void> {
    const expectedRevisionId = await this.revisionOf(variantId);
    await this.gql(`mutation($v: ID!, $r: ID!, $c: String) { approveVariant(variantId: $v, expectedRevisionId: $r, comment: $c) { id } }`, {
      v: variantId,
      r: expectedRevisionId,
      c: comment ?? null,
    });
  }
  async requestChanges(variantId: string, comment: string): Promise<void> {
    await this.gql(`mutation($v: ID!, $c: String) { requestChanges(variantId: $v, comment: $c) { id } }`, { v: variantId, c: comment });
  }
  async note(variantId: string, input: Record<string, unknown>): Promise<string> {
    return (await this.gql(`mutation($v: ID!, $i: VideoNoteInput!) { addVideoNote(variantId: $v, input: $i) { id } }`, { v: variantId, i: input }))
      .addVideoNote.id;
  }
}

// ---- the agent: worker key + /mcp -----------------------------------------------------------

interface Claimed {
  task: { id: string; type: string; variantId: string | null; publicationId: string | null; accountIds: string[] };
}

class Agent {
  constructor(public readonly label: string, private key: string) {}

  async call<T = any>(tool: string, params: Record<string, unknown> = {}): Promise<T> {
    return retryBusy(() => this.callOnce<T>(tool, params));
  }

  private async callOnce<T>(tool: string, params: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${BASE}/mcp/call/${encodeURIComponent(tool)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.key}` },
      body: JSON.stringify(params),
    });
    const body = (await res.json().catch(() => null)) as { result?: T; error?: string } | null;
    if (!res.ok || !body || body.error) throw new Error(`MCP ${tool} (${this.label}): HTTP ${res.status} ${body?.error ?? ""}`);
    return body.result as T;
  }

  /** Claims the next task of these types in the project; throws when there is none. */
  async claim(projectId: string, types: string[]): Promise<Claimed> {
    const ctx = await this.call<Claimed | null>("openpost.tasks.claim", { projectId, types });
    if (!ctx) throw new Error(`${this.label}: nothing to claim (${types.join(",")})`);
    return ctx;
  }

  /** Claims tasks of a type until the one for this variant comes (others are released back). */
  async claimFor(projectId: string, type: string, variantId: string): Promise<Claimed> {
    const released: string[] = [];
    try {
      for (let i = 0; i < 20; i += 1) {
        const ctx = await this.claim(projectId, [type]);
        if (ctx.task.variantId === variantId) return ctx;
        released.push(ctx.task.id);
      }
      throw new Error(`${this.label}: no ${type} task for ${variantId}`);
    } finally {
      for (const id of released) await this.call("openpost.tasks.release", { taskId: id });
    }
  }

  async plan(taskId: string, stages: Array<[string, string]>, message: string): Promise<void> {
    await this.call("openpost.tasks.plan", { taskId, stages: stages.map(([key, title]) => ({ key, title })), message, stage: stages[0][0] });
  }

  async progress(taskId: string, stage: string, message: string, extra: Record<string, unknown> = {}): Promise<void> {
    await this.call("openpost.tasks.progress", { taskId, stage, message, ...extra });
  }
}

const POST_STAGES: Array<[string, string]> = [
  ["brief", "Разбор задания"],
  ["draft", "Черновик текста"],
  ["media", "Картинки"],
  ["submit", "Отправка на согласование"],
];
const VIDEO_STAGES: Array<[string, string]> = [
  ["script", "Сценарий"],
  ["voice", "Озвучка"],
  ["footage", "Видеоряд"],
  ["edit", "Монтаж"],
  ["render", "Рендер"],
  ["upload", "Загрузка"],
  ["submit", "Отправка на согласование"],
];

// ---- assets ------------------------------------------------------------------------------

function asset(name: string): string {
  const file = path.join(ASSETS, name);
  if (!fs.existsSync(file)) throw new Error(`Missing asset ${file}: run devtools/mobile-dev/assets.sh first`);
  return file;
}

async function uploadAll(person: Person, projectId: string, names: string[]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const name of names) ids[name] = await person.upload(projectId, asset(name));
  return ids;
}

/** Video processing (ffmpeg probe/storyboard) runs in the background; notes need the duration. */
async function waitForVideos(person: Person, projectId: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const data = await person.gql(`query($p: ID!) { media(projectId: $p, kind: "video", limit: 100) { items { id av { durationSec } } } }`, { p: projectId });
    const items = data.media.items as Array<{ av: { durationSec: number | null } | null }>;
    if (items.every((m) => m.av?.durationSec)) return;
    if (Date.now() > deadline) {
      log("videos are still processing; going on");
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---- the main server ------------------------------------------------------------------------

const MAIN_USERS: SeedUser[] = [
  { login: "anna", email: "anna@example.com", name: "Анна Смирнова", password: "anna-dev-2026" },
  { login: "bob", email: "bob@example.com", name: "Борис Петров", password: "bob-dev-2026" },
];
const SECOND_USERS: SeedUser[] = [
  { login: "anna", email: "anna@example.com", name: "Анна Смирнова (агентство)", password: "anna-second-2026" },
  { login: "carol", email: "carol@example.com", name: "Кэрол Иванова", password: "carol-dev-2026" },
];

async function seedRestoApp(anna: Person, agent: Agent, video: Agent): Promise<void> {
  log("RestoApp: project, audiences, accounts, topics, post types");
  const p = await anna.project({
    name: "RestoApp",
    description: "Система автоматизации ресторанов и доставки: касса, кухня, склад, доставка.",
    agentPrompt: "Пишем для владельцев и управляющих ресторанов. Тон дружелюбный и деловой, без канцелярита и восклицаний. Цены не называем.",
    timezone: "Europe/Moscow",
  });
  const ru = await anna.audience(p, { name: "Рестораторы", description: "Владельцы и управляющие ресторанов в России", language: "ru" });
  const en = await anna.audience(p, { name: "Restaurant owners", description: "English-speaking restaurant owners", language: "en" });
  const acc = {
    tg: await anna.account(p, { name: "RestoApp — Telegram-канал", socialNetwork: "telegram", url: "https://t.me/restoapp_example", publishMode: "agent", audienceId: ru, postTime: "10:00", postingDescription: "Короткие посты до 1000 знаков, 1–2 эмодзи, картинка." }),
    vk: await anna.account(p, { name: "RestoApp ВКонтакте", socialNetwork: "vk", url: "https://vk.com/restoapp_example", publishMode: "agent", audienceId: ru, postTime: "12:00" }),
    dzen: await anna.account(p, { name: "RestoApp в Дзене", socialNetwork: "dzen", url: "https://dzen.ru/restoapp_example", publishMode: "agent", audienceId: ru, postingDescription: "Статьи 3–5 тысяч знаков с заголовком." }),
    yt: await anna.account(p, { name: "RestoApp YouTube", socialNetwork: "youtube", url: "https://youtube.com/@restoapp_example", publishMode: "agent", audienceId: ru }),
    ig: await anna.account(p, { name: "RestoApp Instagram", socialNetwork: "instagram", url: "https://instagram.com/restoapp_example", publishMode: "agent", audienceId: en }),
    tt: await anna.account(p, { name: "RestoApp TikTok", socialNetwork: "tiktok", url: "https://tiktok.com/@restoapp_example", publishMode: "agent", audienceId: en }),
    gis: await anna.account(p, { name: "RestoApp в 2ГИС", socialNetwork: "twogis", url: "https://2gis.ru/firm/restoapp_example", publishMode: "agent", audienceId: ru }),
    hn: await anna.account(p, { name: "Hacker News", socialNetwork: "hackernews", url: "https://news.ycombinator.com", publishMode: "human", audienceId: en }),
  };
  const topics = {
    news: await anna.topic(p, { name: "Новости продукта", color: "#2D6BE4", prompt: "Что нового в RestoApp и зачем это ресторану.", expectedOutput: "Пост с картинкой", formats: ["text", "image"] }),
    cases: await anna.topic(p, { name: "Кейсы клиентов", color: "#19AA1E", prompt: "История клиента: было → сделали → стало, с цифрами.", expectedOutput: "Пост или статья", formats: ["text", "article"] }),
    tips: await anna.topic(p, { name: "Советы рестораторам", color: "#F59E0B", prompt: "Практичный совет на 30 секунд.", expectedOutput: "Короткое видео 9:16", formats: ["video"] }),
  };
  const types = {
    news: await anna.postType(p, { name: "Новость", description: "Текст с картинкой в каналы", accountIds: [acc.tg, acc.vk, acc.dzen], isDefault: true }),
    shorts: await anna.postType(p, { name: "Короткое видео", description: "Shorts / Reels / TikTok", accountIds: [acc.yt, acc.ig, acc.tt] }),
  };

  log("RestoApp: media library (videos are processed by ffmpeg on the server)");
  const m = await uploadAll(anna, p, [
    "reels-menu-9x16.mp4",
    "shorts-kitchen-9x16.mp4",
    "story-delivery-9x16.mp4",
    "review-horizontal-16x9.mp4",
    "intro-logo-9x16.mp4",
    "post-menu-4x5.jpg",
    "banner-wide-16x9.png",
    "story-promo-9x16.jpg",
    "logo-restoapp.png",
  ]);

  log("RestoApp: chunks and content plans");
  const chunks = {
    signature: await anna.chunk(p, { name: "Подпись RestoApp", kind: "text", required: true, auto: true, text: "—\nRestoApp — автоматизация ресторанов и доставки", usage: "В конце каждого поста", bindings: { formats: ["post"] } }),
    demo: await anna.chunk(p, { name: "Ссылка на демо", kind: "link", required: false, auto: true, text: "https://restoapp.example/demo", usage: "Где уместно позвать на демо" }),
    logo: await anna.chunk(p, { name: "Логотип", kind: "logo", required: true, auto: true, mediaIds: [m["logo-restoapp.png"]], usage: "В правом верхнем углу видео", bindings: { formats: ["short", "video", "story"] } }),
    intro: await anna.chunk(p, { name: "Заставка 4 с", kind: "video", required: true, auto: true, mediaIds: [m["intro-logo-9x16.mp4"]], usage: "В начало каждого вертикального ролика", bindings: { formats: ["short"] } }),
    voice: await anna.chunk(p, { name: "Голос бренда", kind: "prompt", required: true, auto: true, text: "Говорим «вы», без жаргона, коротко. Не обещаем сроков внедрения." }),
  };
  await anna.plan(p, {
    name: "Новости по понедельникам и четвергам",
    isActive: true,
    schedule: { frequency: "weekly", time: "10:00", weekdays: [1, 4] },
    brief: "Новость продукта за неделю: одна фича, польза для ресторана.",
    topicId: topics.news,
    postTypeId: types.news,
    chunkIds: [chunks.demo],
  });
  await anna.plan(p, {
    name: "Кейс месяца (на паузе)",
    isActive: false,
    schedule: { frequency: "monthly", time: "11:00", monthDay: 1 },
    brief: "Кейс клиента с цифрами.",
    topicId: topics.cases,
    accountIds: [acc.tg, acc.dzen],
  });
  await waitForVideos(anna, p);

  // ---- publications ---------------------------------------------------------------------------
  log("RestoApp: «Зимнее меню» — pending / published / several revisions");
  const winter = await anna.publication(p, "Зимнее меню", [
      { accountId: acc.tg, format: "post", scheduledAt: iso(Date.now() + 2 * DAY), content: "❄️ Зимнее меню за один вечер: RestoApp переносит техкарты, цены и фото в кассу и на сайт сразу.", mediaIds: [m["post-menu-4x5.jpg"]], note: "Коротко, с картинкой меню" },
      { accountId: acc.vk, format: "post", content: "Зимнее меню без ночи в Excel: техкарты, себестоимость и стоп-лист обновляются сами. Как это устроено — в посте.", mediaIds: [m["post-menu-4x5.jpg"]] },
      { accountId: acc.dzen, format: "post", scheduledAt: iso(Date.now() + 3 * DAY), title: "Как обновить меню к зиме за один вечер", content: "Каждую осень ресторан переписывает меню. Разберём, как сделать это за вечер: техкарты, себестоимость, фото, стоп-лист…", mediaIds: [m["banner-wide-16x9.png"]] },
  ]);
  const wv = Object.fromEntries(winter.variants.map((v) => [v.accountId, v.id]));
  // VK: approved → published with a screenshot.
  await anna.approve(wv[acc.vk], "Отлично, публикуйте");
  {
    const ctx = await agent.claimFor(p, "publish", wv[acc.vk]);
    await agent.call("openpost.publish.done", { variantId: wv[acc.vk], taskId: ctx.task.id, externalUrl: "https://vk.com/wall-1_101", screenshotMediaId: m["post-menu-4x5.jpg"] });
  }
  // Dzen: two rounds of changes → revision 3, waiting for review again.
  await anna.requestChanges(wv[acc.dzen], "Сократите вступление и добавьте ссылку на демо в конце.");
  {
    const ctx = await agent.claimFor(p, "revise", wv[acc.dzen]);
    await agent.call("openpost.content.variants.upsert", { variantId: wv[acc.dzen], taskId: ctx.task.id, title: "Зимнее меню за один вечер", content: "Каждую осень ресторан переписывает меню. Вот как уложиться в вечер.\n\nДемо: https://restoapp.example/demo", note: "Сократил вступление, добавил ссылку", submit: true });
  }
  await anna.requestChanges(wv[acc.dzen], "Добавьте пример с цифрами: сколько времени экономится.");
  {
    const ctx = await agent.claimFor(p, "revise", wv[acc.dzen]);
    await agent.call("openpost.content.variants.upsert", { variantId: wv[acc.dzen], taskId: ctx.task.id, title: "Зимнее меню за один вечер", content: "Кафе «Пятёрка» обновило 48 позиций за 3 часа вместо двух дней.\n\nДемо: https://restoapp.example/demo", note: "Добавил пример с цифрами", submit: true });
  }

  log("RestoApp: «Shorts: кухня изнутри» — video notes, scheduled, failed");
  const shorts = await anna.publication(p, "Shorts: кухня изнутри", [
      { accountId: acc.yt, format: "short", title: "Кухня ресторана изнутри", content: "Как экран кухни RestoApp убирает бумажные чеки. #ресторан #кухня", mediaIds: [m["shorts-kitchen-9x16.mp4"]], note: "15 с, 9:16, звук — тон" },
      { accountId: acc.ig, format: "short", content: "Inside a busy kitchen: no more paper tickets with RestoApp KDS.", mediaIds: [m["reels-menu-9x16.mp4"]] },
      { accountId: acc.tt, format: "short", content: "Kitchen display in 15 seconds 👩‍🍳", mediaIds: [m["story-delivery-9x16.mp4"]] },
  ], {});
  const sv = Object.fromEntries(shorts.variants.map((v) => [v.accountId, v.id]));
  // YouTube: notes of every kind, changes requested, the agent answers some notes and submits a new cut.
  const noteIds = [
    await anna.note(sv[acc.yt], { kind: "comment", startSec: 1.5, text: "Слишком долгий первый кадр — начните сразу с кухни" }),
    await anna.note(sv[acc.yt], { kind: "text", startSec: 4, endSec: 7.5, text: "Титр: «Чеки больше не теряются»", props: { fontSize: 7, color: "#FFFFFF", background: "#0D264F", bold: true, x: 50, y: 80 } }),
    await anna.note(sv[acc.yt], { kind: "comment", startSec: 9, endSec: 12, text: "Убрать логотип в углу на этом отрезке", props: { x: 82, y: 8, w: 24, h: 10 } }),
    await anna.note(sv[acc.yt], { kind: "chunk", startSec: 0, text: "Поставьте заставку в самое начало", props: { chunkId: chunks.intro } }),
    await anna.note(sv[acc.yt], { kind: "image", startSec: 12, endSec: 15, text: "Логотип на финале", assetMediaId: m["logo-restoapp.png"], props: { x: 78, y: 10, w: 25 } }),
  ];
  await anna.requestChanges(sv[acc.yt], "Посмотрите правки на таймлайне.");
  {
    const ctx = await video.claimFor(p, "revise", sv[acc.yt]);
    await video.plan(ctx.task.id, VIDEO_STAGES.slice(3), "Перемонтирую по правкам");
    await video.call("openpost.content.variants.upsert", { variantId: sv[acc.yt], taskId: ctx.task.id, title: "Кухня ресторана изнутри", content: "Как экран кухни RestoApp убирает бумажные чеки. #ресторан #кухня", mediaIds: [m["shorts-kitchen-9x16.mp4"]], note: "Новая версия по правкам", submit: false });
    await video.call("openpost.video.notes.resolve", { noteId: noteIds[0], status: "done", reply: "Начинаю сразу с кухни, первый кадр убрал", newStartSec: 0.5 });
    await video.call("openpost.video.notes.resolve", { noteId: noteIds[1], status: "done", reply: "Титр добавлен на 4–7.5 с" });
    await video.call("openpost.video.notes.resolve", { noteId: noteIds[2], status: "declined", reply: "Логотип вшит в исходник, убрать нельзя — нужен другой дубль" });
    await video.call("openpost.video.notes.reply", { noteId: noteIds[3], text: "Заставку ставлю, но она 4 с — сократить до 2?" });
    await video.call("openpost.review.submit", { variantId: sv[acc.yt], taskId: ctx.task.id, comment: "Учёл правки, по логотипу — см. ответ" });
  }
  await anna.note(sv[acc.yt], { kind: "comment", startSec: 6, text: "Титр держится мало, продлите на секунду" });
  // Instagram: approved → queued with the platform's delayed posting.
  await anna.approve(sv[acc.ig]);
  {
    const ctx = await video.claimFor(p, "publish", sv[acc.ig]);
    await video.call("openpost.publish.scheduled", { variantId: sv[acc.ig], taskId: ctx.task.id, scheduledFor: iso(Date.now() + 26 * HOUR), externalUrl: "https://instagram.com/restoapp_example/scheduled/1", note: "Отложенная публикация Instagram" });
  }
  // TikTok: approved → publishing failed, needs a human.
  await anna.approve(sv[acc.tt]);
  {
    const ctx = await video.claimFor(p, "publish", sv[acc.tt]);
    await video.call("openpost.publish.failed", { variantId: sv[acc.tt], taskId: ctx.task.id, reason: "TikTok попросил подтвердить вход по SMS", needsHuman: true });
  }

  log("RestoApp: «Кейс: кафе «Пятёрка»» — publishing / rejected / cancelled");
  const kase = await anna.publication(p, "Кейс: кафе «Пятёрка»", [
      { accountId: acc.tg, format: "post", content: "Кафе «Пятёрка» сократило время отдачи заказа на 30% за месяц с RestoApp. Рассказываем, что поменяли.", mediaIds: [m["post-menu-4x5.jpg"]] },
      { accountId: acc.vk, format: "post", content: "Кейс: −30% к времени отдачи. Что сделали в «Пятёрке».", mediaIds: [] },
      { accountId: acc.gis, format: "post", content: "Мы помогли кафе «Пятёрка» ускорить кухню на 30%.", mediaIds: [] },
  ], {});
  const kv = Object.fromEntries(kase.variants.map((v) => [v.accountId, v.id]));
  await anna.approve(kv[acc.tg]);
  {
    const ctx = await agent.claimFor(p, "publish", kv[acc.tg]);
    await agent.plan(ctx.task.id, [["login", "Вход в Telegram"], ["post", "Публикация"], ["check", "Проверка и скриншот"]], "Публикую в канал");
    await agent.progress(ctx.task.id, "post", "Загружаю картинку в пост", { percent: 55 });
  }
  await anna.gql(`mutation($v: ID!, $c: String) { rejectVariant(variantId: $v, comment: $c) { id } }`, { v: kv[acc.vk], c: "Для ВК этот кейс не подходит" });
  await anna.gql(`mutation($v: ID!, $c: String) { cancelVariant(variantId: $v, comment: $c) { id } }`, { v: kv[acc.gis], c: "В 2ГИС кейсы не публикуем" });

  log("RestoApp: «Баннер: акция −20 %» — image marks");
  const banner = await anna.publication(p, "Баннер: акция −20 %", [
      { accountId: acc.vk, format: "post", content: "Только до конца месяца: −20% на внедрение RestoApp для новых ресторанов.", mediaIds: [m["banner-wide-16x9.png"]] },
      { accountId: acc.tg, format: "story", content: "−20% на внедрение до конца месяца", mediaIds: [m["story-promo-9x16.jpg"]] },
  ], {});
  const bv = Object.fromEntries(banner.variants.map((v) => [v.accountId, v.id]));
  await anna.note(bv[acc.vk], { mediaId: m["banner-wide-16x9.png"], kind: "comment", text: "Логотип крупнее и в левый верхний угол", props: { x: 15, y: 14, w: 22, h: 18 } });
  await anna.note(bv[acc.vk], { mediaId: m["banner-wide-16x9.png"], kind: "text", text: "Сюда текст «−20 %» крупно", props: { x: 55, y: 60, fontSize: 12, color: "#FFFFFF", bold: true } });
  await anna.note(bv[acc.vk], { mediaId: m["banner-wide-16x9.png"], kind: "comment", text: "Проверьте контраст фона" , props: { x: 50, y: 30 } });

  log("RestoApp: human draft and a manual post");
  const draft = await anna.gql(`mutation($i: CreatePublicationInput!) { createPublication(input: $i) { id variants { id accountId } } }`, {
    i: {
      projectId: p,
      name: "Черновик: новогодний пост",
      topicId: topics.news,
      submit: false,
      variants: [
        { accountId: acc.tg, format: "post", content: "Черновик: поздравление с Новым годом и график работы поддержки." },
        { accountId: acc.hn, format: "post", title: "Show HN: open-source restaurant POS", content: "We built an open-source POS for restaurants…" },
      ],
    },
  });
  const hnVariant = (draft.createPublication.variants as Array<{ id: string; accountId: string }>).find((v) => v.accountId === acc.hn)!.id;
  await anna.gql(`mutation($v: ID!) { submitVariant(variantId: $v) { id } }`, { v: hnVariant });
  await anna.approve(hnVariant);
  await anna.gql(`mutation($v: ID!, $u: String!) { markPublishedManually(variantId: $v, externalUrl: $u) { id } }`, { v: hnVariant, u: "https://news.ycombinator.com/item?id=1" });

  // ---- tasks ----------------------------------------------------------------------------------
  log("RestoApp: tasks — done / in work with a question / failed after an answer / cancelled / manual / pending");
  {
    await anna.task({ projectId: p, type: "generate", title: "Пост про доставку из ресторана", instructions: "Расскажите, как подключить доставку за день.", accountIds: [acc.tg, acc.vk], topicId: topics.news });
    const ctx = await agent.claim(p, ["generate"]);
    await agent.plan(ctx.task.id, POST_STAGES, "Сначала пост для Telegram (прототип), ВК — после согласования");
    await agent.progress(ctx.task.id, "draft", "Пишу тексты");
    await agent.progress(ctx.task.id, "submit", "Отправляю на согласование", { percent: 95 });
    const pub = await agent.call<{ id: string; variants: Array<{ id: string }> }>("openpost.content.publications.create", {
      taskId: ctx.task.id,
      name: "Доставка за один день",
      variants: [
        { accountId: acc.tg, content: "🚚 Доставка из ресторана за один день: подключаем агрегаторы и свой сайт в RestoApp.", mediaIds: [m["story-promo-9x16.jpg"]], note: "Прототип: сначала Telegram" },
      ],
    });
    await agent.call("openpost.tasks.complete", { taskId: ctx.task.id, result: { publicationId: pub.id, summary: "прототип для Telegram" } });
  }
  {
    await anna.task({ projectId: p, type: "generate", title: "Видео: как работает экран кухни", instructions: "Shorts 20–30 с, показать путь заказа от кассы до кухни.", accountIds: [acc.yt], topicId: topics.tips, formats: ["video"] });
    const ctx = await video.claim(p, ["generate"]);
    await video.plan(ctx.task.id, VIDEO_STAGES, "Сделаю 25-секундный ролик из 4 сцен с озвучкой");
    await video.progress(ctx.task.id, "script", "Сценарий готов", { stageStatus: "done" });
    await video.progress(ctx.task.id, "voice", "Озвучиваю сцену 2 из 4", { percent: 35 });
    await video.call("openpost.tasks.ask", {
      taskId: ctx.task.id,
      header: "Озвучка",
      question: "Каким голосом озвучить ролик про экран кухни?",
      options: [
        { label: "Женский, спокойный", description: "Как в прошлых роликах" },
        { label: "Мужской, энергичный", description: "Динамичнее для Shorts" },
        { label: "Без голоса, титры", description: "Только музыка и титры" },
      ],
    });
  }
  {
    await anna.task({ projectId: p, type: "generate", title: "Пост к 8 марта", accountIds: [acc.tg], topicId: topics.news });
    const ctx = await agent.claim(p, ["generate"]);
    await agent.plan(ctx.task.id, POST_STAGES, "Сначала уточню формат");
    const q = await agent.call<{ id: string }>("openpost.tasks.ask", {
      taskId: ctx.task.id,
      header: "Формат",
      question: "Делать поздравление или акцию к 8 марта?",
      options: [{ label: "Поздравление" }, { label: "Акция" }],
      // Waits holding the task (a question lets go of it by default), so it can go on after the answer.
      release: false,
    });
    await anna.gql(`mutation($id: ID!, $s: [String!], $t: String) { answerTaskQuestion(id: $id, selected: $s, text: $t) { id } }`, { id: q.id, s: ["Акция"], t: "Скидка 10% на внедрение" });
    await agent.progress(ctx.task.id, "media", "Не удалось сгенерировать картинку: сервис недоступен", { level: "error", stageStatus: "failed" });
    await agent.call("openpost.tasks.fail", { taskId: ctx.task.id, error: "Генератор картинок недоступен (тестовая ошибка)", retry: false });
  }
  {
    const id = await anna.task({ projectId: p, type: "generate", title: "Пост про склад (отменён)", accountIds: [acc.vk] });
    await anna.gql(`mutation($id: ID!) { cancelTask(id: $id) { id } }`, { id });
  }
  await anna.task({ projectId: p, type: "manual", title: "Опубликовать «Show HN» вручную", instructions: "Пост на Hacker News публикует только человек.", accountIds: [acc.hn] });
  await anna.task({ projectId: p, type: "generate", title: "Подборка советов на неделю", instructions: "Три коротких совета для управляющих.", accountIds: [acc.tg, acc.vk, acc.dzen], topicId: topics.tips, prototypeAccountId: acc.tg, publishAt: iso(Date.now() + 3 * DAY) });

  // Dzen stays in work: a revise task held by the agent (variant «generating»), and changes requested on TG.
  log("RestoApp: generating / changes_requested / approved");
  await anna.requestChanges(wv[acc.tg], "Добавьте подпись и ссылку на демо.");
  await anna.requestChanges(wv[acc.dzen], "Заголовок короче, до 50 знаков.");
  {
    const ctx = await agent.claimFor(p, "revise", wv[acc.dzen]);
    await agent.plan(ctx.task.id, [["title", "Новый заголовок"], ["submit", "Отправка"]], "Переписываю заголовок");
    await agent.progress(ctx.task.id, "title", "Подбираю заголовок", { percent: 30 });
  }
  // Approved, the publish task not taken yet.
  await anna.approve(bv[acc.tg], "Сторис ок");
}

async function seedDelivery(anna: Person, agent: Agent): Promise<void> {
  log("Доставка: a smaller project");
  const p = await anna.project({ name: "Доставка", description: "Сервис доставки RestoApp Delivery", timezone: "Europe/Moscow", agentPrompt: "Пишем для гостей ресторанов: коротко и тепло." });
  const ru = await anna.audience(p, { name: "Гости", description: "Те, кто заказывает доставку", language: "ru" });
  const tg = await anna.account(p, { name: "Доставка — Telegram", socialNetwork: "telegram", publishMode: "agent", audienceId: ru });
  const vk = await anna.account(p, { name: "Доставка ВКонтакте", socialNetwork: "vk", publishMode: "agent", audienceId: ru });
  await anna.topic(p, { name: "Акции", color: "#C13584", formats: ["text", "image"] });
  const m = await uploadAll(anna, p, ["story-delivery-9x16.mp4", "story-promo-9x16.jpg"]);
  const pub = await anna.publication(p, "Бесплатная доставка в выходные", [
      { accountId: tg, content: "В эти выходные доставка бесплатно от 1000 ₽ 🚴", mediaIds: [m["story-promo-9x16.jpg"]] },
      { accountId: vk, format: "short", content: "Как мы привозим горячим: 9 секунд с курьером", mediaIds: [m["story-delivery-9x16.mp4"]] },
  ]);
  const v = Object.fromEntries(pub.variants.map((x) => [x.accountId, x.id]));
  await anna.approve(v[tg]);
  const ctx = await agent.claimFor(p, "publish", v[tg]);
  await agent.call("openpost.publish.done", { variantId: v[tg], taskId: ctx.task.id, externalUrl: "https://t.me/delivery_example/7" });
}

async function seedBob(bob: Person): Promise<void> {
  log("Кофейня Бориса (Bob's own project, invisible to Anna)");
  const p = await bob.project({ name: "Кофейня Бориса", description: "Небольшая кофейня у метро", timezone: "Europe/Moscow" });
  const tg = await bob.account(p, { name: "Кофейня — Telegram", socialNetwork: "telegram", publishMode: "agent" });
  const ig = await bob.account(p, { name: "Кофейня Instagram", socialNetwork: "instagram", publishMode: "agent" });
  const m = await uploadAll(bob, p, ["post-menu-4x5.jpg", "reels-menu-9x16.mp4"]);
  const agent = new Agent("bob-agent", await bob.workerKey("Агент Бориса"));
  await bob.publication(p, "Новый сезонный латте", [
      { accountId: tg, content: "☕ Тыквенный латте вернулся!", mediaIds: [m["post-menu-4x5.jpg"]] },
      { accountId: ig, format: "short", content: "Pumpkin latte is back", mediaIds: [m["reels-menu-9x16.mp4"]] },
  ]);
  await bob.task({ projectId: p, type: "generate", title: "Пост про завтраки", accountIds: [tg] });
  const ctx = await agent.claim(p, ["generate"]);
  await agent.plan(ctx.task.id, POST_STAGES, "Пишу пост про завтраки");
  await agent.call("openpost.tasks.ask", { taskId: ctx.task.id, question: "До скольки подаются завтраки?", options: [{ label: "До 12:00" }, { label: "Весь день" }] });
}

async function seedMain(): Promise<void> {
  await createUsers(MAIN_USERS);
  const anna = await Person.signIn("anna@example.com", "anna-dev-2026");
  const bob = await Person.signIn("bob@example.com", "bob-dev-2026");
  const agent = new Agent("claude", await anna.workerKey("smm-content — ноутбук Анны"));
  const video = new Agent("video", await anna.workerKey("Видео-агент"));
  await seedRestoApp(anna, agent, video);
  await seedDelivery(anna, agent);
  await seedBob(bob);
}

// ---- the second server --------------------------------------------------------------------

async function agencyProject(person: Person, agent: Agent, name: string, files: string[], ask: string | null): Promise<void> {
  const p = await person.project({ name, timezone: "Europe/Moscow", description: `${name}: клиент агентства` });
  const aud = await person.audience(p, { name: "Жители района", language: "ru" });
  const tg = await person.account(p, { name: `${name} — Telegram`, socialNetwork: "telegram", publishMode: "agent", audienceId: aud });
  const vk = await person.account(p, { name: `${name} — ВК`, socialNetwork: "vk", publishMode: "agent", audienceId: aud });
  const m = await uploadAll(person, p, files);
  const image = files.find((f) => !f.endsWith(".mp4"));
  const clip = files.find((f) => f.endsWith(".mp4"));
  await person.publication(p, `${name}: пост недели`, [
      { accountId: tg, content: `${name}: что нового на этой неделе`, mediaIds: image ? [m[image]] : [] },
      { accountId: vk, format: clip ? "short" : "post", content: `${name}: короткое видео`, mediaIds: clip ? [m[clip]] : [] },
  ]);
  if (ask) {
    await person.task({ projectId: p, type: "generate", title: `${name}: пост на выходные`, accountIds: [tg] });
    const ctx = await agent.claim(p, ["generate"]);
    await agent.plan(ctx.task.id, POST_STAGES, "Готовлю пост");
    await agent.call("openpost.tasks.ask", { taskId: ctx.task.id, question: ask, options: [{ label: "Да" }, { label: "Нет" }] });
  }
}

async function seedSecond(): Promise<void> {
  await createUsers(SECOND_USERS);
  const anna = await Person.signIn("anna@example.com", "anna-second-2026");
  const carol = await Person.signIn("carol@example.com", "carol-dev-2026");
  const agentA = new Agent("agency", await anna.workerKey("Агент агентства"));
  log("Агентство: Пекарня / Фитнес (Anna), Студия Кэрол (Carol)");
  await agencyProject(anna, agentA, "Агентство: Пекарня", ["post-menu-4x5.jpg", "story-delivery-9x16.mp4"], "Упоминать ли цены на круассаны?");
  await agencyProject(anna, agentA, "Агентство: Фитнес", ["banner-wide-16x9.png"], null);
  const agentC = new Agent("carol", await carol.workerKey("Агент Кэрол"));
  await agencyProject(carol, agentC, "Студия Кэрол", ["story-promo-9x16.jpg", "shorts-kitchen-9x16.mp4"], "Делать пост на английском тоже?");
}

// ---- run ---------------------------------------------------------------------------------

const started = Date.now();
console.log(`Seeding ${BASE} (${PROFILE})`);
(PROFILE === "main" ? seedMain() : seedSecond())
  .then(() => console.log(`Seeded ${BASE} in ${((Date.now() - started) / 1000).toFixed(1)} s`))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
