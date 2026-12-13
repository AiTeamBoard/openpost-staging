import { VARIANT_FORMATS, type SocialNetwork, type VariantFormat } from "../models/enums.js";
import { WorkflowError } from "./workflow/contracts.js";

/**
 * Variant formats per platform (post / short / video / story / video_note), shared by GraphQL (UI),
 * MCP (agent), the readiness check and OpenPost's sender. Web twin of the labels:
 * app-openpost-web/web/src/v2/formats.ts — the list of formats per network comes from the server
 * (`Account.formats`), so only this table decides which formats a network has.
 */

/** The first format of a network is its default. Networks not listed have only `post`. */
export const NETWORK_FORMATS: Partial<Record<SocialNetwork, readonly VariantFormat[]>> = {
  telegram: ["post", "short", "video_note", "story"],
  max: ["post"],
  vk: ["post", "short", "video", "story"],
  ok: ["post", "short", "story"],
  instagram: ["post", "short", "story"],
  facebook: ["post", "short", "story"],
  tiktok: ["short", "post"],
  youtube: ["short", "video"],
  dzen: ["post", "article", "short", "video"],
  threads: ["post", "thread"],
  linkedin: ["post", "video"],
  twitter: ["post", "thread", "video"],
  rutube: ["video", "short"],
  pinterest: ["post", "video"],
  // Articles: `post` stays valid for variants written before the article format existed.
  devto: ["article", "post"],
  medium: ["article", "post"],
  vc: ["article", "post"],
  sostav: ["article", "post"],
  tenchat: ["article", "post"],
  workspace: ["article", "post"],
  tbank: ["article", "post"],
  teletype: ["article", "post"],
  pikabu: ["article", "post"],
  // Link submissions: Hacker News has only a link (or a text post), Reddit a text post or a link.
  hackernews: ["link", "post"],
  // Post only everywhere: Postmypost's own channel pages (help.postmypost.io/docs/channels/<network>,
  // checked 2026-12-03) show no Story/Short/Video post type for these, just a regular post.
  // Bluesky: a post (text, ≤ 4 photos, a link card), a chain of posts, and a video post (≤ 10 min).
  bluesky: ["post", "thread", "video"],
  mastodon: ["post"],
  discord: ["post"],
  tumblr: ["post"],
  viber: ["post"],
  bitrix24: ["post"],
  reddit: ["post", "link"],
};

/** Russian names; `short` and `story` are called differently on each platform. */
const SHORT_NAMES: Partial<Record<SocialNetwork, string>> = {
  youtube: "Shorts",
  instagram: "Reels",
  facebook: "Reels",
  vk: "Клип",
  ok: "Клип",
  dzen: "Ролик",
  rutube: "Shorts",
  tiktok: "Видео TikTok",
  // Telegram has no Shorts: its `short` is a vertical video in a channel post.
  telegram: "Вертикальное видео",
  max: "Шортс",
};
const BASE_NAMES: Record<VariantFormat, string> = {
  post: "Пост",
  short: "Шортс",
  video: "Видео",
  story: "Сторис",
  video_note: "Кружок",
  article: "Статья",
  link: "Ссылка",
  thread: "Цепочка",
};

export function formatsOf(network: string): VariantFormat[] {
  return [...(NETWORK_FORMATS[network as SocialNetwork] ?? ["post"])];
}

export function defaultFormat(network: string): VariantFormat {
  return formatsOf(network)[0];
}

export function formatLabel(network: string, format: VariantFormat): string {
  if (format === "short") return SHORT_NAMES[network as SocialNetwork] ?? BASE_NAMES.short;
  return BASE_NAMES[format];
}

export function isVariantFormat(value: unknown): value is VariantFormat {
  return typeof value === "string" && (VARIANT_FORMATS as readonly string[]).includes(value);
}

/** Stored value → format (unknown / null = post). */
export function normalizeFormat(value: unknown): VariantFormat {
  return isVariantFormat(value) ? value : "post";
}

/**
 * Validates a requested format for a network. `undefined`/null → the network's default; a format the
 * network lacks → VALIDATION naming the allowed ones.
 */
