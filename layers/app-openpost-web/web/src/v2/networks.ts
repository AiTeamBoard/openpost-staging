import type { AccountCategory, PreviewMedia, SocialNetwork } from "./types";
import { formatLabel, formatLimits, type VariantFormat } from "./formats";

/** Which preview mockup renders a network. */
export type PreviewKind = "bluesky" | "threads" | "instagram" | "facebook" | "hackernews" | "devto" | "telegram" | "vk" | "ok" | "article" | "shorts" | "listing" | "generic" | "story" | "video_note" | "video";

export interface NetworkLimits {
  /** Hard text limit (characters). null = no practical limit. */
  text: number | null;
  /** Text limit when the post carries media (Telegram caption: 1024). */
  textWithMedia?: number;
  /** Title limit, for networks with a title field. */
  title?: number;
  /** Title is required (articles, Shorts). */
  titleRequired?: boolean;
  /** Max media items in one post. */
  media?: number;
  /** Post must have at least one video (Shorts / TikTok). */
  videoRequired?: boolean;
  /** Post must have at least one image (Instagram, listing cover is optional). */
  mediaRequired?: boolean;
  /** Where the feed folds the text behind «Показать полностью» (characters). */
  foldAt?: number;
}

export interface NetworkMeta {
  label: string;
  /** Lettermark for NetworkIcon (1–3 chars). Not a logo. */
  mark: string;
  /** Badge colour (hex). Our own palette, not brand assets. */
  color: string;
  category: AccountCategory;
  preview: PreviewKind;
  limits: NetworkLimits;
}

/*
 * Limits come from UI-v2 «Предпросмотры» where the spec gives them (Telegram 4096/1024, album 10;
 * VK 16384). Others are the platforms' public limits as of 2026 or a conservative guess; adjust
 * here, every preview and the editor counter read this table.
 */
