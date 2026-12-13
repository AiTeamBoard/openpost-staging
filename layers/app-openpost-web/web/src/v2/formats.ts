/*
 * Variant formats: what a platform variant is (post / short / video / story / video_note). Which
 * formats a network has comes from the server (`Account.formats`, services/formats.ts NETWORK_FORMATS);
 * here: names, icons, preview kind and the format's limits. Server twin of the names: services/formats.ts.
 */
import { Circle, CircleDashed, FileText, Film, Link2, ListTree, Newspaper, Smartphone, type LucideIcon } from "lucide-react";
import { networkMeta, type NetworkLimits, type PreviewKind } from "./networks";

export const VARIANT_FORMATS = ["post", "short", "video", "story", "video_note", "article", "link", "thread"] as const;
export type VariantFormat = (typeof VARIANT_FORMATS)[number];

/** Fallback when an account came without `formats` (old query): post only, YouTube/TikTok short. */
export const FALLBACK_FORMATS: Record<string, VariantFormat[]> = {
  telegram: ["post", "short", "video_note", "story"],
  max: ["post"],
  vk: ["post", "short", "video", "story"],
  ok: ["post", "short", "story"],
  instagram: ["post", "short", "story"],
  facebook: ["post", "short", "story"],
  tiktok: ["short", "post"],
  youtube: ["short", "video"],
  dzen: ["post", "article", "short", "video"],
  linkedin: ["post", "video"],
  twitter: ["post", "thread", "video"],
  rutube: ["video", "short"],
  pinterest: ["post", "video"],
  devto: ["article", "post"],
  medium: ["article", "post"],
  vc: ["article", "post"],
  sostav: ["article", "post"],
  tenchat: ["article", "post"],
  workspace: ["article", "post"],
  tbank: ["article", "post"],
  teletype: ["article", "post"],
  pikabu: ["article", "post"],
  hackernews: ["link", "post"],
  threads: ["post", "thread"],
  // Post only everywhere: Postmypost's own channel pages show no Story/Short/Video post type for these.
  bluesky: ["post", "thread", "video"],
  mastodon: ["post"],
  discord: ["post"],
  tumblr: ["post"],
  viber: ["post"],
  bitrix24: ["post"],
  reddit: ["post", "link"],
};

export function formatsOfNetwork(network: string, fromServer?: string[] | null): VariantFormat[] {
  const list = (fromServer?.length ? fromServer : FALLBACK_FORMATS[network] ?? ["post"]).filter(isVariantFormat);
  return list.length ? list : ["post"];
}

export function isVariantFormat(v: unknown): v is VariantFormat {
  return typeof v === "string" && (VARIANT_FORMATS as readonly string[]).includes(v);
}

export function normalizeFormat(v: unknown): VariantFormat {
  return isVariantFormat(v) ? v : "post";
}

const SHORT_NAMES: Record<string, string> = {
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

export interface FormatMeta {
  /** Generic name (pickers that span platforms). */
  label: string;
  /** What it does, one line. */
  hint: string;
  icon: LucideIcon;
  /** Badge classes. */
  tone: string;
  /** The post is the video: open the video review first, «Подпись» instead of «Текст». */
  videoFirst: boolean;
}

export const FORMAT_META: Record<VariantFormat, FormatMeta> = {
  post: {
    label: "Пост",
    hint: "Обычный пост в ленте: текст, фото, видео, альбом",
    icon: FileText,
    tone: "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200",
    videoFirst: false,
  },
  short: {
    label: "Шортс",
    hint: "Вертикальное видео 9:16 с короткой подписью",
    icon: Smartphone,
    tone: "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-200",
    videoFirst: true,
  },
  video: {
    label: "Видео",
    hint: "Обычное (горизонтальное) видео с описанием",
    icon: Film,
    tone: "border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-200",
    videoFirst: true,
  },
  story: {
    label: "Сторис",
    hint: "Одно фото или вертикальное видео, живёт 24 часа",
    icon: CircleDashed,
    tone: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200",
    videoFirst: false,
  },
  video_note: {
    label: "Кружок",
    hint: "Квадратное видео до 60 секунд в кружке, без подписи",
    icon: Circle,
    tone: "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-200",
    videoFirst: true,
  },
  article: {
    label: "Статья",
    hint: "Длинный текст с заголовком, обложкой и разделами",
    icon: Newspaper,
    tone: "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-700 dark:bg-indigo-950 dark:text-indigo-200",
    videoFirst: false,
  },
  link: {
    label: "Ссылка",
    hint: "Одна ссылка с заголовком (Hacker News, Reddit)",
    icon: Link2,
    tone: "border-orange-300 bg-orange-50 text-orange-700 dark:border-orange-700 dark:bg-orange-950 dark:text-orange-200",
    videoFirst: false,
  },
  thread: {
    label: "Цепочка",
    hint: "Несколько коротких постов подряд, части разделены пустой строкой",
    icon: ListTree,
    tone: "border-teal-300 bg-teal-50 text-teal-700 dark:border-teal-700 dark:bg-teal-950 dark:text-teal-200",
    videoFirst: false,
  },
};

/** Name of the format on this platform: Shorts, Reels, Клип, Сторис, Кружок… */
export function formatLabel(network: string, format: VariantFormat): string {
  if (format === "short") return SHORT_NAMES[network] ?? FORMAT_META.short.label;
  return FORMAT_META[format].label;
}

/** Which mockup renders the variant. */
export function previewKindFor(network: string, format: VariantFormat): PreviewKind {
  // Telegram has no Shorts: its vertical video is a channel post (the feed shows the centre square, see services/formats.ts).
  if (format === "short") return network === "telegram" ? "telegram" : "shorts";
  if (format === "story") return "story";
  if (format === "video_note") return "video_note";
  if (format === "video") return "video";
  const own = networkMeta(network).preview;
  // An article is previewed as the network's own article page (dev.to), else as a generic article.
  if (format === "article") return own === "article" || own === "devto" ? own : "article";
  return own;
}

/** Text field name in the editor. */
export function textLabel(format: VariantFormat): string {
  if (format === "post") return "Текст поста";
  if (format === "article") return "Текст статьи";
  if (format === "link") return "Адрес и пояснение";
  if (format === "thread") return "Текст цепочки (части — через пустую строку)";
  if (format === "video_note") return "Текст (отдельным сообщением)";
  if (format === "video") return "Описание видео";
  return "Подпись";
}

/** The network's limits narrowed to the format (one video for a short, one file for a story…). */
export function formatLimits(network: string, format: VariantFormat): NetworkLimits {
  const base = networkMeta(network).limits;
  switch (format) {
    case "short":
      return { ...base, media: 1, videoRequired: true, mediaRequired: false, foldAt: Math.min(base.foldAt ?? 80, 80), text: base.textWithMedia ?? base.text, textWithMedia: undefined };
    case "video":
      return { ...base, media: 1, videoRequired: true, mediaRequired: false, text: base.textWithMedia ?? base.text, textWithMedia: undefined };
    case "video_note":
      return { text: base.text, media: 1, videoRequired: true };
    case "story":
      return { text: network === "telegram" ? 2048 : base.text, media: 1, mediaRequired: true, foldAt: 80 };
    case "link":
      return { text: base.text, title: base.title ?? 300, titleRequired: true };
    case "article":
      return { ...base, title: base.title ?? 120, titleRequired: true };
    default:
      return base;
  }
}