export function formatFor(network: string, value: unknown, field = "format"): VariantFormat {
  if (value === undefined || value === null || value === "") return defaultFormat(network);
  if (!isVariantFormat(value)) {
    throw new WorkflowError("VALIDATION", `${field} must be one of: ${VARIANT_FORMATS.join(", ")}`, { field });
  }
  const allowed = formatsOf(network);
  if (!allowed.includes(value)) {
    throw new WorkflowError("VALIDATION", `${network} has no ${value} format; allowed: ${allowed.join(", ")}`, {
      field,
      allowed,
    });
  }
  return value;
}

/** The human's per-account choice of format (`payload.variantFormats`, a plan's `variantFormats`). */
export function variantFormatsOf(value: unknown): Record<string, VariantFormat> {
  const raw = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, VariantFormat] => isVariantFormat(e[1])));
}

/** What the agent reads about a format (MCP descriptions, task context). */
export const FORMAT_GUIDE =
  "Variant `format`: post = a regular feed post; short = one vertical 9:16 video with a short caption " +
  "(YouTube Shorts, Reels, VK/OK Клипы, TikTok, a vertical video in Telegram/MAX); video = one regular video; " +
  "story = one photo or vertical video, lives 24 h; video_note = Telegram «кружок»: one square video ≤ 60 s, " +
  "no caption (any text goes as a separate message); article = a long text with a title, an optional cover and " +
  "sections (dev.to, Medium, vc.ru, Sostav, Дзен, TenChat; the video, if any, only embedded in the body); " +
  "link = a submission of one link with a title (Hacker News, Reddit); thread = a chain of short posts split by " +
  "empty lines (Bluesky, Threads, X). Omit to use the account's default (its first format). " +
  "Some platforms show only part of the frame — the format's `safeField` (task `accounts[].safeFields`, " +
  "`openpost.video.probe`): Telegram has no Shorts, its vertical video shows in the channel feed as the centre " +
  "square of the 9:16 frame (autoplay, no sound) and as a whole only after a tap — compose for both views.";

// ---- safe field: the part of the frame the platform shows -----------------------------------

export type FieldShape = "square" | "circle";

/**
 * Where a platform crops the picture. The field is always centred and as large as the frame's shorter
 * side, so it depends on the frame only through its proportions. Outside the field the video is still
 * there (seen when it is opened full screen), it just is not what the feed shows.
 */
export const SAFE_FIELDS: Partial<Record<SocialNetwork, Partial<Record<VariantFormat, FieldShape>>>> = {
  // Telegram's channel feed shows a tall video in a near-square window (measured on a phone: the middle ~64 % of
  // a 9:16 frame); the square is the stricter, client-independent choice. A «кружок» is a circle in its square.
  telegram: { short: "square", video_note: "circle" },
};

/** The frame a format is made in when the real video is not known yet. */
const CANONICAL_FRAME: Partial<Record<VariantFormat, { width: number; height: number }>> = {
  short: { width: 1080, height: 1920 },
  video_note: { width: 640, height: 640 },
};

export interface SafeField {
  shape: FieldShape;
  /** The field's box in % of the frame, top-left corner + size (a circle: the square it is inscribed in). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The same in pixels of the frame it was computed for. */
  px: { x: number; y: number; w: number; h: number; frameWidth: number; frameHeight: number };
}

export function fieldShapeOf(network: string, format: VariantFormat): FieldShape | null {
  return SAFE_FIELDS[network as SocialNetwork]?.[format] ?? null;
}

/** The field box for a frame (centred, side = the shorter side). */
export function fieldBox(shape: FieldShape, frameWidth: number, frameHeight: number): SafeField {
  const side = Math.min(frameWidth, frameHeight);
  const left = Math.round((frameWidth - side) / 2);
  const top = Math.round((frameHeight - side) / 2);
  const pct = (n: number, of: number) => Math.round((n / of) * 10000) / 100;
  return {
    shape,
    x: pct(left, frameWidth),
    y: pct(top, frameHeight),
    w: pct(side, frameWidth),
    h: pct(side, frameHeight),
    px: { x: left, y: top, w: side, h: side, frameWidth, frameHeight },
  };
}

/** The field of a format on a network, for the real frame size (or the format's usual one); null = no crop. */
export function safeFieldOf(network: string, format: VariantFormat, size?: { width?: number | null; height?: number | null }): SafeField | null {
  const shape = fieldShapeOf(network, format);
  if (!shape) return null;
  const canon = CANONICAL_FRAME[format] ?? { width: 1080, height: 1920 };
  const width = size?.width && size.height ? size.width : canon.width;
  const height = size?.width && size.height ? size.height : canon.height;
  return fieldBox(shape, width, height);
}

