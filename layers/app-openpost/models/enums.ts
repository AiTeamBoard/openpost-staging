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
] as const;

export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

/**
 * Who publishes to an account: `agent` (the external agent logs in and posts / queues it on the
 * platform) or `openpost` (our server posts through the platform API with a token stored on the
 * account — Telegram bot added to the channel, for now).
 */
export const ACCOUNT_PUBLISH_MODES = ["agent", "openpost"] as const;
export type AccountPublishMode = (typeof ACCOUNT_PUBLISH_MODES)[number];

/** What a resource is: a business listing card, a social network, a blog. */
export const ACCOUNT_CATEGORIES = ["listing", "social", "blog"] as const;
export type AccountCategory = (typeof ACCOUNT_CATEGORIES)[number];

export const PUBLICATION_STATUSES = [
  "draft",
  "scheduled",
  "waiting",
  "published",
  "error",
  "deleted",
] as const;

export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

/** Legacy internal jobs (v1). Agent work lives in `agent_tasks` (AgentTaskModel). */
export const JOB_TYPES = ["publish", "dispatch_webhook", "collect_metrics"] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = ["pending", "running", "succeeded", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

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
 * verify: after a platform-scheduled post's time, the agent checks it went out (link → published).
 * unschedule: remove a post the agent queued on the platform (the human cancelled/revoked it).
 */
export const TASK_TYPES = ["generate", "revise", "publish", "update_listing", "verify", "unschedule"] as const;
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
] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const MEDIA_KINDS = ["image", "video", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const MEDIA_SOURCES = ["agent", "user"] as const;
export type MediaSource = (typeof MEDIA_SOURCES)[number];

/** `pending` = upload slot issued, bytes not received yet; `uploading` = a PUT is writing them. */
export const MEDIA_STATUSES = ["pending", "uploading", "ready"] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export const CONTENT_FORMATS = ["text", "image", "video", "carousel", "article", "story"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];
