/*
 * Fixtures for the /v2/kit page and for screen agents while GraphQL v2 is not ready.
 * All timestamps are fixed (FIXTURE_NOW) so SSR and hydration render the same text.
 */
import type {
  MediaDTO,
  PreviewAccount,
  PreviewMedia,
  PublicationDTO,
  ReviewEventDTO,
  RevisionDTO,
  TaskDTO,
  VariantDTO,
} from "./types";
import type { ShellNotification, ShellProject } from "@/components/v2/shell/AppShellV2";

export const FIXTURE_NOW = "2026-11-30T12:00:00.000Z";

function svgDataUri(label: string, from: string, to: string, w = 800, h = 600): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="50%" font-family="sans-serif" font-size="${Math.round(Math.min(w, h) / 9)}" fill="white" text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const FIXTURE_MEDIA: MediaDTO[] = [
  { id: "101", name: "Окрошка", kind: "image", color: ["#f59e0b", "#ef4444"] },
  { id: "102", name: "Лимонад", kind: "image", color: ["#22c55e", "#0ea5e9"] },
  { id: "103", name: "Терраса", kind: "image", color: ["#6366f1", "#ec4899"] },
  { id: "104", name: "Десерт", kind: "image", color: ["#f472b6", "#a855f7"] },
  { id: "105", name: "Шеф", kind: "image", color: ["#14b8a6", "#334155"] },
  { id: "106", name: "Видео меню", kind: "video", color: ["#0f172a", "#7c3aed"] },
].map((m) => ({
  id: m.id,
  projectId: "1",
  variantId: null,
  name: m.name,
  kind: m.kind,
  source: "agent",
  mimeType: m.kind === "video" ? "video/mp4" : "image/svg+xml",
  size: 120_000,
  status: "ready",
  url: m.kind === "video" ? "" : svgDataUri(m.name, m.color[0], m.color[1]),
  previewUrl: m.kind === "video" ? svgDataUri(m.name, m.color[0], m.color[1], 540, 960) : null,
  generationPrompt: null,
  createdAt: "2026-11-30T09:00:00.000Z",
}));

export const FIXTURE_MEDIA_BY_ID: Record<string, PreviewMedia> = Object.fromEntries(
  FIXTURE_MEDIA.map((m) => [m.id, { id: m.id, url: m.url, kind: m.kind as PreviewMedia["kind"], previewUrl: m.previewUrl, name: m.name }]),
);

export const mediaFor = (ids: string[]): PreviewMedia[] => ids.map((id) => FIXTURE_MEDIA_BY_ID[id]).filter(Boolean);

export const FIXTURE_ACCOUNT: PreviewAccount = {
  name: "RestoApp",
  address: "Москва, ул. Пятницкая, 12",
  hours: "Ежедневно 10:00–23:00",
  rating: 4.7,
};

export const SHORT_TEXT = "Летнее меню уже в RestoApp! 🍋 Окрошка на квасе, лимонады и десерты с ягодами. Ждём на террасе каждый день с 12:00.";

export const LONG_TEXT = `Летнее меню уже в RestoApp!

Мы обновили меню к сезону: холодные супы, лёгкие салаты, домашние лимонады и десерты с фермерскими ягодами. Всё готовим из сезонных продуктов, которые закупаем у местных хозяйств каждое утро.

Что попробовать в первую очередь:
— окрошку на домашнем квасе с говяжьим языком;
— салат с печёной свёклой, козьим сыром и малиновым соусом;
— лимонад «Тархун-лайм» и облепиховый морс;
— павлову с клубникой и базиликом.

Летняя терраса открыта ежедневно с 12:00 до 23:00. По будням с 12 до 16 — бизнес-ланч со скидкой 15% на всё летнее меню.

Бронь столиков по телефону или в приложении. Ждём вас!`;

/** ~1300 characters: over the Telegram caption limit with media, fine without. */
export const CAPTION_OVER_TEXT = Array.from({ length: 3 }, () => LONG_TEXT.replace(/\n\n/g, " ")).join(" ").slice(0, 1300);

export const ARTICLE_TITLE = "Летнее меню 2026: что приготовили шеф и фермеры";

export const ARTICLE_TEXT = `${LONG_TEXT}

Как появилось меню. Шеф-повар RestoApp неделю ездил по фермам Подмосковья и выбирал продукты: клубнику из Дмитрова, зелень из Коломны, молочные продукты из Можайска.

Почему холодные супы. Летом гости чаще заказывают лёгкие блюда, и окрошка второй год подряд становится хитом. В этом году к классике мы добавили вариант на кефире и вегетарианскую версию.

Что дальше. В июле добавим гриль-меню на террасе и ужины от шефа по пятницам.`;