/** Fields of every format the network has (in the format's usual frame): `{ short: …, video_note: … }`. */
export function safeFieldsOf(network: string): Partial<Record<VariantFormat, SafeField & { guide: string }>> {
  const out: Partial<Record<VariantFormat, SafeField & { guide: string }>> = {};
  for (const format of formatsOf(network)) {
    const field = safeFieldOf(network, format);
    if (field) out[format] = { ...field, guide: fieldGuide(network, field) };
  }
  return out;
}

const NETWORK_NAMES: Partial<Record<SocialNetwork, string>> = { telegram: "Telegram" };

/** The brief for whoever makes the video (English: the agent reads it). */
export function fieldGuide(network: string, field: SafeField): string {
  const name = NETWORK_NAMES[network as SocialNetwork] ?? network;
  const { px } = field;
  if (field.shape === "circle") {
    return (
      `${name} cuts a circle of diameter ${px.w} px out of the ${px.frameWidth}×${px.frameHeight} frame; the corners are not shown. ` +
      "Keep the face / the main subject and any text well inside the circle."
    );
  }
  const tall = px.frameHeight > px.frameWidth;
  const axis = tall ? "y" : "x";
  const from = tall ? px.y : px.x;
  const to = from + px.w;
  const full = tall ? px.frameHeight : px.frameWidth;
  return (
    `${name} shows in the feed (autoplay, no sound) only the centre ${px.w}×${px.h} square of the ${px.frameWidth}×${px.frameHeight} ` +
    `frame (${axis} ${from}–${to} px); the rest is seen only after the viewer opens the video. Inside the field: the opening frame, ` +
    "the headline and the main picture of every scene, so it looks finished on its own. Outside it " +
    `(${axis} 0–${from} and ${to}–${full} px): the background (it must fill the whole frame), captions / subtitles, a logo — nothing the viewer needs before opening.`
  );
}

/** One line for the human (readiness check). */
function fieldNote(network: string, field: SafeField): string {
  const name = NETWORK_NAMES[network as SocialNetwork] ?? network;
  const { px } = field;
  if (field.shape === "circle") return `${name}: кружок обрезает кадр по кругу, углы не видны. Лицо и главное держите внутри круга`;
  const tall = px.frameHeight > px.frameWidth;
  const range = tall ? `от ${px.y} до ${px.y + px.h} px по высоте` : `от ${px.x} до ${px.x + px.w} px по ширине`;
  return `${name} в ленте показывает только центральный квадрат кадра (${px.w}×${px.h}, ${range}). Заголовок и главное — внутри, фон на весь кадр, титры можно за полем`;
}

// ---- readiness: does the content fit the format ------------------------------------------

export interface ReadinessCheck {
  ok: boolean;
  /** error = will not go out; warning = goes out, but not as intended; info = just a note. */
  level: "error" | "warning" | "info";
  text: string;
}

export interface FormatMedia {
  kind: string;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  /** Bytes (0/undefined = unknown). */
  size?: number | null;
  name?: string;
}

/** Telegram and the rest: caption limits under a single media. */
const CAPTION_LIMIT: Partial<Record<SocialNetwork, number>> = { telegram: 1024 };
const STORY_CAPTION_LIMIT: Partial<Record<SocialNetwork, number>> = { telegram: 2048 };

/**
 * Media requirements per network and format. Numbers: the platforms' public limits as collected in
 * Postmypost's help «Требования и ограничения» (help.postmypost.io/docs/channels/<network>/requirements-and-limitations,
 * read 2026-12-03), unless a comment says otherwise. `soft` = the source is unsure or the platform moves
 * the limit: a warning, not an error.
 */
export interface MediaSpec {
  videoMinSec?: number;
  videoMaxSec?: number;
  videoMaxMB?: number;
  imageMaxMB?: number;
  /** Any attached file (Discord). */
  fileMaxMB?: number;
  maxImages?: number;
  /** Photos and a video can't share one post (X). */
  noMix?: boolean;
  maxHashtags?: number;
  soft?: boolean;
}

