/**
 * OpenPost v2 GraphQL schema (UI, user session only). Ids are Int, dates are ISO-8601 strings,
 * statuses are strings (values in models/enums.ts). Every operation requires a signed-in user;
 * errors carry `extensions.code`: UNAUTHENTICATED | NOT_FOUND | FORBIDDEN | INVALID_TRANSITION |
 * VALIDATION | CONFLICT | LEASE_LOST | INTERNAL_SERVER_ERROR.
 *
 * Operations are declared with `extend type Query/Mutation` (app-graphql's customQueries cannot
 * take arguments), their resolvers come in OPENPOST_V2_RESOLVERS (a customResolvers entry).
 */
export const OPENPOST_V2_SDL = /* GraphQL */ `
# ---- projects ---------------------------------------------------------------------------------

type ProjectCounters {
  "Tasks pending or claimed by an agent."
  tasksOpen: Int!
  "Variants in pending_review."
  pendingReview: Int!
  "Variants in failed (publish error, «Требуют помощи»)."
  needsHelp: Int!
  "Variants published in the last 7 days."
  publishedLast7d: Int!
}

type Project {
  id: Int!
  name: String!
  description: String
  "Main brief for the agent: tone, audience, what not to do."
  agentPrompt: String
  timezone: String!
  "Telegram chat ids for notifications (settings.notify.telegramChatIds); empty = the owner's Telegram."
  notifyTelegramChatIds: [String!]!
  ownerId: Int
  createdAt: String!
  updatedAt: String!
  counters: ProjectCounters!
  "Distinct socialNetwork values of the project's accounts (icons on the project card)."
  networks: [String!]!
  "Earliest nextRunAt among active content plans."
  nextPlanRunAt: String
}

input ProjectInput {
  name: String
  description: String
  agentPrompt: String
  "IANA timezone, e.g. Europe/Moscow."
  timezone: String
  "Replaces settings.notify.telegramChatIds (numeric ids or @channel names)."
  notifyTelegramChatIds: [String!]
}

# ---- accounts (площадки) ----------------------------------------------------------------------

"A platform of the project. Credentials are never exposed."
type Account {
  id: Int!
  projectId: Int!
  name: String!
  "telegram | vk | ok | max | dzen | vc | pikabu | teletype | youtube | instagram | tiktok | yandex_maps | twogis | google_business | zoon | website | twitter | facebook | webhook | other | threads | bluesky | linkedin | reddit | hackernews | medium | devto | sostav | tenchat | workspace | tbank | producthunt | sourceforge | alternativeto | selfhst | dockerhub | github | a2is | soware | toolfox | crmindex | crunchbase | saashub | google_play | app_store | rutube | pinterest | mastodon | discord | viber | tumblr | bitrix24"
  socialNetwork: String!
  "listing | social | blog | community"
  category: String!
  url: String
  postingDescription: String
  cadence: String
  isActive: Boolean!
  "agent (the agent posts / queues it on the platform) | openpost (OpenPost posts itself via the platform API — Telegram bot) | human (only a person writes and posts; plans create a manual reminder)"
  publishMode: String!
  "publishMode=openpost: the sender's credentials (bot token + chat id) are stored. They are never returned."
  senderConfigured: Boolean!
  "Telegram: a business connection for stories is stored (the bot posts stories on behalf of that account)."
  storiesConfigured: Boolean!
  "Formats this platform has: post | short | video | story | video_note. The first is the default."
  formats: [String!]!
  "The audience the account speaks to; null = none chosen."
  audienceId: Int
  audience: Audience
  "Language of the posts — the audience's (null without an audience). Read-only: change the audience."
  language: String
  "IANA timezone of the readers; null = the project's."
  timezone: String
  "Best posting time HH:MM in the account's timezone; null = any time."
  postTime: String
  "off | daily | twice_weekly (Mon, Thu) | weekly (Mon) | biweekly — how often the agent checks comments/reviews."
  feedbackCheck: String!
  feedbackNextAt: String
  feedbackLastAt: String
  createdAt: String!
  updatedAt: String!
  lastPublishedAt: String
  "Variants of this account currently in failed."
  failedCount: Int!
}

type AccountGroup {
  category: String!
  accounts: [Account!]!
}

input AccountInput {
  name: String
  socialNetwork: String
  "Defaults from socialNetwork on create (maps/2GIS… → listing, Dzen/VC… → blog, else social)."
  category: String
  url: String
  postingDescription: String
  cadence: String
  isActive: Boolean
  "agent | openpost | human. openpost only for networks OpenPost can post to itself (telegram); else VALIDATION."
  publishMode: String
  "Audience of the same project; the account takes its language. null clears."
  audienceId: Int
  "IANA timezone; null or an empty string = the project timezone."
  timezone: String
  "HH:MM; null or an empty string clears."
  postTime: String
  "off | daily | twice_weekly | weekly | biweekly"
  feedbackCheck: String
}

"One line of a readiness check."
type ReadinessCheck {
  "content (the post vs its format) | delivery (who sends it, bot rights)"
  group: String!
  ok: Boolean!
  "error (won't go out) | warning (goes out, not as intended) | info"
  level: String!
  text: String!
}

"Can this variant go out as its format: content checks + the sender (Telegram: bot rights, business connection)."
type PublishReadiness {
  variantId: Int!
  format: String!
  "Russian name of the format on this platform: Пост, Shorts, Reels, Клип, Сторис, Кружок…"
  formatLabel: String!
  publishMode: String!
  "No error-level check failed."
  ok: Boolean!
  "«@bot → Канал», «Агент», «Человек вручную»"
  sender: String
  checks: [ReadinessCheck!]!
}

"Result of checking OpenPost's sender credentials against the platform (e.g. Telegram getMe + getChat)."
type SenderCheck {
  ok: Boolean!
  "e.g. «@my_bot → Кофейня»"
  label: String
  "Why it does not work, in Russian (e.g. «бот не добавлен в канал администратором»)."
  error: String
}

# ---- topics (темы, RubricModel) ---------------------------------------------------------------

type Topic {
  id: Int!
  projectId: Int!
  name: String!
  color: String
  prompt: String
  expectedOutput: String
  "text | image | video | carousel | article | story"
  formats: [String!]!
  createdAt: String!
  updatedAt: String!
}

input TopicInput {
  name: String
  color: String
  prompt: String
  expectedOutput: String
  formats: [String!]
}

# ---- audiences (аудитории: who platforms speak to, with the language) ----------------------

"Who a group of the project's platforms speaks to, e.g. «Англоговорящие рестораторы». Owns the language of its accounts."
type Audience {
  id: Int!
  projectId: Int!
  name: String!
  "Who they are and how to talk to them; passed to the agent."
  description: String
  "Lowercase language code; every account of the audience posts in it."
  language: String
  "The audience's accounts, by id."
  accounts: [Account!]!
  createdAt: String!
  updatedAt: String!
}

input AudienceInput {
  name: String
  description: String
  "ru, en, es, pt-br…; null or an empty string clears (for all its accounts too)."
  language: String
}

# ---- chunks (чанки: ready pieces the agent gets with its tasks) ----------------------------------

"Where an auto chunk applies: every non-empty list must match; all empty = everywhere."
type ChunkBindings {
  topicIds: [Int!]!
  postTypeIds: [Int!]!
  audienceIds: [Int!]!
  accountIds: [Int!]!
  networks: [String!]!
  "post | short | video | story | video_note (кружок)"
  formats: [String!]!
}

input ChunkBindingsInput {
  topicIds: [Int!]
  postTypeIds: [Int!]
  audienceIds: [Int!]
  accountIds: [Int!]
  networks: [String!]
  "post | short | video | story | video_note"
  formats: [String!]
}

"One version of a chunk's content (immutable)."
type ChunkVersion {
  id: Int!
  chunkId: Int!
  number: Int!
  text: String
  usage: String
  mediaIds: [Int!]!
  media: [Media!]!
  "What changed."
  note: String
  createdByUserId: Int
  createdByWorkerId: Int
  createdAt: String!
}

"A ready piece of the project (prompt, text, links, logo, sticker, audio, video, template…) the agent gets with its tasks."
type Chunk {
  id: Int!
  projectId: Int!
  name: String!
  "prompt | text | link | logo | image | sticker | audio | video | template | file"
  kind: String!
  "Must be used (else: when it fits)."
  required: Boolean!
  "Attached by its bindings (else: only when a plan or task names it)."
  auto: Boolean!
  isActive: Boolean!
  bindings: ChunkBindings!
  currentVersion: ChunkVersion
  "All versions, newest first."
  versions: [ChunkVersion!]!
  createdAt: String!
  updatedAt: String!
}

"name, kind, required, auto, isActive, bindings change the chunk; text, usage, mediaIds (+ note) make a new version."
input ChunkInput {
  name: String
  kind: String
  required: Boolean
  auto: Boolean
  isActive: Boolean
  bindings: ChunkBindingsInput
  text: String
  usage: String
  mediaIds: [Int!]
  note: String
}

"A chunk a human attaches to a task (e.g. «На доработку») and what to do with it there."
input ChunkRequestInput {
  chunkId: Int!
  note: String
}

type TaskChunkFile {
  id: Int!
  name: String!
  kind: String!
  mimeType: String!
  size: Int!
  url: String!
}

"A chunk as a task pinned it."
type TaskChunk {
  chunkId: Int!
  versionId: Int!
  version: Int
  "Current version of the chunk now (newer than version = changed after the task was made)."
  latestVersion: Int
  name: String!
  kind: String
  required: Boolean!
  text: String
  usage: String
  media: [TaskChunkFile!]!
  "Only for these of the task's accounts; null = all."
  forAccountIds: [Int!]
  "Only for variants of these formats; null = any."
  forFormats: [String!]
  "explicit (named by the plan / task) | auto (matched by bindings)"
  source: String!
  "What to do with it in this task (a human's instruction)."
  note: String
  deleted: Boolean!
}

# ---- post types (типы постов: preset platform sets) -----------------------------------------

"A named set of the project's platforms, e.g. «Анонс». Fills the platforms of new posts, tasks and plans. Each platform writes in its audience's language."
type PostType {
  id: Int!
  projectId: Int!
  name: String!
  "What kind of post this is; passed to the agent."
  description: String
  accountIds: [Int!]!
  "The type's accounts in its order (deleted accounts dropped)."
  accounts: [Account!]!
  "Preselected in new publications and tasks (one per project)."
  isDefault: Boolean!
  createdAt: String!
  updatedAt: String!
}

input PostTypeInput {
  name: String
  description: String
  accountIds: [Int!]
  isDefault: Boolean
}

# ---- content plans ----------------------------------------------------------------------------

"The UI form of a cron. weekdays: 1=Mon..7=Sun."
type PlanSchedule {
  "daily | weekly | monthly"
  frequency: String!
  "HH:MM, project timezone"
  time: String!
  weekdays: [Int!]
  monthDay: Int
}

input PlanScheduleInput {
  frequency: String!
  time: String!
  weekdays: [Int!]
  monthDay: Int
}

type ContentPlan {
  id: Int!
  projectId: Int!
  name: String!
  isActive: Boolean!
  cron: String!
  "null when the cron is not a simple daily/weekly/monthly one («свой cron»)."
  schedule: PlanSchedule
  brief: String!
  topicId: Int
  topic: Topic
  "When set, the plan publishes to the type's platforms minus excludedAccountIds; accountIds is ignored."
  postTypeId: Int
  postType: PostType
  excludedAccountIds: [Int!]!
  "The platform made first on each run (null = the first one); after its approval a human picks the next ones."
  prototypeAccountId: Int
  "Account id → variant format the plan asks for there."
  variantFormats: JSON!
  accountIds: [Int!]!
  "Chunks every run attaches, on top of the auto ones that match."
  chunkIds: [Int!]!
  chunks: [Chunk!]!
  "Effective platforms (from the post type when bound)."
  accounts: [Account!]!
  formats: [String!]!
  lastRunAt: String
  nextRunAt: String
  "Next 3 fire times (ISO), project timezone applied. Empty when the cron is invalid."
  nextRuns: [String!]!
  "Run history: tasks created by this plan, newest first."
  runs(limit: Int = 20): [Task!]!
  createdAt: String!
  updatedAt: String!
}

"Either cron or schedule (not both) on create; on update either may be given to change it."
input ContentPlanInput {
  name: String
  isActive: Boolean
  cron: String
  schedule: PlanScheduleInput
  brief: String
  topicId: Int
  "null unbinds the plan from its post type."
  postTypeId: Int
  excludedAccountIds: [Int!]
  prototypeAccountId: Int
  variantFormats: JSON
  accountIds: [Int!]
  chunkIds: [Int!]
  formats: [String!]
}

type CronPreview {
  cron: String!
  schedule: PlanSchedule
  nextRuns: [String!]!
}

type PlanRunResult {
  planId: Int!
  taskId: Int!
  ranAt: String!
  task: Task
}

# ---- tasks (задания) --------------------------------------------------------------------------

type Task {
  id: Int!
  projectId: Int!
  "generate | revise | publish | update_listing | verify (check a platform-scheduled post went out) | unschedule (remove a post the agent queued on the platform) | check_feedback (read new comments/reviews; result = FeedbackReport) | manual (a human's reminder; agents never get it)"
  type: String!
  "pending | claimed | done | failed | cancelled"
  status: String!
  title: String!
  instructions: String
  planId: Int
  publicationId: Int
  variantId: Int
  accountIds: [Int!]!
  payload: JSON
  runAt: String!
  workerId: Int
  assignedWorkerId: Int
  "Name of the worker holding (or assigned to) the task."
  workerName: String
  claimedAt: String
  lockedUntil: String
  attempt: Int!
  maxAttempts: Int!
  result: JSON
  lastError: String
  createdAt: String!
  finishedAt: String
  "plan (from a content plan) | auto (revise/publish/verify/unschedule created by a decision, check_feedback by the account's schedule) | human"
  source: String!
  "The agent's stage plan and where it is now; null until it reports (reset on every claim)."
  progress: TaskProgress
  "Last sign of life from the holder (claim, heartbeat or progress)."
  lastActivityAt: String
  "Questions of the agent waiting for a human answer."
  openQuestionCount: Int!
}

type TaskStage {
  key: String!
  title: String!
  "pending | active | done | skipped | failed"
  status: String!
  startedAt: String
  finishedAt: String
  note: String
}

type TaskProgress {
  stages: [TaskStage!]!
  current: String
  percent: Int
  message: String
  updatedAt: String!
}

type TaskQuestionOption {
  label: String!
  description: String
}

type TaskQuestionAnswer {
  "Chosen option labels."
  selected: [String!]!
  text: String
}

"A question the agent asked a human on a task."
type TaskQuestion {
  id: Int!
  taskId: Int!
  projectId: Int!
  workerId: Int
  header: String
  question: String!
  options: [TaskQuestionOption!]!
  multiSelect: Boolean!
  allowOther: Boolean!
  "open | answered | cancelled"
  status: String!
  answer: TaskQuestionAnswer
  answeredByUserId: Int
  answeredAt: String
  createdAt: String!
  "The task it is about."
  task: Task
}

"A line of the task's work log: lifecycle (kind status) or the agent's plan / progress."
type TaskLogEntry {
  id: Int!
  taskId: Int!
  attempt: Int!
  "status | plan | progress | question | answer"
  kind: String!
  "info | warn | error"
  level: String!
  stage: String
  message: String!
  percent: Int
  data: JSON
  "user | agent | system"
  actorType: String!
  userId: Int
  workerId: Int
  createdAt: String!
}

type TaskPage {
  items: [Task!]!
  total: Int!
}

input TaskFilterInput {
  projectId: Int
  status: [String!]
  type: [String!]
  workerId: Int
  limit: Int
  offset: Int
}

type TaskProject {
  id: Int!
  name: String!
  description: String
  agentPrompt: String
  timezone: String!
}

type TaskTopic {
  id: Int!
  name: String!
  prompt: String
  expectedOutput: String
  formats: [String!]!
}

"Task card: the task with everything the agent gets for it."
type TaskContext {
  task: Task!
  project: TaskProject!
  topic: TaskTopic
  accounts: [Account!]!
  variant: Variant
  currentRevision: Revision
  lastFeedback: String
  "Open video review notes handed to the agent with the task."
  videoNotes: [VideoNote!]!
  "Result publication (generate: the one created for the task; revise/publish: the variant's)."
  publication: Publication
  "Journal entries written while working on this task."
  events: [ReviewEvent!]!
  "Questions the agent asked on this task, with answers."
  questions: [TaskQuestion!]!
  "Chunks pinned to the task (the versions the agent gets)."
  chunks: [TaskChunk!]!
  "The task's work log (lifecycle + the agent's progress), oldest first."
  log(limit: Int = 500): [TaskLogEntry!]!
}

"«Новое задание». type defaults to generate; title defaults to the start of instructions."
input CreateTaskInput {
  "Account id → variant format (post, short, video, story, video_note) the human wants there."
  variantFormats: JSON
  projectId: Int!
  type: String
  title: String
  instructions: String
  accountIds: [Int!]
  "The post type the platforms came from; stored in payload.postType for the agent."
  postTypeId: Int
  "generate: which of accountIds is made first (null = the first one); the others wait (payload.prototype)."
  prototypeAccountId: Int
  topicId: Int
  formats: [String!]
  "When the task may be taken (default now)."
  runAt: String
  "Desired publish time («Когда опубликовать»); null = as soon as possible. Stored in payload.publishAt."
  publishAt: String
  assignedWorkerId: Int
  publicationId: Int
  variantId: Int
  "Reference links; stored in payload.references."
  references: [String!]
  "Reference media (uploaded via POST /api/media/upload); stored in payload.referenceMediaIds."
  referenceMediaIds: [Int!]
  "Chunks to attach on top of the auto ones (generate / update_listing); the task pins their current versions."
  chunkIds: [Int!]
  "chunkId → what to do with that chunk in this task."
  chunkNotes: JSON
}

# ---- content: publications, variants, revisions, journal --------------------------------------

type Revision {
  id: Int!
  variantId: Int!
  number: Int!
  content: String!
  title: String
  mediaIds: [Int!]!
  media: [Media!]!
  "user | agent | system"
  authorType: String!
  authorUserId: Int
  authorWorkerId: Int
  note: String
  "Video edit data from the agent: {scenes: [{start, end, label}], subtitles: [{start, end, text}]} (seconds)."
  video: JSON
  createdAt: String!
}

type ReviewEvent {
  id: Int!
  variantId: Int!
  revisionId: Int
  "created | revision_added | submitted | approved | changes_requested | rejected | approval_revoked | redo_requested | publish_started | published | publish_failed | manual_published | reassigned | cancelled | commented | generation_started | publish_returned | generation_returned | scheduled | unschedule_requested"
  action: String!
  fromStatus: String
  toStatus: String
  comment: String
  actorType: String!
  userId: Int
  workerId: Int
  taskId: Int
  data: JSON
  createdAt: String!
}

type PublicationInfo {
  id: Int!
  projectId: Int!
  name: String!
  topicId: Int
  scheduledAt: String
}

"The post for one platform; approved and published on its own."
type Variant {
  id: Int!
  publicationId: Int!
  publication: PublicationInfo!
  accountId: Int
  account: Account
  "draft | generating | pending_review | changes_requested | approved | rejected | publishing | scheduled | published | failed | cancelled"
  status: String!
  content: String!
  mediaIds: [Int!]!
  media: [Media!]!
  scheduledAt: String
  "scheduledAt, else the publication's scheduledAt."
  effectiveScheduledAt: String
  currentRevisionId: Int
  currentRevisionNumber: Int
  currentRevision: Revision
  approvedRevisionId: Int
  approvedAt: String
  approvedByUserId: Int
  externalUrl: String
  screenshotMediaId: Int
  screenshotUrl: String
  publishedAt: String
  "status scheduled: when it goes out — queued by the agent on the platform's own delayed posting, or in OpenPost's sender."
  platformScheduledAt: String
  "agent | openpost — who publishes it (the account's publishMode)."
  publishMode: String!
  "post | short | video | story | video_note — what it is on the platform."
  format: String!
  errorReason: String
  needsHuman: Boolean!
  openTaskId: Int
  "When the variant last entered pending_review (queue waiting time)."
  waitingSince: String
  "Oldest first."
  revisions: [Revision!]!
  "Journal, oldest first."
  events: [ReviewEvent!]!
  "Video review notes, by time (all statuses; open ones carry over between revisions)."
  videoNotes: [VideoNote!]!
  "Other live variants of the publication with a video of this one's current revision (shared edits reach them)."
  videoPeers: [NoteAudience!]!
  "Other platforms of the publication with the same picture (shared picture edits reach them)."
  imagePeers: [NoteAudience!]!
}

type VariantPage {
  items: [Variant!]!
  total: Int!
}

input VariantFilterInput {
  "Omit for all accessible projects."
  projectId: Int
  status: [String!]
  accountId: Int
  needsHuman: Boolean
  limit: Int
  offset: Int
}

type Publication {
  id: Int!
  projectId: Int!
  name: String!
  topicId: Int
  topic: Topic
  scheduledAt: String
  "draft | in_progress | approved (all live variants approved/publishing/scheduled) | partially_published | published | needs_help | rejected"
  rollup: String!
  variants: [Variant!]!
  "Only from publication(id): set when it started from a prototype."
  prototype: PublicationPrototype
}

type PublicationPrototype {
  accountId: Int!
  approved: Boolean!
  waitingAccountIds: [Int!]!
  queuedAccountIds: [Int!]!
}

type PublicationPage {
  items: [Publication!]!
  total: Int!
}

input ReviewQueueFilterInput {
  accountId: Int
  topicId: Int
  limit: Int
  offset: Int
}

type ReviewQueueGroup {
  publication: Publication!
  "Only this publication's variants in pending_review."
  variants: [Variant!]!
}

type ReviewQueue {
  groups: [ReviewQueueGroup!]!
  "Pending variants in the project (before the topic filter)."
  total: Int!
}

type SaveRevisionResult {
  revision: Revision!
  variant: Variant!
}

input PublicationVariantInput {
  accountId: Int!
  "post | short | video | story | video_note; omit for the platform's default. A format the platform lacks → VALIDATION."
  format: String
  scheduledAt: String
  content: String!
  title: String
  mediaIds: [Int!]
}

"Manual post. submit=true → variants go to pending_review, else draft."
input CreatePublicationInput {
  projectId: Int!
  name: String!
  topicId: Int
  scheduledAt: String
  submit: Boolean
  variants: [PublicationVariantInput!]!
}

# ---- media ------------------------------------------------------------------------------------

type Media {
  id: Int!
  projectId: Int!
  variantId: Int
  name: String!
  "image | video | audio | other"
  kind: String!
  "agent | user"
  source: String!
  mimeType: String!
  size: Int!
  status: String!
  "GET /media/<id> (cookie auth); ?download=1 saves the original."
  url: String!
  previewUrl: String
  generationPrompt: String
  "video / audio: what ffmpeg found (null until processed)."
  av: MediaAv
  "Sound wave for the timeline (null without sound or before processing)."
  waveform: Waveform
  createdAt: String!
}

type MediaStoryboard {
  "GET: JPEG sprite, tile i (row-major) = frame at i × intervalSec."
  url: String!
  intervalSec: Float!
  count: Int!
  cols: Int!
  rows: Int!
  tileW: Int!
  tileH: Int!
}

type MediaAv {
  "running | done | failed"
  status: String!
  error: String
  durationSec: Float
  width: Int
  height: Int
  fps: Float
  hasVideo: Boolean
  hasAudio: Boolean
  videoCodec: String
  audioCodec: String
  storyboard: MediaStoryboard
  "Light copy for playback in the review (same timeline); null → play the original url."
  proxy: MediaProxy
  "The light copy is being made right now."
  proxyBuilding: Boolean!
}

type MediaProxy {
  "GET: MP4 (H.264/AAC), Range supported."
  url: String!
  width: Int!
  height: Int!
  size: Float!
}

type Waveform {
  bucketSec: Float!
  "Peak per bucket, 0..1."
  peaks: [Float!]!
}

# ---- video review -----------------------------------------------------------------------------

type VideoNoteMessage {
  "user | agent | system"
  actorType: String!
  userId: Int
  workerId: Int
  text: String!
  "done | declined | reopened when the message changed the status"
  status: String
  revisionId: Int
  at: String!
}

type NoteAudience {
  variantId: Int!
  accountId: Int
  accountName: String!
  socialNetwork: String
}

"A review note on a variant's media: timecoded on a video, or a spot / area on a picture (cover): what to change, or a text / image / audio insert."
type VideoNote {
  id: Int!
  "video | image — what the note is placed on (image notes have no time)."
  mediaKind: String
  "The variant the edit was placed on."
  variantId: Int!
  publicationId: Int
  "true: for every platform of the publication with this video; false: only for variantId."
  shared: Boolean!
  "Platforms the edit applies to."
  audience: [NoteAudience!]!
  "The revision the note was placed on."
  revisionId: Int
  revisionNumber: Int
  "The video or picture of that revision."
  mediaId: Int
  "comment | text | image | audio | chunk"
  kind: String!
  startSec: Float!
  "null = a point in time"
  endSec: Float
  text: String
  assetMediaId: Int
  asset: Media
  "kind chunk: the chunk to use (props.chunkId); null if it was deleted."
  chunk: NoteChunk
  "{x, y, w, h (area height, pictures), fullFrame, fontSize, color, background, bold, volume, audioMode, duckDb, chunkId}"
  props: JSON!
  "open | done | declined"
  status: String!
  "The agent's latest answer."
  reply: String
  resolvedRevisionId: Int
  "Where the moment is in the new revision, when the edit shifted it."
  newStartSec: Float
  newEndSec: Float
  thread: [VideoNoteMessage!]!
  authorType: String!
  authorUserId: Int
  authorWorkerId: Int
  frameUrl: String
  endFrameUrl: String
  createdAt: String!
  updatedAt: String!
}

type NoteChunk {
  id: Int!
  name: String!
  kind: String!
}

input VideoNoteInput {
  "comment | text | image | audio | chunk (props.chunkId; text = what to do with it)"
  kind: String
  startSec: Float
  endSec: Float
  text: String
  assetMediaId: Int
  "Video or picture of the current revision (default: its first video, else its first picture). Picture notes ignore startSec/endSec."
  mediaId: Int
  props: JSON
  "For all platforms with this video (default for new edits) or only for this one."
  shared: Boolean
}

type MediaPage {
  items: [Media!]!
  total: Int!
}

"How to upload: POST the raw bytes to url with Content-Type = the file's MIME; the response is a Media JSON."
type MediaUploadInfo {
  url: String!
  method: String!
  maxImageBytes: Float!
  maxVideoBytes: Float!
  allowedMimeTypes: [String!]!
}

# ---- workers (агенты) -------------------------------------------------------------------------

type Worker {
  id: Int!
  name: String!
  "First characters of the key, for display."
  keyPrefix: String!
  "active | paused | revoked"
  status: String!
  "Empty = all of the owner's projects."
  allowedProjectIds: [Int!]!
  lastSeenAt: String
  "online (seen in the last 5 min) | offline | never"
  connection: String!
  "Tasks the worker holds now (claimed)."
  openTaskCount: Int!
  ownerId: Int
  createdAt: String!
}

"The plaintext key is shown once."
type IssuedWorkerKey {
  worker: Worker!
  key: String!
  "Example header: Authorization: Bearer opw_…"
  header: String!
  mcpUrl: String!
}

# ---- notifications (колокольчик) --------------------------------------------------------------

type Notification {
  "ReviewEvent id (review kinds) or task log id (task kinds); unique only with the source — use key."
  id: Int!
  "Unique: review:<id> | task:<id>."
  key: String!
  "submitted | publish_failed | published | manual_published | task_failed (an agent task failed) | task_error (the agent reported it could not do something) | task_question (the agent asks a human)"
  kind: String!
  createdAt: String!
  projectId: Int!
  "Null for a task not tied to a post."
  publicationId: Int
  publicationName: String
  variantId: Int
  "Task kinds: the task."
  taskId: Int
  taskTitle: String
  accountId: Int
  accountName: String
  socialNetwork: String
  comment: String
  actorType: String!
}

extend type Query {
  "Accessible projects with counters (admin: all)."
  projects: [Project!]!
  project(id: Int!): Project

  accounts(projectId: Int!, category: String): [Account!]!
  "Accounts grouped by category: listing, social, blog, community (always four groups)."
  accountGroups(projectId: Int!): [AccountGroup!]!
  account(id: Int!): Account

  topics(projectId: Int!): [Topic!]!
  audiences(projectId: Int!): [Audience!]!
  postTypes(projectId: Int!): [PostType!]!
  chunks(projectId: Int!, includeInactive: Boolean): [Chunk!]!
  chunk(id: Int!): Chunk
  "Which chunks a new task with these settings would get."
  chunkPreview(projectId: Int!, accountIds: [Int!], topicId: Int, postTypeId: Int, chunkIds: [Int!]): [TaskChunk!]!

  contentPlans(projectId: Int!): [ContentPlan!]!
  contentPlan(id: Int!): ContentPlan
  "Live hint for the plan form: give cron or schedule."
  previewCron(projectId: Int!, cron: String, schedule: PlanScheduleInput, count: Int = 3): CronPreview!

  tasks(filter: TaskFilterInput): TaskPage!
  task(id: Int!): TaskContext!
  "Questions of the agent (default: open ones) across accessible projects."
  taskQuestions(projectId: Int, status: [String!]): [TaskQuestion!]!

  "Variants waiting for a decision, grouped by publication."
  reviewQueue(projectId: Int!, filter: ReviewQueueFilterInput): ReviewQueue!
  publication(id: Int!): Publication!
  "Publications of a project, newest first (content board)."
  publications(projectId: Int!, limit: Int, offset: Int): PublicationPage!
  variant(id: Int!): Variant!
  "Results registry (публикация × площадка)."
  variants(filter: VariantFilterInput): VariantPage!
  "Variants whose effective scheduledAt, publishedAt or (status scheduled) platformScheduledAt falls in [from, to)."
  calendar(projectId: Int!, from: String!, to: String!, accountId: Int, status: [String!]): [Variant!]!

  media(projectId: Int!, kind: String, limit: Int, offset: Int): MediaPage!
  "One file by id (a link to it may point past the first page of the library)."
  mediaItem(id: Int!): Media!
  mediaUploadInfo(projectId: Int!): MediaUploadInfo!
  videoNotes(variantId: Int!): [VideoNote!]!

  "The user's workers (admin: all)."
  workers: [Worker!]!

  "Checks the stored sender credentials of a publishMode=openpost account against the platform."
  checkSender(accountId: Int!): SenderCheck!
  "Content vs format and, for publishMode=openpost, the bot's rights for this format (calls the Telegram API)."
  publishReadiness(variantId: Int!): PublishReadiness!

  "Latest submitted / publish_failed / published events across accessible projects, newest first."
  notifications(limit: Int = 30, since: String, projectId: Int, kinds: [String!]): [Notification!]!
}

extend type Mutation {
  createProject(input: ProjectInput!): Project!
  updateProject(id: Int!, input: ProjectInput!): Project!
  "Deletes the project and everything in it."
  deleteProject(id: Int!): Boolean!

  createAccount(projectId: Int!, input: AccountInput!): Account!
  updateAccount(id: Int!, input: AccountInput!): Account!
  deleteAccount(id: Int!): Boolean!
  "Telegram account: checks the bot (getMe + getChat + admin rights) and stores {botToken, chatId} only when the check passes."
  setTelegramSender(accountId: Int!, botToken: String!, chatId: String!): SenderCheck!
  "Telegram stories: stores the bot's business connection (given, or the latest one from getUpdates) when it may manage stories. businessConnectionId empty → clears it."
  setTelegramStories(accountId: Int!, businessConnectionId: String, clear: Boolean): SenderCheck!
  "Removes the stored sender credentials (publishMode stays; sending fails until set again)."
  clearSender(accountId: Int!): Account!

  createTopic(projectId: Int!, input: TopicInput!): Topic!
  updateTopic(id: Int!, input: TopicInput!): Topic!
  deleteTopic(id: Int!): Boolean!

  createAudience(projectId: Int!, input: AudienceInput!): Audience!
  updateAudience(id: Int!, input: AudienceInput!): Audience!
  "Its accounts stay, without an audience and without a language."
  deleteAudience(id: Int!): Boolean!

  "Needs text or mediaIds (version 1)."
  createChunk(projectId: Int!, input: ChunkInput!): Chunk!
  "Content fields given → a new version (becomes current); the rest changes the chunk itself."
  updateChunk(id: Int!, input: ChunkInput!): Chunk!
  "Make an existing version current again."
  setChunkVersion(id: Int!, version: Int!): Chunk!
  "Deletes the chunk and its versions (files stay in Медиа)."
  deleteChunk(id: Int!): Boolean!

  createPostType(projectId: Int!, input: PostTypeInput!): PostType!
  updatePostType(id: Int!, input: PostTypeInput!): PostType!
  "Plans bound to the type keep their current platforms (copied into accountIds)."
  deletePostType(id: Int!): Boolean!

  createContentPlan(projectId: Int!, input: ContentPlanInput!): ContentPlan!
  updateContentPlan(id: Int!, input: ContentPlanInput!): ContentPlan!
  deleteContentPlan(id: Int!): Boolean!
  runPlanNow(id: Int!): PlanRunResult!

  createTask(input: CreateTaskInput!): Task!
  "After the prototype is approved: a task for some of its waiting platforms."
  continuePrototype(publicationId: Int!, accountIds: [Int!]!): Task!
  cancelTask(id: Int!): Task!
  "workerId null = anyone may take it."
  reassignTask(id: Int!, workerId: Int): Task!
  completeTask(id: Int!, result: JSON): Task!
  "Answer the agent's question: chosen option labels and / or text."
  answerTaskQuestion(id: Int!, selected: [String!], text: String): TaskQuestion!

  approveVariant(variantId: Int!, expectedRevisionId: Int!, comment: String): Variant!
  "comment is optional when the variant has open video notes or chunks: they go to the agent with the task. chunks: chunks to use in the rework, each with what to do with it."
  requestChanges(variantId: Int!, comment: String, chunks: [ChunkRequestInput!]): Variant!
  "redo=true → a new generate task for this platform («Сделать заново»)."
  rejectVariant(variantId: Int!, comment: String, redo: Boolean): Variant!
  revokeApproval(variantId: Int!, comment: String): Variant!
  "«Отправить на согласование» (draft/changes_requested → pending_review)."
  submitVariant(variantId: Int!, comment: String): Variant!
  "«Сохранить» (approve=false) / «Сохранить и утвердить» (approve=true): a new revision by the user, then approval of exactly that revision."
  saveVariantRevision(variantId: Int!, content: String!, title: String, mediaIds: [Int!], note: String, approve: Boolean): SaveRevisionResult!
  addVariantComment(variantId: Int!, comment: String!): ReviewEvent!
  createPublication(input: CreatePublicationInput!): Publication!
  addVariant(publicationId: Int!, accountId: Int!, content: String!, title: String, mediaIds: [Int!], submit: Boolean, format: String): Variant!
  "post | short | video | story | video_note. Only before approval (draft, generating, pending_review, changes_requested); else CONFLICT."
  setVariantFormat(variantId: Int!, format: String!): Variant!
  setVariantSchedule(variantId: Int!, scheduledAt: String): Variant!

  "«Повторить» / «Передать другому агенту» (workerId)."
  retryPublish(variantId: Int!, workerId: Int): Variant!
  "«Опубликовал вручную»."
  markPublishedManually(variantId: Int!, externalUrl: String!, screenshotMediaId: Int, publishedAt: String): Variant!
  cancelVariant(variantId: Int!, comment: String): Variant!

  deleteMedia(id: Int!): Boolean!

  "Video review (human): place / change / delete an open note."
  addVideoNote(variantId: Int!, input: VideoNoteInput!): VideoNote!
  updateVideoNote(id: Int!, input: VideoNoteInput!): VideoNote!
  deleteVideoNote(id: Int!): Boolean!
  "Close a note yourself: done | declined."
  resolveVideoNote(id: Int!, status: String!, reply: String): VideoNote!
  reopenVideoNote(id: Int!, comment: String): VideoNote!
  replyVideoNote(id: Int!, text: String!): VideoNote!

  issueWorkerKey(name: String!, allowedProjectIds: [Int!]): IssuedWorkerKey!
  rotateWorkerKey(id: Int!): IssuedWorkerKey!
  setWorkerStatus(id: Int!, status: String!): Worker!
}
`;

export const OPENPOST_V2_GRAPHQL_TYPES: string[] = [OPENPOST_V2_SDL];
