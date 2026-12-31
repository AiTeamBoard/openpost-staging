import type { GExec } from "./exec";
/*
 * Front-end mirror of the v2 enums and workflow DTOs.
 *
 * Source of truth: layers/app-openpost/models/enums.ts and
 * layers/app-openpost/services/workflow/contracts.ts. The web bundle does not import backend code
 * (separate tsconfig, Vite root), so the shapes are copied here. Keep them in sync by hand; once the
 * GraphQL v2 schema lands, these should match what the queries return.
 */

// ---- enums (copied from models/enums.ts) -------------------------------------------------

export const SOCIAL_NETWORKS = [
  "telegram",
  "vk",
  "twitter",
  "facebook",
  "webhook",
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

export const ACCOUNT_CATEGORIES = ["listing", "social", "blog", "community"] as const;
export type AccountCategory = (typeof ACCOUNT_CATEGORIES)[number];

/** Who publishes to an account: the agent, OpenPost's own sender (Telegram bot for now), or only a person. */
export const ACCOUNT_PUBLISH_MODES = ["agent", "openpost", "human"] as const;
export type AccountPublishMode = (typeof ACCOUNT_PUBLISH_MODES)[number];

export const VARIANT_STATUSES = [
  "draft",
  "generating",
  "pending_review",
  "changes_requested",
  "approved",
  "rejected",
  "publishing",
  "scheduled", // queued on the platform (agent) or in OpenPost's sender; awaits verification
  "published",
  "failed",
  "cancelled",
] as const;
export type VariantStatus = (typeof VARIANT_STATUSES)[number];

/** verify: check a platform-scheduled post went out; unschedule: remove it from the platform queue. */
export const TASK_TYPES = [
  "generate",
  "revise",
  "publish",
  "update_listing",
  "verify",
  "unschedule",
  "check_feedback", // the agent reads new comments/reviews of one account; result = FeedbackReport
  "manual", // a human's reminder (publishMode=human accounts); agents never get it
  "collect_stats", // the agent reads one published post's statistics
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_STATUSES = ["pending", "claimed", "done", "failed", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const WORKER_STATUSES = ["active", "paused", "revoked"] as const;
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export const ACTOR_TYPES = ["user", "agent", "system"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const REVIEW_ACTIONS = [
  "created",
  "revision_added",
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
  "commented",
  "generation_started",
  "publish_returned",
  "generation_returned",
  "scheduled",
  "unschedule_requested",
  "note_resolved",
  "note_reopened",
] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const MEDIA_KINDS = ["image", "video", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const CONTENT_FORMATS = ["text", "image", "video", "carousel", "article", "story", "poll", "thread", "video_note"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

/** How often the agent checks an account's comments and reviews. */
export const FEEDBACK_CHECKS = ["off", "daily", "twice_weekly", "weekly", "biweekly"] as const;
export type FeedbackCheck = (typeof FEEDBACK_CHECKS)[number];

/** task.result of a done `check_feedback` task (normalized by the server). */
export interface FeedbackReport {
  summary: string;
  newCount: number;
  needsReplyCount: number;
  items: Array<{
    kind: string;
    url: string | null;
    author: string | null;
    text: string;
    rating: number | null;
    postedAt: string | null;
    tone: string | null;
    needsReply: boolean;
    suggestedReply: string | null;
  }>;
}

export type PublicationRollup =
  | "draft"
  | "in_progress"
  | "approved"
  | "partially_published"
  | "published"
  | "needs_help"
  | "rejected";

// ---- DTOs (copied from services/workflow/contracts.ts) -----------------------------------

export interface VariantDTO {
  id: string;
  publicationId: string;
  accountId: string | null;
  status: VariantStatus;
  content: string;
  mediaIds: string[];
  scheduledAt: string | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
  approvedRevisionId: string | null;
  approvedAt: string | null;
  approvedByUserId: number | null;
  externalUrl: string | null;
  screenshotMediaId: string | null;
  publishedAt: string | null;
  /** When the post is queued to go out on the platform (status `scheduled`). */
  platformScheduledAt: string | null;
  /** Who publishes this variant: the account's publish mode. */
  publishMode: AccountPublishMode;
  errorReason: string | null;
  needsHuman: boolean;
  openTaskId: string | null;
}

export interface RevisionDTO {
  id: string;
  variantId: string;
  number: number;
  content: string;
  title: string | null;
  mediaIds: string[];
  authorType: ActorType;
  authorUserId: number | null;
  authorWorkerId: string | null;
  note: string | null;
  /** Video edit data from the agent (seconds). */
  video?: RevisionVideo | null;
  /** What wrote it: harness · model · effort; null = not recorded. */
  exec?: GExec | null;
  authorWorkerName?: string | null;
  createdAt: string;
}

export interface RevisionVideo {
  scenes: Array<{ start: number; end: number; label: string }>;
  subtitles: Array<{ start: number; end: number; text: string }>;
}

export interface ReviewEventDTO {
  id: string;
  variantId: string;
  revisionId: string | null;
  action: ReviewAction;
  fromStatus: VariantStatus | null;
  toStatus: VariantStatus | null;
  comment: string | null;
  actorType: ActorType;
  userId: number | null;
  workerId: string | null;
  taskId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface PublicationDTO {
  id: string;
  projectId: string;
  name: string;
  topicId: string | null;
  scheduledAt: string | null;
  rollup: PublicationRollup;
  variants: VariantDTO[];
}

export interface TaskDTO {
  id: string;
  projectId: string;
  type: TaskType;
  status: TaskStatus;
  title: string;
  instructions: string | null;
  planId: string | null;
  publicationId: string | null;
  variantId: string | null;
  accountIds: string[];
  payload: Record<string, unknown>;
  runAt: string;
  workerId: string | null;
  assignedWorkerId: string | null;
  claimedAt: string | null;
  lockedUntil: string | null;
  attempt: number;
  maxAttempts: number;
  result: Record<string, unknown> | null;
  lastError: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface MediaDTO {
  id: string;
  projectId: string;
  variantId: string | null;
  name: string;
  kind: string;
  source: string;
  mimeType: string;
  size: number;
  status: string;
  url: string;
  previewUrl: string | null;
  generationPrompt: string | null;
  /** video / audio, once ffmpeg processed it. */
  av?: MediaAv | null;
  createdAt: string;
}

export interface MediaAv {
  status: "running" | "done" | "failed";
  error: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasVideo: boolean | null;
  hasAudio: boolean | null;
  storyboard: { url: string; intervalSec: number; count: number; cols: number; rows: number; tileW: number; tileH: number } | null;
  /** Light copy for playback (same timeline); null → play the original. */
  proxy?: { url: string; width: number; height: number; size: number } | null;
  proxyBuilding?: boolean;
}

/** What a player should load: the light copy when there is one. */
export function playUrlOf(m: Pick<MediaDTO, "url" | "av">): string {
  return m.av?.proxy?.url ?? m.url;
}

/** «Скачать оригинал»: the file in full quality, saved instead of played. */
export function downloadUrlOf(m: Pick<MediaDTO, "url">): string {
  return `${m.url}${m.url.includes("?") ? "&" : "?"}download=1`;
}

// ---- UI-only shapes ----------------------------------------------------------------------

/** A media item as the previews need it (resolved from mediaIds → MediaDTO). */
export interface PreviewMedia {
  id?: string;
  url: string;
  kind: MediaKind;
  /** Poster for videos / thumbnail for images. */
  previewUrl?: string | null;
  name?: string;
  /** Videos: what to play (a light copy when the original is heavy). */
  playUrl?: string;
  /** Videos: the original in full quality, as a download. */
  downloadUrl?: string;
  /** Original size, bytes (shown on «Скачать оригинал»). */
  size?: number;
  /** Videos: frame size, once measured. */
  width?: number;
  height?: number;
}

/** The account (площадка) a preview is rendered for. Listing fields are only used by listing cards. */
export interface PreviewAccount {
  name: string;
  avatarUrl?: string | null;
  url?: string | null;
  /** Listing cards (2ГИС, Яндекс Карты, Google): address and opening hours. */
  address?: string | null;
  hours?: string | null;
  rating?: number | null;
}

export type PreviewMode = "mobile" | "desktop";

/** Maps a MediaDTO to the preview shape. */
export function toPreviewMedia(m: MediaDTO): PreviewMedia {
  const kind: MediaKind = m.kind === "image" || m.kind === "video" ? m.kind : "other";
  const video =
    kind === "video"
      ? { playUrl: playUrlOf(m), downloadUrl: downloadUrlOf(m), size: m.size, ...(m.av?.width && m.av?.height ? { width: m.av.width, height: m.av.height } : {}) }
      : {};
  return { id: m.id, url: m.url, kind, previewUrl: m.previewUrl, name: m.name, ...video };
}