export const MEDIA_SPECS: Partial<Record<SocialNetwork, Partial<Record<VariantFormat, MediaSpec>>>> = {
  // Telegram Bot API (core.telegram.org/bots/api, 2026-12-13): photo ≤ 10 MB, other files ≤ 50 MB. Video note ≤ 60 s: contentChecks.
  telegram: { post: { imageMaxMB: 10, videoMaxMB: 50 }, short: { videoMaxMB: 50 }, story: { videoMaxSec: 60 } },
  // VK (dev.vk.com, 2026-12-13): clip 3 s – 3 min, ≤ 1 GB; story ≤ 15 s, ≤ 10 MB, 720×1280.
  vk: { short: { videoMinSec: 3, videoMaxSec: 180, videoMaxMB: 1024 }, story: { videoMaxSec: 15, imageMaxMB: 10 } },
  ok: { story: { videoMaxSec: 60, soft: true } },
  max: { post: { videoMaxSec: 300, videoMaxMB: 50, maxImages: 12 } },
  // YouTube Shorts: Postmypost says ≤ 60 s; YouTube allows up to 3 min since Oct 2024 (support.google.com/youtube/answer/15424877).
  youtube: { short: { videoMaxSec: 180 } },
  // Rutube Shorts: vertical, 2 s – 3 min (research notes 2026-12-13, soft: no official help page).
  rutube: { video: { videoMaxSec: 5 * 3600, videoMaxMB: 25 * 1024 }, short: { videoMinSec: 2, videoMaxSec: 180, soft: true } },
  tiktok: { short: { videoMaxSec: 600 } },
  instagram: {
    // Content Publishing API (developers.facebook.com, 2026-12-13): carousel ≤ 20, JPEG only for photos, caption 2200.
    post: { videoMinSec: 3, videoMaxSec: 15 * 60, videoMaxMB: 300, imageMaxMB: 8, maxImages: 20, maxHashtags: 30 },
    short: { videoMinSec: 3, videoMaxSec: 15 * 60, videoMaxMB: 300, maxHashtags: 30 },
    story: { imageMaxMB: 8 },
  },
  facebook: {
    post: { videoMaxSec: 240 * 60, videoMaxMB: 4096 },
    short: { videoMaxSec: 90 },
    story: { videoMaxSec: 120 },
  },
  threads: { post: { maxImages: 20, imageMaxMB: 8, videoMaxSec: 300, videoMaxMB: 1024 } },
  // X API docs (2026-12-13): photo ≤ 5 MB, video ≤ 20 min / 512 MB. 140 s was the direct-message limit.
  twitter: { post: { maxImages: 4, imageMaxMB: 5, videoMaxSec: 20 * 60, videoMaxMB: 512, noMix: true, soft: true }, video: { videoMaxSec: 20 * 60, videoMaxMB: 512, soft: true } },
  // LinkedIn: up to 20 images in a post; video 30 min by Videos API (the numbers come from search results — soft).
  linkedin: { post: { maxImages: 20, videoMinSec: 3, videoMaxSec: 1800, soft: true }, video: { videoMinSec: 3, videoMaxSec: 1800, soft: true } },
  // Pinterest help: organic video ≤ 5 min (15 min is for ads).
  pinterest: { post: { videoMinSec: 4, videoMaxSec: 300, videoMaxMB: 1024 }, video: { videoMinSec: 4, videoMaxSec: 300, videoMaxMB: 1024 } },
  // Bluesky lexicon / app source (2026-12-13): image blob ≤ 2 MB, video ≤ 10 min / 300 MB, ≤ 4 images.
  bluesky: { post: { maxImages: 4, imageMaxMB: 2, videoMinSec: 1, videoMaxSec: 600, videoMaxMB: 300 }, video: { videoMinSec: 1, videoMaxSec: 600, videoMaxMB: 300 } },
  mastodon: { post: { maxImages: 4, imageMaxMB: 8, videoMaxMB: 40, soft: true } },
  // Free Discord accounts: 20 MB per file since August 2026.
  discord: { post: { fileMaxMB: 20, soft: true } },
  // Viber (developers.viber.com): one media per message, picture JPEG ≤ 1 MB, video ≤ 50 MB / 180 s.
  viber: { post: { maxImages: 1, imageMaxMB: 1, videoMaxSec: 180, videoMaxMB: 50 } },
  tumblr: { post: { imageMaxMB: 20, videoMaxSec: 600, videoMaxMB: 500 } },
  reddit: { post: { imageMaxMB: 20, videoMaxSec: 15 * 60, videoMaxMB: 1024 } },
};

const MB = 1024 * 1024;

