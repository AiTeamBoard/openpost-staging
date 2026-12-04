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
  dzen: ["post", "short", "video"],
  threads: ["post"],
  linkedin: ["post", "video"],
  twitter: ["post", "video"],
  rutube: ["video", "short"],
  pinterest: ["post", "video"],
  // Post only everywhere: Postmypost's own channel pages (help.postmypost.io/docs/channels/<network>,
  // checked 2026-12-03) show no Story/Short/Video post type for these, just a regular post.
  bluesky: ["post"],
  mastodon: ["post"],
  discord: ["post"],
  tumblr: ["post"],
  viber: ["post"],
  bitrix24: ["post"],
  reddit: ["post"],
  medium: ["post"],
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
  telegram: "Шортс",
  max: "Шортс",
};
const BASE_NAMES: Record<VariantFormat, string> = {
  post: "Пост",
  short: "Шортс",
  video: "Видео",
  story: "Сторис",
  video_note: "Кружок",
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
  "no caption (any text goes as a separate message). Omit to use the account's default (its first format).";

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
  telegram: { story: { videoMaxSec: 60 } }, // video note ≤ 60 s: checked in contentChecks
  // VK clips: Postmypost says ≤ 60 s; VK itself has allowed longer clips — soft.
  vk: { short: { videoMaxSec: 60, soft: true }, story: { videoMaxSec: 60, soft: true } },
  ok: { story: { videoMaxSec: 60, soft: true } },
  max: { post: { videoMaxSec: 300, videoMaxMB: 50, maxImages: 10 } },
  // YouTube Shorts: Postmypost says ≤ 60 s; YouTube allows up to 3 min since Oct 2024 (support.google.com/youtube/answer/15424877).
  youtube: { short: { videoMaxSec: 180 } },
  rutube: { video: { videoMaxSec: 5 * 3600, videoMaxMB: 25 * 1024 } },
  tiktok: { short: { videoMaxSec: 600 } },
  instagram: {
    post: { videoMinSec: 3, videoMaxSec: 15 * 60, videoMaxMB: 300, imageMaxMB: 8, maxHashtags: 30 },
    short: { videoMinSec: 3, videoMaxSec: 15 * 60, videoMaxMB: 300, maxHashtags: 30 },
    story: { imageMaxMB: 8 },
  },
  facebook: {
    post: { videoMaxSec: 240 * 60, videoMaxMB: 4096 },
    short: { videoMaxSec: 90 },
    story: { videoMaxSec: 120 },
  },
  threads: { post: { maxImages: 20 } },
  twitter: { post: { maxImages: 4, imageMaxMB: 15, videoMaxSec: 140, videoMaxMB: 15, noMix: true, soft: true }, video: { videoMaxSec: 140, videoMaxMB: 15, soft: true } },
  linkedin: { post: { maxImages: 9, videoMinSec: 3, videoMaxSec: 600 }, video: { videoMinSec: 3, videoMaxSec: 600 } },
  pinterest: { post: { videoMinSec: 4, videoMaxSec: 15 * 60, videoMaxMB: 1024 }, video: { videoMinSec: 4, videoMaxSec: 15 * 60, videoMaxMB: 1024 } },
  bluesky: { post: { maxImages: 4, videoMinSec: 1, videoMaxSec: 240, videoMaxMB: 1024 } },
  mastodon: { post: { maxImages: 4, imageMaxMB: 8, videoMaxMB: 40, soft: true } },
  discord: { post: { fileMaxMB: 25 } },
  tumblr: { post: { imageMaxMB: 20, videoMaxSec: 600, videoMaxMB: 500 } },
  reddit: { post: { imageMaxMB: 20, videoMaxSec: 15 * 60, videoMaxMB: 1024 } },
};

const MB = 1024 * 1024;

/** Sizes, durations, counts and hashtags against MEDIA_SPECS. */
export function specChecks(network: string, format: VariantFormat, input: { text: string; media: FormatMedia[] }): ReadinessCheck[] {
  const spec = MEDIA_SPECS[network as SocialNetwork]?.[format];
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

  if (format === "post") {
    if (!text && media.length === 0) out.push({ ok: false, level: "error", text: "Пустой пост: нет ни текста, ни медиа" });
    else out.push({ ok: true, level: "info", text: media.length ? `Пост: текст и ${media.length} медиа` : "Пост: только текст" });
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