// ---- variant / revisions / events --------------------------------------------------------

const baseVariant: VariantDTO = {
  id: "501",
  publicationId: "182",
  accountId: "11",
  status: "pending_review",
  content: SHORT_TEXT,
  mediaIds: ["101", "102", "103"],
  scheduledAt: "2026-12-01T07:00:00.000Z",
  currentRevisionId: "9003",
  currentRevisionNumber: 3,
  approvedRevisionId: null,
  approvedAt: null,
  approvedByUserId: null,
  externalUrl: null,
  screenshotMediaId: null,
  publishedAt: null,
  platformScheduledAt: null,
  publishMode: "agent",
  errorReason: null,
  needsHuman: false,
  openTaskId: null,
};

export function fixtureVariant(patch: Partial<VariantDTO> = {}): VariantDTO {
  return { ...baseVariant, ...patch };
}

export const FIXTURE_REVISIONS: RevisionDTO[] = [
  {
    id: "9001",
    variantId: "501",
    number: 1,
    title: null,
    content:
      "🔥🔥 Встречайте летнее меню в RestoApp!!! 🍋🍓 Окрошка на квасе, освежающие домашние лимонады, лёгкие салаты и десерты с ягодами. Приходите на нашу уютную террасу — мы открыты каждый день с 12:00 до 23:00! 😍",
    mediaIds: ["101", "102"],
    authorType: "agent",
    authorUserId: null,
    authorWorkerId: "7",
    note: "Первая версия по заданию",
    createdAt: "2026-11-30T07:02:00.000Z",
  },
  {
    id: "9002",
    variantId: "501",
    number: 2,
    title: null,
    content: "Летнее меню уже в RestoApp! Окрошка на квасе, лимонады и десерты с ягодами. Ждём на террасе каждый день с 12:00.",
    mediaIds: ["101", "102", "104"],
    authorType: "agent",
    authorUserId: null,
    authorWorkerId: "7",
    note: "Сократил, убрал эмодзи, добавил фото десерта",
    createdAt: "2026-11-30T08:15:00.000Z",
  },
  {
    id: "9003",
    variantId: "501",
    number: 3,
    title: null,
    content: SHORT_TEXT,
    mediaIds: ["101", "102", "103"],
    authorType: "user",
    authorUserId: 1,
    authorWorkerId: null,
    note: null,
    createdAt: "2026-11-30T09:09:00.000Z",
  },
];

let eventId = 1;
function ev(p: Partial<ReviewEventDTO> & Pick<ReviewEventDTO, "action" | "createdAt" | "actorType">): ReviewEventDTO {
  return {
    id: String(eventId++),
    variantId: "501",
    revisionId: null,
    fromStatus: null,
    toStatus: null,
    comment: null,
    userId: null,
    workerId: null,
    taskId: null,
    data: {},
    ...p,
  };
}

export const FIXTURE_EVENTS: ReviewEventDTO[] = [
  ev({ action: "created", actorType: "agent", workerId: "7", revisionId: "9001", toStatus: "generating", createdAt: "2026-11-30T07:02:00.000Z" }),
  ev({ action: "submitted", actorType: "agent", workerId: "7", revisionId: "9001", fromStatus: "generating", toStatus: "pending_review", createdAt: "2026-11-30T07:03:00.000Z" }),
  ev({
    action: "changes_requested",
    actorType: "user",
    userId: 1,
    revisionId: "9001",
    fromStatus: "pending_review",
    toStatus: "changes_requested",
    comment: "Короче, без эмодзи. Добавь фото десерта.",
    createdAt: "2026-11-30T07:40:00.000Z",
  }),
  ev({ action: "revision_added", actorType: "agent", workerId: "7", revisionId: "9002", createdAt: "2026-11-30T08:15:00.000Z" }),
  ev({ action: "submitted", actorType: "agent", workerId: "7", revisionId: "9002", fromStatus: "changes_requested", toStatus: "pending_review", createdAt: "2026-11-30T08:16:00.000Z" }),
  ev({ action: "revision_added", actorType: "user", userId: 1, revisionId: "9003", comment: "Поправил текст и фото", createdAt: "2026-11-30T09:09:00.000Z" }),
  ev({ action: "approved", actorType: "user", userId: 1, revisionId: "9003", fromStatus: "pending_review", toStatus: "approved", createdAt: "2026-11-30T09:10:00.000Z" }),
  ev({ action: "approval_revoked", actorType: "user", userId: 1, revisionId: "9003", fromStatus: "approved", toStatus: "pending_review", comment: "Перенесём на завтра", createdAt: "2026-11-30T09:30:00.000Z" }),
  ev({ action: "approved", actorType: "user", userId: 1, revisionId: "9003", fromStatus: "pending_review", toStatus: "approved", createdAt: "2026-11-30T09:45:00.000Z" }),
  ev({ action: "publish_started", actorType: "agent", workerId: "7", revisionId: "9003", fromStatus: "approved", toStatus: "publishing", createdAt: "2026-11-30T10:00:00.000Z" }),
  ev({
    action: "publish_failed",
    actorType: "agent",
    workerId: "7",
    revisionId: "9003",
    fromStatus: "publishing",
    toStatus: "failed",
    data: { reason: "Капча при входе" },
    createdAt: "2026-11-30T10:01:00.000Z",
  }),
  ev({ action: "reassigned", actorType: "user", userId: 1, comment: "Передал agent-02", createdAt: "2026-11-30T10:20:00.000Z" }),
  ev({
    action: "published",
    actorType: "agent",
    workerId: "8",
    revisionId: "9003",
    fromStatus: "publishing",
    toStatus: "published",
    data: { externalUrl: "https://example.com/post/182" },
    createdAt: "2026-11-30T10:25:00.000Z",
  }),
];