/** Sizes, durations, counts and hashtags against MEDIA_SPECS. */
export function specChecks(network: string, format: VariantFormat, input: { text: string; media: FormatMedia[] }): ReadinessCheck[] {
  // thread and article are posts as far as files go
  const specs = MEDIA_SPECS[network as SocialNetwork];
  const spec = specs?.[format] ?? (format === "thread" || format === "article" ? specs?.post : undefined);
  if (!spec) return [];
  const level: ReadinessCheck["level"] = spec.soft ? "warning" : "error";
  const out: ReadinessCheck[] = [];
  const fail = (text: string) => out.push({ ok: false, level, text });
  const label = (m: FormatMedia) => (m.name ? `«${m.name}»` : m.kind === "video" ? "Видео" : "Файл");
  const images = input.media.filter(isImage);
  const videos = input.media.filter(isVideo);
  if (spec.maxImages !== undefined && images.length > spec.maxImages) fail(`Не больше ${spec.maxImages} фото в посте (сейчас ${images.length})`);
  if (spec.noMix && images.length > 0 && videos.length > 0) fail("Фото и видео нельзя смешивать в одном посте");
  for (const v of videos) {
    const sec = v.durationSec ?? 0;
    if (spec.videoMaxSec && sec > spec.videoMaxSec) fail(`${label(v)}: дольше ${fmtSec(spec.videoMaxSec)} (${fmtSec(sec)})`);
    if (spec.videoMinSec && sec > 0 && sec < spec.videoMinSec) fail(`${label(v)}: короче ${spec.videoMinSec} с`);
    if (spec.videoMaxMB && (v.size ?? 0) > spec.videoMaxMB * MB) fail(`${label(v)}: больше ${fmtMB(spec.videoMaxMB)} (${fmtMB((v.size ?? 0) / MB)})`);
  }
  for (const i of images) {
    if (spec.imageMaxMB && (i.size ?? 0) > spec.imageMaxMB * MB) fail(`${label(i)}: фото больше ${spec.imageMaxMB} МБ`);
  }
  if (spec.fileMaxMB) {
    for (const m of input.media) if ((m.size ?? 0) > spec.fileMaxMB * MB) fail(`${label(m)}: файл больше ${spec.fileMaxMB} МБ`);
  }
  if (spec.maxHashtags !== undefined) {
    const tags = input.text.match(/(^|\s)#[\p{L}\p{N}_]+/gu)?.length ?? 0;
    if (tags > spec.maxHashtags) fail(`Не больше ${spec.maxHashtags} хештегов (сейчас ${tags})`);
  }
  return out;
}

function fmtSec(sec: number): string {
  if (sec < 120) return `${Math.round(sec)} с`;
  if (sec < 7200) return `${Math.round(sec / 60)} мин`;
  return `${Math.round(sec / 3600)} ч`;
}
function fmtMB(mb: number): string {
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} ГБ` : `${Math.round(mb)} МБ`;
}

const chars = (s: string) => Array.from(s).length;
const isVideo = (m: FormatMedia) => m.kind === "video" || m.mimeType.startsWith("video/");
const isImage = (m: FormatMedia) => m.kind === "image" || m.mimeType.startsWith("image/");
const ratio = (m: FormatMedia) => (m.width && m.height ? m.width / m.height : null);

/** Content requirements of the format (media count, orientation, duration, caption length). */
export function contentChecks(
  network: string,
  format: VariantFormat,
  input: { text: string; title?: string | null; media: FormatMedia[] },
): ReadinessCheck[] {
  const out: ReadinessCheck[] = [];
  const name = formatLabel(network, format);
  const text = [input.title?.trim(), input.text.trim()].filter(Boolean).join("\n\n");
  const { media } = input;
  const videos = media.filter(isVideo);
  const images = media.filter(isImage);

  if (format === "post") {
    if (!text && media.length === 0) out.push({ ok: false, level: "error", text: "Пустой пост: нет ни текста, ни медиа" });
    else out.push({ ok: true, level: "info", text: media.length ? `Пост: текст и ${media.length} медиа` : "Пост: только текст" });
    out.push(...specChecks(network, format, { text, media }));
    return out;
  }

  if (format === "article") {
    if (!input.title?.trim()) out.push({ ok: false, level: "error", text: "Статья: нужен заголовок" });
    if (!input.text.trim()) out.push({ ok: false, level: "error", text: "Статья: нет текста" });
    if (videos.length > 0 && images.length === 0) out.push({ ok: false, level: "warning", text: "Обложка статьи — картинка: видео в обложку не ставят, его вставляют в текст ссылкой" });
    if (media.length === 0) out.push({ ok: true, level: "info", text: "У статьи нет обложки — в ленте она выйдет без картинки" });
    else out.push({ ok: true, level: "info", text: `Статья: ${media.length} медиа, первая картинка — обложка` });
    out.push(...specChecks(network, format, { text, media }));
    return out;
  }

  if (format === "link") {
    if (!input.title?.trim()) out.push({ ok: false, level: "error", text: "Ссылка: нужен заголовок" });
    if (!/https?:\/\/\S+/.test(input.text)) out.push({ ok: false, level: "error", text: "Ссылка: в тексте нет адреса (https://…)" });
    if (media.length > 0) out.push({ ok: false, level: "warning", text: "У поста-ссылки нет картинок: платформа покажет только заголовок и адрес" });
    return out;
  }

  if (format === "thread") {
    const parts = input.text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) out.push({ ok: false, level: "warning", text: "Цепочка: меньше двух частей — разделите текст пустой строкой" });
    else out.push({ ok: true, level: "info", text: `Цепочка из ${parts.length} постов` });
    out.push(...specChecks(network, format, { text, media }));
    return out;
  }

  if (format === "short" || format === "video" || format === "video_note") {
    if (videos.length === 0) {
      out.push({ ok: false, level: "error", text: `${name}: нужно видео` });
      return out;
    }
    if (media.length > 1) out.push({ ok: false, level: "error", text: `${name}: только одно видео, сейчас медиа — ${media.length}` });
    else out.push({ ok: true, level: "info", text: `${name}: одно видео` });
    const v = videos[0];
    const r = ratio(v);
    if (format === "short") {
      if (r === null) out.push({ ok: true, level: "info", text: "Пропорции видео ещё не известны (файл обрабатывается)" });
      else if (r > 0.6) out.push({ ok: false, level: "warning", text: `Видео не вертикальное (${v.width}×${v.height}), для шортса нужно 9:16` });
      else out.push({ ok: true, level: "info", text: `Вертикальное видео ${v.width}×${v.height}` });
    }
    const field = safeFieldOf(network, format, v);
    if (field) out.push({ ok: true, level: "info", text: fieldNote(network, field) });
    if (format === "video_note") {
      if (r !== null && Math.abs(r - 1) > 0.02) out.push({ ok: false, level: "warning", text: `Кружок квадратный: видео ${v.width}×${v.height} будет обрезано` });
      if (v.durationSec && v.durationSec > 60) out.push({ ok: false, level: "error", text: `Кружок не длиннее 60 с (${Math.round(v.durationSec)} с)` });
      if (text) out.push({ ok: true, level: "info", text: "У кружка нет подписи: текст уйдёт отдельным сообщением" });
    }
  }

  if (format === "story") {
    if (media.length === 0) {
      out.push({ ok: false, level: "error", text: "Сторис: нужно фото или видео" });
      return out;
    }
    if (media.length > 1) out.push({ ok: false, level: "error", text: `Сторис: только один файл, сейчас медиа — ${media.length}` });
    const m = media[0];
    if (!isVideo(m) && !isImage(m)) out.push({ ok: false, level: "error", text: "Сторис: файл должен быть фото или видео" });
    const r = ratio(m);
    if (r !== null && r > 0.6) out.push({ ok: false, level: "warning", text: `Сторис вертикальная 9:16, а файл ${m.width}×${m.height}` });
    const limit = STORY_CAPTION_LIMIT[network as SocialNetwork];
    if (limit && chars(text) > limit) out.push({ ok: false, level: "error", text: `Подпись к сторис длиннее ${limit} символов (${chars(text)})` });
    out.push(...specChecks(network, format, { text, media }));
    if (!out.some((c) => !c.ok)) out.push({ ok: true, level: "info", text: `Сторис: ${isVideo(m) ? "видео" : "фото"}` });
    return out;
  }

  out.push(...specChecks(network, format, { text, media }));
  const caption = CAPTION_LIMIT[network as SocialNetwork];
  if ((format === "short" || format === "video") && caption && chars(text) > caption) {
    out.push({ ok: false, level: "warning", text: `Подпись длиннее ${caption} символов (${chars(text)}): остаток уйдёт ответом на видео` });
  }
  return out;
}
