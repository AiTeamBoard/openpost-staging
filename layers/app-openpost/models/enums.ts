/**
 * Platforms an account can live on. Postgres keeps this as an ENUM type: a new value needs a
 * migration (`ALTER TYPE ... ADD VALUE`), see migrations/umzug/1764600000000_v2.ts.
 */
export const SOCIAL_NETWORKS = [
  "telegram",
  "vk",
  "twitter",
  "facebook",
  "webhook",
  // v2
  "ok",
  "max",
  "dzen",
  "vc",
  "pikabu",
  "teletype",
  "youtube",
  "instagram",
  "tiktok",
  "yandex_maps",
  "twogis",
  "google_business",
  "zoon",
  "website",
  "other",
  // v4
  "threads",
  "bluesky",
  "linkedin",
  "reddit",
  "hackernews",
  "medium",
  "devto",
  "sostav",
  "tenchat",
  "workspace",
  "tbank",
  "producthunt",
  "sourceforge",
  "alternativeto",
  "selfhst",
  "dockerhub",
  "github",
  "a2is",
  "soware",
  "toolfox",
  "crmindex",
  "crunchbase",
  "saashub",
  "google_play",
  "app_store",
  // v11
  "rutube",
  "pinterest",
  "mastodon",
  "discord",
  "viber",
  "tumblr",
  "bitrix24",
] as const;

export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

/**
 * Who publishes to an account: `agent` (the external agent logs in and posts / queues it on the
 * platform), `openpost` (our server posts through the platform API with a token stored on the
 * account — Telegram bot added to the channel, for now) or `human` (only a person writes and posts
 * there, e.g. Hacker News: the agent never writes nor publishes for it; plans remind the human with a
 * `manual` task and the human marks the post published with its link).
 */
export const ACCOUNT_PUBLISH_MODES = ["agent", "openpost", "human"] as const;
export type AccountPublishMode = (typeof ACCOUNT_PUBLISH_MODES)[number];

/** Stored value → AccountPublishMode (anything unknown = agent). */
export function normalizePublishMode(value: unknown): AccountPublishMode {
  return value === "openpost" || value === "human" ? value : "agent";
}

/** What a resource is: a business listing card, a social network, a blog, a community or someone else's channel. */
/** Default of `accounts.is_own`: a `community` is someone else's place, the rest is ours until said otherwise. */
export const ownByDefault = (category: string): boolean => category !== "community";

export const ACCOUNT_CATEGORIES = ["listing", "social", "blog", "community"] as const;
export type AccountCategory = (typeof ACCOUNT_CATEGORIES)[number];

// ---- v2: agent worker + per-platform human approval -------------------------------------

/**
 * Lifecycle of one variant (= the post for one platform). Stored as a string column; the
 * allowed transitions are in services/workflow/contracts.ts (VARIANT_TRANSITIONS).
 */
export const VARIANT_STATUSES = [
  "draft", // created by a human, not submitted yet
  "generating", // a generate/revise task is open for it
  "pending_review",
  "changes_requested",
  "approved", // only a human sets this
  "rejected",
  "publishing", // publish task open
  "scheduled", // queued on the platform (its own delayed posting) or in OpenPost's sender; awaits verification
  "published",
  "failed", // publish failed; see errorReason / needsHuman
  "cancelled",
] as const;
export type VariantStatus = (typeof VARIANT_STATUSES)[number];

/**
 * check_feedback: scheduled by the account's `feedbackCheck`; result = FeedbackReport (contracts.ts).
 * manual: a human's to-do, closed in the UI (complete/cancel).
 * verify: after a platform-scheduled post's time, the agent checks it went out (link → published).
 * unschedule: remove a post the agent queued on the platform (the human cancelled/revoked it).
 * collect_stats: open a published post on the platform and report its numbers (services/stats.ts). Changes nothing.
 */