export const FIXTURE_USER_NAMES: Record<string, string> = { 1: "Иван" };
export const FIXTURE_WORKER_NAMES: Record<string, string> = { 7: "agent-01", 8: "agent-02" };

// ---- tasks / publication -----------------------------------------------------------------

export const FIXTURE_TASKS: TaskDTO[] = (["generate", "revise", "publish", "update_listing"] as const).map((type, i) => ({
  id: String(300 + i),
  projectId: "1",
  type,
  status: (["claimed", "pending", "done", "failed"] as const)[i],
  title: ["Статья недели", "Доработать VK", "Опубликовать анонс", "Обновить часы работы"][i],
  instructions: null,
  planId: i === 0 ? "4" : null,
  publicationId: "182",
  variantId: i === 0 ? null : "501",
  accountIds: ["11"],
  payload: {},
  runAt: "2026-11-30T10:00:00.000Z",
  workerId: i === 0 ? "7" : null,
  assignedWorkerId: null,
  claimedAt: i === 0 ? "2026-11-30T11:48:00.000Z" : null,
  lockedUntil: null,
  attempt: 1,
  maxAttempts: 3,
  result: null,
  lastError: i === 3 ? "Капча при входе" : null,
  createdAt: "2026-11-30T09:00:00.000Z",
  finishedAt: null,
}));

export const FIXTURE_PUBLICATION: PublicationDTO = {
  id: "182",
  projectId: "1",
  name: "Анонс летнего меню",
  topicId: "2",
  scheduledAt: "2026-12-01T07:00:00.000Z",
  rollup: "in_progress",
  variants: [
    fixtureVariant({ id: "501", accountId: "11" }),
    fixtureVariant({ id: "502", accountId: "12", status: "approved", approvedRevisionId: "9003" }),
    fixtureVariant({ id: "503", accountId: "13", status: "changes_requested" }),
  ],
};

// ---- shell -------------------------------------------------------------------------------

export const FIXTURE_PROJECTS: ShellProject[] = [
  { id: "1", name: "RestoApp", attention: 1 },
  { id: "2", name: "Кофе Хаус" },
  { id: "3", name: "Webest Digital" },
];

export const FIXTURE_NOTIFICATIONS: ShellNotification[] = [
  {
    id: "1",
    kind: "review_pending",
    title: "VK · Анонс летнего меню ждёт согласования",
    description: "Ревизия 3 от agent-01",
    href: "/project/1/publication/182/variant/501",
    createdAt: "2026-11-30T10:00:00.000Z",
  },
  {
    id: "2",
    kind: "publish_failed",
    title: "Дзен: публикация не удалась",
    description: "Капча при входе",
    href: "/project/1/published",
    createdAt: "2026-11-30T09:00:00.000Z",
  },
  {
    id: "3",
    kind: "agent_offline",
    title: "agent-02 не в сети",
    description: "Последний контакт 2 часа назад",
    href: "/agents",
    createdAt: "2026-11-30T08:00:00.000Z",
  },
  {
    id: "4",
    kind: "plan_failed",
    title: "План «Блог: экспертная» не запустился",
    href: "/project/1/plans",
    createdAt: "2026-11-29T08:00:00.000Z",
    read: true,
  },
];