export const NETWORK_META: Record<SocialNetwork, NetworkMeta> = {
  telegram: {
    label: "Telegram",
    mark: "TG",
    color: "#2AABEE",
    category: "social",
    preview: "telegram",
    limits: { text: 4096, textWithMedia: 1024, media: 10, foldAt: 700 },
  },
  max: {
    label: "MAX",
    mark: "MX",
    color: "#7B4DFF",
    category: "social",
    preview: "telegram",
    limits: { text: 4000, media: 12, foldAt: 700 },
  },
  vk: {
    label: "ВКонтакте",
    mark: "VK",
    color: "#2D6BE4",
    category: "social",
    preview: "vk",
    limits: { text: 16384, media: 10, foldAt: 300 },
  },
  ok: {
    label: "Одноклассники",
    mark: "OK",
    color: "#EE8208",
    category: "social",
    preview: "ok",
    limits: { text: 16384, media: 10, foldAt: 250 },
  },
  twitter: {
    label: "X (Twitter)",
    mark: "X",
    color: "#14171A",
    category: "social",
    preview: "generic",
    limits: { text: 280, media: 4 },
  },
  facebook: {
    label: "Facebook",
    mark: "FB",
    color: "#3B5998",
    category: "social",
    preview: "facebook",
    limits: { text: 63206, media: 10, foldAt: 400 },
  },
  instagram: {
    label: "Instagram",
    mark: "IG",
    color: "#C13584",
    category: "social",
    preview: "instagram",
    limits: { text: 2200, media: 20, mediaRequired: true, foldAt: 125 },
  },
  tiktok: {
    label: "TikTok",
    mark: "TT",
    color: "#111111",
    category: "social",
    preview: "shorts",
    limits: { text: 2200, media: 35, foldAt: 80 },
  },
  youtube: {
    label: "YouTube",
    mark: "YT",
    color: "#E62117",
    category: "social",
    preview: "shorts",
    limits: { text: 5000, title: 100, titleRequired: true, media: 1, videoRequired: true, foldAt: 80 },
  },
  dzen: {
    label: "Дзен",
    mark: "Дз",
    color: "#1F1F1F",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 140, titleRequired: true, media: 100 },
  },
  vc: {
    label: "VC.ru",
    mark: "VC",
    color: "#E8336D",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  pikabu: {
    label: "Пикабу",
    mark: "Пк",
    color: "#5B9A2B",
    category: "blog",
    preview: "article",
    limits: { text: 50000, title: 120, titleRequired: true, media: 50 },
  },
  teletype: {
    label: "Teletype",
    mark: "Тт",
    color: "#3C3C3C",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  website: {
    label: "Сайт / блог",
    mark: "W",
    color: "#0F766E",
    category: "blog",
    preview: "article",
    limits: { text: null, title: 200, titleRequired: true },
  },
  yandex_maps: {
    label: "Яндекс Карты",
    mark: "ЯК",
    color: "#D93A26",
    category: "listing",
    preview: "listing",
    limits: { text: 1500, media: 10, foldAt: 200 },
  },
  twogis: {
    label: "2ГИС",
    mark: "2Г",
    color: "#19AA1E",
    category: "listing",
    preview: "listing",
    limits: { text: 1500, media: 10, foldAt: 200 },
  },
  google_business: {
    label: "Google Бизнес",
    mark: "GB",
    color: "#4285F4",
    category: "listing",
    preview: "listing",
    limits: { text: 1500, media: 10, foldAt: 200 },
  },
  zoon: {
    label: "Zoon",
    mark: "Zn",
    color: "#7A3FC0",
    category: "listing",
    preview: "listing",
    limits: { text: 1500, media: 10, foldAt: 200 },
  },
  webhook: {
    label: "Webhook",
    mark: "WH",
    color: "#64748B",
    category: "social",
    preview: "generic",
    limits: { text: null },
  },
  // v4: limits are the platforms' public ones or a conservative guess (see the note above).
  threads: {
    label: "Threads",
    mark: "Th",
    color: "#101010",
    category: "social",
    preview: "threads",
    limits: { text: 500, media: 20, foldAt: 500 },
  },
  bluesky: {
    label: "Bluesky",
    mark: "Bs",
    color: "#1185FE",
    category: "social",
    preview: "bluesky",
    limits: { text: 300, media: 4 },
  },
  linkedin: {
    label: "LinkedIn",
    mark: "in",
    color: "#0A66C2",
    category: "social",
    preview: "generic",
    limits: { text: 3000, media: 20, foldAt: 210 },
  },
  reddit: {
    label: "Reddit",
    mark: "Rd",
    color: "#FF4500",
    category: "social",
    preview: "article",
    limits: { text: 40000, title: 300, titleRequired: true, media: 20 },
  },
  hackernews: {
    label: "Hacker News",
    mark: "HN",
    color: "#FF6600",
    category: "social",
    preview: "hackernews",
    limits: { text: 4000, title: 80, titleRequired: true },
  },
  medium: {
    label: "Medium",
    mark: "Md",
    color: "#121212",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  devto: {
    label: "dev.to",
    mark: "dev",
    color: "#0A0A0A",
    category: "blog",
    preview: "devto",
    limits: { text: 100000, title: 128, titleRequired: true, media: 50 },
  },
  sostav: {
    label: "Sostav",
    mark: "Sv",
    color: "#E4322B",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  tenchat: {
    label: "TenChat",
    mark: "TC",
    color: "#1A73E8",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  workspace: {
    label: "Workspace",
    mark: "WS",
    color: "#5B2EFF",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  tbank: {
    label: "Т-Бизнес секреты",
    mark: "ТБ",
    color: "#FFDD2D",
    category: "blog",
    preview: "article",
    limits: { text: 100000, title: 120, titleRequired: true, media: 50 },
  },
  producthunt: {
    label: "Product Hunt",
    mark: "PH",
    color: "#DA552F",
    category: "listing",
    preview: "listing",
    limits: { text: 500, title: 60, media: 10 },
  },
  sourceforge: {
    label: "SourceForge",
    mark: "SF",
    color: "#FF6600",
    category: "listing",
    preview: "listing",
    limits: { text: 1000, title: 40, media: 6 },
  },
  alternativeto: {
    label: "AlternativeTo",
    mark: "AT",
    color: "#0A84FF",
    category: "listing",
    preview: "listing",
    limits: { text: 2000, media: 10 },
  },
  selfhst: {
    label: "selfh.st",
    mark: "sh",
    color: "#2F855A",
    category: "listing",
    preview: "listing",
    limits: { text: 2000 },
  },
  dockerhub: {
    label: "Docker Hub",
    mark: "DH",
    color: "#1D63ED",
    category: "listing",
    preview: "listing",
    limits: { text: 25000 },
  },
  github: {
    label: "GitHub",
    mark: "GH",
    color: "#24292F",
    category: "listing",
    preview: "listing",
    limits: { text: 65536 },
  },
  a2is: {
    label: "A2IS",
    mark: "A2",
    color: "#2563EB",
    category: "listing",
    preview: "listing",
    limits: { text: 5000, media: 10 },
  },
  soware: {
    label: "Soware",
    mark: "So",
    color: "#0EA5E9",
    category: "listing",
    preview: "listing",
    limits: { text: 5000, media: 10 },
  },
  toolfox: {
    label: "Toolfox",
    mark: "TF",
    color: "#F97316",
    category: "listing",
    preview: "listing",
    limits: { text: 5000, media: 10 },
  },
  crmindex: {
    label: "CRMindex",
    mark: "CI",
    color: "#16A34A",
    category: "listing",
    preview: "listing",
    limits: { text: 5000, media: 10 },
  },
  crunchbase: {
    label: "Crunchbase",
    mark: "CB",
    color: "#146AFF",
    category: "listing",
    preview: "listing",
    limits: { text: 4000 },
  },
  saashub: {
    label: "SaaSHub",
    mark: "SH",
    color: "#4F46E5",
    category: "listing",
    preview: "listing",
    limits: { text: 4000, media: 10 },
  },
  google_play: {
    label: "Google Play",
    mark: "GP",
    color: "#01875F",
    category: "listing",
    preview: "listing",
    limits: { text: 4000, title: 30, media: 8 },
  },
  app_store: {
    label: "App Store / TestFlight",
    mark: "AS",
    color: "#0D96F6",
    category: "listing",
    preview: "listing",
    limits: { text: 4000, title: 30, media: 10 },
  },
  // v11: limits — see the note above NETWORK_META (sources: platform docs, Postmypost help «Требования»).
  rutube: {
    label: "Rutube",
    mark: "RT",
    color: "#14191F",
    category: "social",
    preview: "generic",
    limits: { text: 5000, title: 100, titleRequired: true, media: 1, videoRequired: true, foldAt: 200 },
  },
  pinterest: {
    label: "Pinterest",
    mark: "Pi",
    color: "#C8232C",
    category: "social",
    preview: "generic",
    limits: { text: 800, title: 100, media: 5, mediaRequired: true, foldAt: 120 },
  },
  mastodon: {
    label: "Mastodon",
    mark: "Ma",
    color: "#6364FF",
    category: "social",
    preview: "generic",
    limits: { text: 500, media: 4 },
  },
  discord: {
    label: "Discord",
    mark: "DC",
    color: "#5865F2",
    category: "community",
    preview: "generic",
    limits: { text: 2000, media: 10 },
  },
  viber: {
    label: "Viber",
    mark: "Vb",
    color: "#7360F2",
    category: "social",
    preview: "telegram",
    limits: { text: 7000, textWithMedia: 768, media: 1, foldAt: 700 },
  },
  tumblr: {
    label: "Tumblr",
    mark: "Tb",
    color: "#36465D",
    category: "blog",
    preview: "article",
    limits: { text: 4096, title: 250, media: 30 },
  },
  bitrix24: {
    label: "Битрикс24",
    mark: "Б24",
    color: "#2FC6F6",
    category: "community",
    preview: "generic",
    limits: { text: 20000, title: 255, media: 10, foldAt: 500 },
  },
  other: {
    label: "Другое",
    mark: "•",
    color: "#94A3B8",
    category: "social",
    preview: "generic",
    limits: { text: null },
  },
};

export const CATEGORY_LABELS: Record<AccountCategory, string> = {
  listing: "Карточки и каталоги",
  social: "Соцсети",
  blog: "Блоги",
  community: "Сообщества и чужие каналы",
};

/** Short singular labels for badges. */
export const CATEGORY_SHORT_LABELS: Record<AccountCategory, string> = {
  listing: "Карточка",
  social: "Соцсеть",
  blog: "Блог",
  community: "Сообщество",
};

export function networkMeta(network: string): NetworkMeta {
  return (NETWORK_META as Record<string, NetworkMeta>)[network] ?? NETWORK_META.other;
}

// ---- text & limit checks -----------------------------------------------------------------

/**
 * Plain text of a post body. v2 revision content is plain text / light markdown; v1 content could be
 * HTML from the rich editor, so tags are stripped and basic entities decoded before counting.
 */
export function plainText(content: string | null | undefined): string {
  if (!content) return "";
  if (!/<[a-z!/][^>]*>/i.test(content)) return content;
  return content
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Characters as the platforms count them (code points, so an emoji is 1, not 2). */
export function countChars(text: string): number {
  return Array.from(text).length;
}

export type LimitIssueLevel = "error" | "warning";

export interface LimitIssue {
  code:
    | "text_too_long"
    | "caption_too_long"
    | "title_too_long"
    | "title_missing"
    | "too_many_media"
    | "video_missing"
    | "media_missing"
    | "text_empty";
  level: LimitIssueLevel;
  message: string;
}

export interface LimitInput {
  content: string | null | undefined;
  title?: string | null;
  media?: PreviewMedia[];
}

/** Effective text limit for this post (Telegram caption limit applies when media is attached). */
export function effectiveTextLimit(network: string, hasMedia: boolean, format: VariantFormat = "post"): number | null {
  const limits = formatLimits(network, format);
  if (hasMedia && limits.textWithMedia) return limits.textWithMedia;
  return limits.text;
}

/**
 * Platform limit check, shared by previews and the editor (UI-v2: «Предупреждения о лимитах
 * показываются и в предпросмотре, и в редакторе»). Messages are Russian and name the platform.
 */
export function checkLimits(network: string, input: LimitInput, format: VariantFormat = "post"): LimitIssue[] {
  const meta = networkMeta(network);
  const limits = formatLimits(network, format);
  const media = input.media ?? [];
  const text = plainText(input.content);
  const chars = countChars(text);
  const title = (input.title ?? "").trim();
  const issues: LimitIssue[] = [];
  const name = format === "post" ? meta.label : `${meta.label} · ${formatLabel(network, format)}`;

  if (!text.trim() && media.length === 0 && meta.preview !== "listing") {
    issues.push({ code: "text_empty", level: "warning", message: `${name}: ${format === "post" ? "пустой текст поста" : "нет ни подписи, ни медиа"}` });
  }

  if (media.length > 0 && limits.textWithMedia && chars > limits.textWithMedia) {
    issues.push({
      code: "caption_too_long",
      level: chars > (limits.text ?? Infinity) ? "error" : "warning",
      message: `${name}: подпись к медиа длиннее ${limits.textWithMedia} символов (${chars}). Текст уйдёт отдельным сообщением или будет обрезан`,
    });
  } else if (limits.text !== null && chars > limits.text) {
    issues.push({
      code: "text_too_long",
      level: "error",
      message: `${name}: текст длиннее ${limits.text} символов (${chars})`,
    });
  }

  if (limits.titleRequired && !title) {
    issues.push({ code: "title_missing", level: "warning", message: `${name}: нужен заголовок` });
  }
  if (limits.title && countChars(title) > limits.title) {
    issues.push({
      code: "title_too_long",
      level: "error",
      message: `${name}: заголовок длиннее ${limits.title} символов (${countChars(title)})`,
    });
  }

  if (limits.media !== undefined && media.length > limits.media) {
    issues.push({
      code: "too_many_media",
      level: "error",
      message: `${name}: больше ${limits.media} ${plural(limits.media, "файла", "файлов", "файлов")} медиа (${media.length})`,
    });
  }
  if (limits.videoRequired && !media.some((m) => m.kind === "video")) {
    issues.push({ code: "video_missing", level: "error", message: `${name}: ${format === "video" ? "нужно видео" : format === "video_note" ? "нужно видео для кружка" : "нужно вертикальное видео"}` });
  }
  if (limits.mediaRequired && media.length === 0) {
    issues.push({ code: "media_missing", level: "error", message: `${name}: нужно хотя бы одно фото или видео` });
  }

  return issues;
}

/** Russian plural: plural(5, "файл", "файла", "файлов"). */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

// ---- languages ----------------------------------------------------------------------------

/** Common post languages for the account form (any code like `pt-br` is accepted too). */
export const LANGUAGE_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "ru", label: "Русский" },
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "pt", label: "Português" },
  { code: "de", label: "Deutsch" },
  { code: "fr", label: "Français" },
  { code: "it", label: "Italiano" },
  { code: "tr", label: "Türkçe" },
  { code: "kk", label: "Қазақша" },
  { code: "uz", label: "Oʻzbekcha" },
];

export function languageLabel(code: string | null | undefined): string {
  if (!code) return "—";
  return LANGUAGE_OPTIONS.find((l) => l.code === code)?.label ?? code;
}