export const TASK_TYPES = [
  "generate",
  "revise",
  "publish",
  "update_listing",
  "verify",
  "unschedule",
  // v4
  "check_feedback", // the agent reads new comments/reviews of one account and reports them (no replies)
  "manual", // a reminder for a human (publishMode=human accounts); agents never claim it
  "collect_stats", // the agent reads one published post's statistics (stats.report)
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_STATUSES = ["pending", "claimed", "done", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const WORKER_STATUSES = ["active", "paused", "revoked"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export const ACTOR_TYPES = ["user", "agent", "system"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Journal entries per variant (ReviewEvent.action). */
export const REVIEW_ACTIONS = [
  "created",
  "revision_added", // new revision by agent or user
  "submitted",
  "approved",
  "changes_requested",
  "rejected",
  "approval_revoked",
  "redo_requested",
  "publish_started",
  "published",
  "publish_failed",
  "manual_published",
  "reassigned",
  "cancelled",
  "commented", // agent/user note without a status change
  "generation_started", // revise/redo task claimed
  "publish_returned", // publishing → approved (lease expiry, release, retryable fail)
  "generation_returned", // generating → previous status when its task ended without a submit
  "scheduled", // queued on the platform for a time (agent) or in OpenPost's sender (system)
  "unschedule_requested", // human cancelled/revoked a scheduled post; agent must remove it from the platform
  "note_resolved", // video note answered by the agent (done / declined) or closed by a human
  "note_reopened", // human reopened a video note
] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

/**
 * What a chunk («Чанк», models/Chunk.ts) is; tells the agent how to treat it:
 * prompt — instructions to follow; text — a fixed text to insert as is (signature, disclaimer);
 * link — links / contacts to put in the post; logo, image, sticker — pictures to place;
 * audio — music, jingle, voice; video — an intro / outro / insert clip;
 * template — a project archive (zip) to start every piece from (a fresh copy each time);
 * file — any other reference file.
 */
export const CHUNK_KINDS = ["prompt", "text", "link", "logo", "image", "sticker", "audio", "video", "template", "file"] as const;
export type ChunkKind = (typeof CHUNK_KINDS)[number];

export const MEDIA_KINDS = ["image", "video", "audio", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_SOURCES = ["agent", "user"] as const;
export type MediaSource = (typeof MEDIA_SOURCES)[number];

/** `pending` = upload slot issued, bytes not received yet; `uploading` = a PUT is writing them. */
export const MEDIA_STATUSES = ["pending", "uploading", "ready"] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

/** video covers clips / Reels / Shorts; thread = a chain of posts (Threads, Bluesky, X); video_note = Telegram «кружок». */
export const CONTENT_FORMATS = ["text", "image", "video", "carousel", "article", "story", "poll", "thread", "video_note"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

/**
 * What a variant is on its platform (where it lands, how it is previewed and sent):
 *  - post — a regular feed post (text, photos, video, album; an article on blogs);
 *  - short — vertical video 9:16 (YouTube Shorts, Reels, VK/OK Клипы, TikTok, Telegram vertical video);
 *  - video — a regular (horizontal) video (YouTube, VK Видео, Дзен);
 *  - story — 24h story (Instagram, VK, Facebook; Telegram via a business-connected bot);
 *  - video_note — Telegram «кружок» (square video ≤ 60 s, no caption);
 *  - article — an article with a title, a cover and sections (dev.to, Medium, vc.ru, Sostav, Дзен, TenChat…);
 *  - link — a submission of a link with a title (Hacker News, Reddit);
 *  - thread — a chain of short posts (Bluesky, Threads, X); the text is split by empty lines.
 * Which formats a network has: services/formats.ts NETWORK_FORMATS.
 */
export const VARIANT_FORMATS = ["post", "short", "video", "story", "video_note", "article", "link", "thread"] as const;
export type VariantFormat = (typeof VARIANT_FORMATS)[number];

/**
 * How often the agent checks an account's comments and reviews (a `check_feedback` task), at
 * FEEDBACK_CHECK_TIME in the account's timezone: daily; twice_weekly = Mon and Thu; weekly = Mon;
 * biweekly = every other Monday (14 days after the previous check).
 */
export const FEEDBACK_CHECKS = ["off", "daily", "twice_weekly", "weekly", "biweekly"] as const;
export type FeedbackCheck = (typeof FEEDBACK_CHECKS)[number];

// ---- video review: timecoded notes on a video variant (services/video) ---------------------

/**
 * comment = «what to change»; text / image / audio = an insert the human wants at that time;
 * chunk = use a chunk of the project here (props.chunkId, text = what to do with it).
 */
export const VIDEO_NOTE_KINDS = ["comment", "text", "image", "audio", "chunk"] as const;
export type VideoNoteKind = (typeof VIDEO_NOTE_KINDS)[number];

/** open → done (the agent did it) / declined (could not, explained why); a human may reopen. */
export const VIDEO_NOTE_STATUSES = ["open", "done", "declined"] as const;
export type VideoNoteStatus = (typeof VIDEO_NOTE_STATUSES)[number];

/** How an audio insert mixes with the video's own sound. */
export const AUDIO_MODES = ["overlay", "replace", "duck"] as const;
export type AudioMode = (typeof AUDIO_MODES)[number];
