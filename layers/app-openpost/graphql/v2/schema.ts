/**
 * OpenPost v2 GraphQL schema (UI, user session only). Ids are UUID strings (users keep their numbers), dates are ISO-8601 strings,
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
  id: ID!
  name: String!
  description: String
  "Main brief for the agent: tone, audience, what not to do."
  agentPrompt: String
  timezone: String!
  "Telegram chat ids for notifications (settings.notify.telegramChatIds); empty = the owner's Telegram."
  notifyTelegramChatIds: [String!]!
  "Daily collection of post statistics (first week, day 30, day 90)."
  statsSchedule: StatsSchedule!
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
  statsSchedule: StatsScheduleInput
}

# ---- accounts (площадки) ----------------------------------------------------------------------

"The part of the frame a platform shows for a format, centred; x/y/w/h in % of the frame (a circle: the square around it)."
type SafeField {
  format: String!
  "square | circle"
  shape: String!
  x: Float!
  y: Float!
  w: Float!
  h: Float!
  "What goes inside and what may stay outside, for whoever makes the video."
  guide: String!
}

"A platform of the project. Credentials are never exposed."
type Account {
  id: ID!
  projectId: ID!
  name: String!
  "telegram | vk | ok | max | dzen | vc | pikabu | teletype | youtube | instagram | tiktok | yandex_maps | twogis | google_business | zoon | website | twitter | facebook | webhook | other | threads | bluesky | linkedin | reddit | hackernews | medium | devto | sostav | tenchat | workspace | tbank | producthunt | sourceforge | alternativeto | selfhst | dockerhub | github | a2is | soware | toolfox | crmindex | crunchbase | saashub | google_play | app_store | rutube | pinterest | mastodon | discord | viber | tumblr | bitrix24"
  socialNetwork: String!
  "listing | social | blog | community"
  category: String!
  url: String
  postingDescription: String
  cadence: String
  isActive: Boolean!
  "Our own channel. false: someone else's community or feed we only post into — its subscribers are not counted."
  isOwn: Boolean!
  "agent (the agent posts / queues it on the platform) | openpost (OpenPost posts itself via the platform API — Telegram bot) | human (only a person writes and posts; plans create a manual reminder)"
  publishMode: String!
  "publishMode=openpost: the sender's credentials (bot token + chat id) are stored. They are never returned."
  senderConfigured: Boolean!
  "Telegram: a business connection for stories is stored (the bot posts stories on behalf of that account)."
  storiesConfigured: Boolean!
  "Formats this platform has: post | short | video | story | video_note. The first is the default."
  formats: [String!]!
  "Formats whose picture the platform crops (Telegram: a vertical video shows as its centre square, a «кружок» as a circle), in the format's usual frame."
  safeFields: [SafeField!]!
  "The audience the account speaks to; null = none chosen."
  audienceId: ID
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
  "Our own channel (default: false for community, true otherwise)."
  isOwn: Boolean
  "agent | openpost | human. openpost only for networks OpenPost can post to itself (telegram); else VALIDATION."
  publishMode: String
  "Audience of the same project; the account takes its language. null clears."
  audienceId: ID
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

type TargetReview {
  version: String!
  label: String!
}

"Can this variant go out as its format: content checks + the sender (Telegram: bot rights, business connection)."
type PublishReadiness {
  targetReview: TargetReview
  variantId: ID!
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
  id: ID!
  projectId: ID!
  name: String!
  color: String
  prompt: String
  "Compatibility alias for prompt (formerly PostType.description)."
  description: String
  expectedOutput: String
  "text | image | video | carousel | article | story (legacy; prefer variantFormats)"
  formats: [String!]!
  "Target platforms (account ids) configured for this rubric/topic."
  accountIds: [ID!]!
  excludedAccountIds: [ID!]!
  "accounts | rules"
  selectionMode: String!
  audienceRules: JSON!
  networkFormats: JSON!
  "Account id → ordered list of formats (post, short, video, story, video_note)."
  variantFormats: JSON!
  mediaPresets: [String!]!
  "The topic's accounts in its order (deleted accounts dropped)."
  accounts: [Account!]!
  "Preselected in new publications and tasks (one per project)."
  isDefault: Boolean!
  createdAt: String!
  updatedAt: String!
}

input TopicInput {
  name: String
  color: String
  prompt: String
  "Compatibility alias for prompt."
  description: String
  expectedOutput: String
  formats: [String!]
  accountIds: [ID!]
  excludedAccountIds: [ID!]
  selectionMode: String
  audienceRules: JSON
  networkFormats: JSON
  variantFormats: JSON
  mediaPresets: [String!]
  isDefault: Boolean
}

# ---- audiences (аудитории: who platforms speak to, with the language) ----------------------

"Who a group of the project's platforms speaks to, e.g. «Англоговорящие рестораторы». Owns the language of its accounts."
type Audience {
  id: ID!
  projectId: ID!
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
  topicIds: [ID!]!
  postTypeIds: [ID!]!
  audienceIds: [ID!]!
  accountIds: [ID!]!
  networks: [String!]!
  "post | short | video | story | video_note (кружок)"
  formats: [String!]!
}

input ChunkBindingsInput {
  topicIds: [ID!]
  postTypeIds: [ID!]
  audienceIds: [ID!]
  accountIds: [ID!]
  networks: [String!]
  "post | short | video | story | video_note"
  formats: [String!]
}

"One version of a chunk's content (immutable)."
type ChunkVersion {
  id: ID!
  chunkId: ID!
  number: Int!
  text: String
  usage: String
  mediaIds: [ID!]!
  media: [Media!]!
  "What changed."
  note: String
  createdByUserId: Int
  createdByWorkerId: ID
  createdAt: String!
}

"A ready piece of the project (prompt, text, links, logo, sticker, audio, video, template…) the agent gets with its tasks."
type Chunk {
  id: ID!
  projectId: ID!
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
  mediaIds: [ID!]
  note: String
}

"A chunk a human attaches to a task (e.g. «На доработку») and what to do with it there."
input ChunkRequestInput {
  chunkId: ID!
  note: String
}

type TaskChunkFile {
  id: ID!
  name: String!
  kind: String!
  mimeType: String!
  size: Int!
  url: String!
}

"A chunk as a task pinned it."
type TaskChunk {
  chunkId: ID!
  versionId: ID!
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
  forAccountIds: [ID!]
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
  id: ID!
  projectId: ID!
  name: String!
  "What kind of post this is; passed to the agent."
  description: String
  accountIds: [ID!]!
  variantFormats: JSON!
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
  accountIds: [ID!]
  variantFormats: JSON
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
  id: ID!
  projectId: ID!
  "How many ideas a run proposes; 1 with picks 1 = the run writes straight away."
  ideas: Int!
  "How many of the ideas become posts."
  picks: Int!
  "Ask the human which ideas to take before writing."
  askIdeas: Boolean!
  "Skills of the runner every run must use."
  skills: [String!]!
  "What every run should be made with; null = the runner decides."
  exec: ExecProfile
  name: String!
  isActive: Boolean!
  cron: String!
  "null when the cron is not a simple daily/weekly/monthly one («свой cron»)."
  schedule: PlanSchedule
  brief: String!
  topicId: ID
  topic: Topic
  "When set, the plan publishes to the type's platforms minus excludedAccountIds; accountIds is ignored."
  postTypeId: ID
  postType: PostType
  excludedAccountIds: [ID!]!
  "The platform made first on each run (null = the first one); after its approval a human picks the next ones."
  prototypeAccountId: ID
  "Account id → variant format the plan asks for there."
  variantFormats: JSON!
  accountIds: [ID!]!
  "Chunks every run attaches, on top of the auto ones that match."
  chunkIds: [ID!]!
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
  "1..30; with picks 1 and ideas 1 the run writes straight away. More needs a Telegram account."
  ideas: Int
  "1..6, not more than ideas."
  picks: Int
  askIdeas: Boolean
  skills: [String!]
  "{ harness, model, effort }; null = the runner decides."
  exec: JSON
  name: String
  isActive: Boolean
  cron: String
  schedule: PlanScheduleInput
  brief: String
  topicId: ID
  "null unbinds the plan from its post type."
  postTypeId: ID
  excludedAccountIds: [ID!]
  prototypeAccountId: ID
  variantFormats: JSON
  accountIds: [ID!]
  chunkIds: [ID!]
  formats: [String!]
}

"A manual run may differ from the plan this once."
input PlanRunInput {
  ideas: Int
  picks: Int
  askIdeas: Boolean
  "The human's wish for this run."
  note: String
  "{ harness, model, effort } over the plan's."
  exec: JSON
  "Only this worker may take the run."
  workerId: ID
}

type CronPreview {
  cron: String!
  schedule: PlanSchedule
  nextRuns: [String!]!
}

type PlanRunResult {
  planId: ID!
  taskId: ID!
  ranAt: String!
  task: Task
}

# ---- tasks (задания) --------------------------------------------------------------------------

type Task {
  id: ID!
  projectId: ID!
  "generate | revise | publish | update_listing | verify (check a platform-scheduled post went out) | unschedule (remove a post the agent queued on the platform) | check_feedback (read new comments/reviews; result = FeedbackReport) | manual (a human's reminder; agents never get it) | collect_stats (read published posts' statistics: one post from the button, several from the schedule)"
  type: String!
  "pending | claimed | done | failed | cancelled"
  status: String!
  title: String!
  instructions: String
  planId: ID
  publicationId: ID
  variantId: ID
  accountIds: [ID!]!
  payload: JSON
  runAt: String!
  workerId: ID
  assignedWorkerId: ID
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
  "An image or video poster from the related post or task references."
  thumbnailUrl: String
  "The agent's stage plan and where it is now; null until it reports (reset on every claim)."
  progress: TaskProgress
  "Last sign of life from the holder (claim, heartbeat or progress)."
  lastActivityAt: String
  "Questions of the agent waiting for a human answer."
  openQuestionCount: Int!
  "What the task is about: its variant (or the first one of its publication) — platform, format, text, media for the list card."
  variant: Variant
  "What the runner reported it works on in the current attempt (tasks.plan); null = not reported."
  exec: ExecProfile
  "What a human asked the run to use; null = the runner decides."
  requestedExec: ExecProfile
  "The posts an ideas run has made (one run writes several)."
  madePublications: [Publication!]!
}

"Who did the work: harness (ACP agent) · model · thinking effort. Titles come from the advisory catalogue; unknown ids are shown as is."
type ExecProfile {
  "claude | codex | agy | …"
  harness: String
  model: String
  "low | medium | high | xhigh"
  effort: String
  "Claude Code, Codex, Antigravity…"
  harnessTitle: String
  modelTitle: String
  "Быстро | Обычно | Глубоко | Максимально"
  effortTitle: String
  "«Claude Code · Opus · Глубоко»"
  label: String
}

"What a runner (the project/folder holding the task loop) told about itself (workers.announce)."
type RunnerInfo {
  name: String
  host: String
  version: String
  "The runner's own default when a task asks for nothing."
  defaultExec: ExecProfile
  "Skills it can use; a content plan names some of them."
  skills: [RunnerSkill!]!
  reportedAt: String
}

type RunnerSkill {
  name: String!
  description: String
}

type WorkerCapability {
  harness: String!
  harnessTitle: String!
  "Empty = any / unknown."
  models: [String!]!
  efforts: [String!]!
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
  "Ticked in advance: what the agent expects to be chosen."
  recommended: Boolean
}

type TaskQuestionAnswer {
  "Chosen option labels."
  selected: [String!]!
  text: String
}

"A question the agent asked a human on a task."
type TaskQuestion {
  id: ID!
  taskId: ID!
  projectId: ID!
  "ideas = which ideas of a content plan run to write; null = an ordinary question."
  kind: String
  workerId: ID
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
  id: ID!
  taskId: ID!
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
  workerId: ID
  "On plan entries (and when it changed): what the runner reported it works on in this attempt."
  exec: ExecProfile
  createdAt: String!
}

type TaskPage {
  items: [Task!]!
  total: Int!
}

enum TaskSortField {
  runAt
  title
  status
}

enum TaskSortDirection {
  asc
  desc
}

input TaskFilterInput {
  projectId: ID
  status: [String!]
  type: [String!]
  workerId: ID
  "The worker who took the task or, if nobody took it, the assigned worker."
  effectiveWorkerId: ID
  source: String
  socialNetwork: String
  needsAttention: Boolean
  "Hide successful service tasks from the task list."
  hideCompletedSystemTasks: Boolean
  "Limit the age of done and cancelled tasks."
  historyDays: Int
  "Limit the age of successful publish tasks."
  publishedDays: Int
  "Inclusive lower bound on completion time (or runAt for an open task)."
  from: String
  "Exclusive upper bound on completion time (or runAt for an open task)."
  before: String
  sortBy: TaskSortField
  sortDirection: TaskSortDirection
  limit: Int
  offset: Int
}

type TaskProject {
  id: ID!
  name: String!
  description: String
  agentPrompt: String
  timezone: String!
}

type TaskTopic {
  id: ID!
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
  "Skills the content plan wants used."
  skills: [String!]!
  "The human's wish for this run (manual start)."
  runNote: String
  "A run that offers ideas first: { ideas, picks, ask, answered, limit, made }; null otherwise."
  selection: JSON
  "The task's work log (lifecycle + the agent's progress), oldest first."
  log(limit: Int = 500): [TaskLogEntry!]!
}

"«Новое задание». type defaults to generate; title defaults to the start of instructions."
input CreateTaskInput {
  "Account id → variant format (post, short, video, story, video_note) the human wants there."
  variantFormats: JSON
  projectId: ID!
  type: String
  title: String
  instructions: String
  accountIds: [ID!]
  "The post type the platforms came from; stored in payload.postType for the agent."
  postTypeId: ID
  "generate: which of accountIds is made first (null = the first one); the others wait (payload.prototype)."
  prototypeAccountId: ID
  topicId: ID
  formats: [String!]
  "When the task may be taken (default now)."
  runAt: String
  "Desired publish time («Когда опубликовать»); null = as soon as possible. Stored in payload.publishAt."
  publishAt: String
  assignedWorkerId: ID
  publicationId: ID
  variantId: ID
  "Reference links; stored in payload.references."
  references: [String!]
  "Reference media (uploaded via POST /api/media/upload); stored in payload.referenceMediaIds."
  referenceMediaIds: [ID!]
  "Chunks to attach on top of the auto ones (generate / update_listing); the task pins their current versions."
  chunkIds: [ID!]
  "chunkId → what to do with that chunk in this task."
  chunkNotes: JSON
  "{ harness, model, effort } the task should be made with."
  exec: JSON
}

# ---- content: publications, variants, revisions, journal --------------------------------------

type Revision {
  id: ID!
  variantId: ID!
  number: Int!
  content: String!
  title: String
  mediaIds: [ID!]!
  media: [Media!]!
  "user | agent | system"
  authorType: String!
  authorUserId: Int
  authorWorkerId: ID
  note: String
  "Video edit data from the agent: {scenes: [{start, end, label}], subtitles: [{start, end, text}]} (seconds)."
  video: JSON
  "What wrote it: harness · model · effort; null = not recorded (a human, or written before v21)."
  exec: ExecProfile
  "Name of the authoring worker (runner)."
  authorWorkerName: String
  createdAt: String!
}

type ReviewEvent {
  id: ID!
  variantId: ID!
  revisionId: ID
  "created | revision_added | submitted | approved | changes_requested | rejected | approval_revoked | redo_requested | publish_started | published | publish_failed | manual_published | reassigned | cancelled | commented | generation_started | publish_returned | generation_returned | scheduled | unschedule_requested"
  action: String!
  fromStatus: String
  toStatus: String
  comment: String
  actorType: String!
  userId: Int
  workerId: ID
  taskId: ID
  data: JSON
  createdAt: String!
}

type PublicationInfo {
  id: ID!
  projectId: ID!
  name: String!
  topicId: ID
  scheduledAt: String
}

"The post for one platform; approved and published on its own."
type Variant {
  id: ID!
  publicationId: ID!
  publication: PublicationInfo!
  accountId: ID
  account: Account
  "draft | generating | pending_review | changes_requested | approved | rejected | publishing | scheduled | published | failed | cancelled"
  status: String!
  content: String!
  mediaIds: [ID!]!
  media: [Media!]!
  scheduledAt: String
  "scheduledAt, else the publication's scheduledAt."
  effectiveScheduledAt: String
  currentRevisionId: ID
  currentRevisionNumber: Int
  currentRevision: Revision
  approvedRevisionId: ID
  approvedAt: String
  approvedByUserId: Int
  externalUrl: String
  screenshotMediaId: ID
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
  openTaskId: ID
  "The latest publishing run (publish | verify | unschedule | manual task) in any status; its card shows the error and the log. null: no agent run, e.g. OpenPost's sender posts it."
  lastRunTaskId: ID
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
  projectId: ID
  status: [String!]
  accountId: ID
  needsHuman: Boolean
  limit: Int
  offset: Int
}

type Publication {
  id: ID!
  projectId: ID!
  name: String!
  topicId: ID
  topic: Topic
  scheduledAt: String
  "draft | in_progress | approved (all live variants approved/publishing/scheduled) | partially_published | published | needs_help | rejected"
  rollup: String!
  variants: [Variant!]!
  "Only from publication(id): set when it started from a prototype."
  prototype: PublicationPrototype
  formatPlan: PublicationFormatPlan
}

type PublicationFormatPlan {
  name: String!
  targets: [PublicationFormatTarget!]!
  missing: [PublicationFormatTarget!]!
  canFill: Boolean!
}

type PublicationFormatTarget {
  accountId: ID!
  format: String!
}

type PublicationPrototype {
  accountId: ID!
  approved: Boolean!
  waitingAccountIds: [ID!]!
  queuedAccountIds: [ID!]!
}

type PublicationPage {
  items: [Publication!]!
  total: Int!
}

input ReviewQueueFilterInput {
  accountId: ID
  topicId: ID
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

type VideoBuildStatus {
  task: Task
  serverTime: String!
}

input VideoBuildInput {
  requestId: ID!
  expectedRevisionId: ID!
  format: String!
  separate: Boolean!
  frame: String!
  durationSec: Float
  content: String!
  title: String
  mediaIds: [ID!]
  note: String
}

input PublicationVariantInput {
  accountId: ID!
  "post | short | video | story | video_note; omit for the platform's default. A format the platform lacks → VALIDATION."
  format: String
  scheduledAt: String
  content: String!
  title: String
  mediaIds: [ID!]
}

"Manual post. submit=true → variants go to pending_review, else draft."
input UpdatePublicationInput {
  name: String
  "Pass null to clear the topic (rubric); omit to leave unchanged."
  topicId: ID
}

input CreatePublicationInput {
  projectId: ID!
  name: String!
  topicId: ID
  postTypeId: ID
  scheduledAt: String
  submit: Boolean
  variants: [PublicationVariantInput!]!
}

# ---- media ------------------------------------------------------------------------------------

type Media {
  id: ID!
  projectId: ID!
  variantId: ID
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
  workerId: ID
  text: String!
  "done | declined | reopened when the message changed the status"
  status: String
  revisionId: ID
  at: String!
}

type NoteAudience {
  variantId: ID!
  accountId: ID
  accountName: String!
  socialNetwork: String
}

"A review note on a variant's media: timecoded on a video, or a spot / area on a picture (cover): what to change, or a text / image / audio insert."
type VideoNote {
  id: ID!
  "video | image — what the note is placed on (image notes have no time)."
  mediaKind: String
  "The variant the edit was placed on."
  variantId: ID!
  publicationId: ID
  "true: for every platform of the publication with this video; false: only for variantId."
  shared: Boolean!
  "Platforms the edit applies to."
  audience: [NoteAudience!]!
  "The revision the note was placed on."
  revisionId: ID
  revisionNumber: Int
  "The video or picture of that revision."
  mediaId: ID
  "comment | text | image | audio | chunk"
  kind: String!
  startSec: Float!
  "null = a point in time"
  endSec: Float
  text: String
  assetMediaId: ID
  asset: Media
  "kind chunk: the chunk to use (props.chunkId); null if it was deleted."
  chunk: NoteChunk
  "{x, y, w, h (area height, pictures), fullFrame, fontSize, color, background, bold, volume, audioMode, duckDb, chunkId}"
  props: JSON!
  "open | done | declined"
  status: String!
  "When the human sent the edit to the agent; null = a draft (open, not sent yet)."
  sentAt: String
  "The agent's latest answer."
  reply: String
  resolvedRevisionId: ID
  "Where the moment is in the new revision, when the edit shifted it."
  newStartSec: Float
  newEndSec: Float
  thread: [VideoNoteMessage!]!
  authorType: String!
  authorUserId: Int
  authorWorkerId: ID
  frameUrl: String
  endFrameUrl: String
  createdAt: String!
  updatedAt: String!
}

type UnsentEdits {
  variantId: ID!
  publicationId: ID!
  publicationName: String!
  accountName: String!
  socialNetwork: String
  "Open edits not sent yet, placed on this variant."
  count: Int!
  noteIds: [ID!]!
}

type NoteChunk {
  id: ID!
  name: String!
  kind: String!
}

input VideoNoteInput {
  "comment | text | image | audio | chunk (props.chunkId; text = what to do with it)"
  kind: String
  startSec: Float
  endSec: Float
  text: String
  assetMediaId: ID
  "Video or picture of the current revision (default: its first video, else its first picture). Picture notes ignore startSec/endSec."
  mediaId: ID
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
  id: ID!
  name: String!
  "First characters of the key, for display."
  keyPrefix: String!
  "active | paused | revoked"
  status: String!
  "Empty = all of the owner's projects."
  allowedProjectIds: [ID!]!
  lastSeenAt: String
  "online (seen in the last 5 min) | offline | never"
  connection: String!
  "Tasks the worker holds now (claimed)."
  openTaskCount: Int!
  ownerId: Int
  createdAt: String!
  "What the runner said about itself (workers.announce); null = never announced."
  runner: RunnerInfo
  "Harnesses it can run; empty = unknown."
  capabilities: [WorkerCapability!]!
  "null = a full key; consult = a key for the conversation runner: reads the project and answers ChatGPT's conversations, nothing else."
  scope: String
  "The owner lets it act in their name: review verdicts, answers to agents' questions, browser sign-in."
  actsForOwner: Boolean!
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
  id: ID!
  "Unique: review:<id> | task:<id>."
  key: String!
  "submitted | publish_failed | published | manual_published | task_failed (an agent task failed) | task_error (the agent reported it could not do something) | task_question (the agent asks a human)"
  kind: String!
  createdAt: String!
  projectId: ID!
  "Null for a task not tied to a post."
  publicationId: ID
  publicationName: String
  variantId: ID
  "Task kinds: the task."
  taskId: ID
  taskTitle: String
  accountId: ID
  accountName: String
  socialNetwork: String
  comment: String
  actorType: String!
}

# ---- add a platform: what is carried over -----------------------------------------------------

"The variant a new platform is made from."
type AdaptSource {
  revisionId: ID!
  variantId: ID!
  name: String!
  language: String
  status: String!
  format: String!
  approved: Boolean!
}

"One edit or chunk of the publication's other platforms that could go into the new one."
type AdaptItem {
  "chunk:<id> | edit:<id> — what include / exclude name."
  key: String!
  kind: String!
  title: String!
  detail: String!
  from: [String!]!
  fromLanguage: String
  "Its text is put into the new platform's language."
  translate: Boolean!
  "The default: carried over."
  include: Boolean!
  "Why it is skipped, or a remark on an included one."
  reason: String
  chunkId: ID
  noteId: ID
}

type AdaptPlan {
  version: String!
  manual: Boolean!
  publicationId: ID!
  accountId: ID!
  accountName: String!
  format: String!
  language: String
  source: AdaptSource
  items: [AdaptItem!]!
}

type AdaptResult {
  variant: Variant!
  taskId: ID!
  "Keys of the items that went into the agent's task."
  carried: [String!]!
}

extend type Query {
  "Accessible projects with counters (admin: all)."
  projects: [Project!]!
  project(id: ID!): Project

  accounts(projectId: ID!, category: String): [Account!]!
  "Accounts grouped by category: listing, social, blog, community (always four groups)."
  accountGroups(projectId: ID!): [AccountGroup!]!
  account(id: ID!): Account

  topics(projectId: ID!): [Topic!]!
  audiences(projectId: ID!): [Audience!]!
  postTypes(projectId: ID!): [PostType!]!
  chunks(projectId: ID!, includeInactive: Boolean): [Chunk!]!
  chunk(id: ID!): Chunk
  "Which chunks a new task with these settings would get."
  chunkPreview(projectId: ID!, accountIds: [ID!], topicId: ID, postTypeId: ID, chunkIds: [ID!]): [TaskChunk!]!

  contentPlans(projectId: ID!): [ContentPlan!]!
  contentPlan(id: ID!): ContentPlan
  "Live hint for the plan form: give cron or schedule."
  previewCron(projectId: ID!, cron: String, schedule: PlanScheduleInput, count: Int = 3): CronPreview!

  tasks(filter: TaskFilterInput): TaskPage!
  task(id: ID!): TaskContext!
  videoBuild(variantId: ID!): VideoBuildStatus!
  "Questions of the agent (default: open ones) across accessible projects."
  taskQuestions(projectId: ID, status: [String!]): [TaskQuestion!]!

  "Variants waiting for a decision, grouped by publication."
  reviewQueue(projectId: ID!, filter: ReviewQueueFilterInput): ReviewQueue!
  publication(id: ID!): Publication!
  "What a new platform would carry over from the publication's other platforms (nothing is created)."
  adaptPlan(publicationId: ID!, accountId: ID!, format: String, variantId: ID): AdaptPlan!
  "Publications of a project, newest first (content board)."
  publications(projectId: ID!, limit: Int, offset: Int): PublicationPage!
  variant(id: ID!): Variant!
  "Results registry (публикация × площадка)."
  variants(filter: VariantFilterInput): VariantPage!
  "Variants whose effective scheduledAt, publishedAt or (status scheduled) platformScheduledAt falls in [from, to)."
  calendar(projectId: ID!, from: String!, to: String!, accountId: ID, status: [String!]): [Variant!]!

  media(projectId: ID!, kind: String, limit: Int, offset: Int): MediaPage!
  "One file by id (a link to it may point past the first page of the library)."
  mediaItem(id: ID!): Media!
  mediaUploadInfo(projectId: ID!): MediaUploadInfo!
  videoNotes(variantId: ID!): [VideoNote!]!
  "Variants waiting for review with edits placed but not sent to the agent yet."
  unsentEdits(projectId: ID!): [UnsentEdits!]!

  "The user's workers (admin: all)."
  workers: [Worker!]!
  "Names of harnesses, models and efforts to ask a run for: { harnesses: [{ key, title, models, efforts }], efforts: [{ id, title }] }. Advisory."
  execCatalog: JSON!

  "Checks the stored sender credentials of a publishMode=openpost account against the platform."
  checkSender(accountId: ID!): SenderCheck!
  "Content vs format and, for publishMode=openpost, the bot's rights for this format (calls the Telegram API)."
  publishReadiness(variantId: ID!): PublishReadiness!

  "Latest submitted / publish_failed / published events across accessible projects, newest first."
  notifications(limit: Int = 30, since: String, projectId: ID, kinds: [String!]): [Notification!]!
}

extend type Mutation {
  createProject(input: ProjectInput!): Project!
  updateProject(id: ID!, input: ProjectInput!): Project!
  "Deletes the project and everything in it."
  deleteProject(id: ID!): Boolean!

  createAccount(projectId: ID!, input: AccountInput!): Account!
  updateAccount(id: ID!, input: AccountInput!): Account!
  deleteAccount(id: ID!): Boolean!
  "Telegram account: checks the bot (getMe + getChat + admin rights) and stores {botToken, chatId} only when the check passes."
  setTelegramSender(accountId: ID!, botToken: String!, chatId: String!): SenderCheck!
  "Telegram stories: stores the bot's business connection (given, or the latest one from getUpdates) when it may manage stories. businessConnectionId empty → clears it."
  setTelegramStories(accountId: ID!, businessConnectionId: String, clear: Boolean): SenderCheck!
  "Removes the stored sender credentials (publishMode stays; sending fails until set again)."
  clearSender(accountId: ID!): Account!

  createTopic(projectId: ID!, input: TopicInput!): Topic!
  updateTopic(id: ID!, input: TopicInput!): Topic!
  deleteTopic(id: ID!): Boolean!

  createAudience(projectId: ID!, input: AudienceInput!): Audience!
  updateAudience(id: ID!, input: AudienceInput!): Audience!
  "Its accounts stay, without an audience and without a language."
  deleteAudience(id: ID!): Boolean!

  "Needs text or mediaIds (version 1)."
  createChunk(projectId: ID!, input: ChunkInput!): Chunk!
  "Content fields given → a new version (becomes current); the rest changes the chunk itself."
  updateChunk(id: ID!, input: ChunkInput!): Chunk!
  "Make an existing version current again."
  setChunkVersion(id: ID!, version: Int!): Chunk!
  "Deletes the chunk and its versions (files stay in Медиа)."
  deleteChunk(id: ID!): Boolean!

  createPostType(projectId: ID!, input: PostTypeInput!): PostType!
  updatePostType(id: ID!, input: PostTypeInput!): PostType!
  "Plans bound to the type keep their current platforms (copied into accountIds)."
  deletePostType(id: ID!): Boolean!

  createContentPlan(projectId: ID!, input: ContentPlanInput!): ContentPlan!
  updateContentPlan(id: ID!, input: ContentPlanInput!): ContentPlan!
  deleteContentPlan(id: ID!): Boolean!
  runPlanNow(id: ID!, input: PlanRunInput): PlanRunResult!

  createTask(input: CreateTaskInput!): Task!
  "After the prototype is approved: a task for some of its waiting platforms."
  continuePrototype(publicationId: ID!, accountIds: [ID!]!): Task!
  cancelTask(id: ID!): Task!
  "Human only: dismiss a failed task, keeping its error in task history."
  dismissTask(id: ID!): Task!
  "workerId null = anyone may take it."
  reassignTask(id: ID!, workerId: ID): Task!
  completeTask(id: ID!, result: JSON): Task!
  "Answer the agent's question: chosen option labels and / or text."
  answerTaskQuestion(id: ID!, selected: [String!], text: String): TaskQuestion!

  approveVariant(variantId: ID!, expectedRevisionId: ID!, comment: String): Variant!
  "comment is optional when the variant has open video notes or chunks: they go to the agent with the task. chunks: chunks to use in the rework, each with what to do with it."
  requestChanges(variantId: ID!, comment: String, chunks: [ChunkRequestInput!], "Shared edits also go to the other platforms with the same video. Default: this variant only." allPlatforms: Boolean): Variant!
  "«Отправить правки» for several variants (the task list): each variant's open edits become its revise task. Variants no longer waiting for review are skipped."
  sendEdits(variantIds: [ID!]!, comment: String, allPlatforms: Boolean): [Variant!]!
  "redo=true → a new generate task for this platform («Сделать заново»)."
  rejectVariant(variantId: ID!, comment: String, redo: Boolean): Variant!
  revokeApproval(variantId: ID!, comment: String): Variant!
  "«Отправить на согласование» (draft/changes_requested → pending_review)."
  submitVariant(variantId: ID!, comment: String): Variant!
  "«Сохранить» (approve=false) / «Сохранить и утвердить» (approve=true): a new revision by the user, then approval of exactly that revision."
  saveVariantRevision(variantId: ID!, expectedRevisionId: ID, expectedTargetVersion: String, content: String!, title: String, mediaIds: [ID!], note: String, approve: Boolean): SaveRevisionResult!
  queueVideoBuild(variantId: ID!, input: VideoBuildInput!): Task!
  addVariantComment(variantId: ID!, comment: String!): ReviewEvent!
  createPublication(input: CreatePublicationInput!): Publication!
  "Update a publication's name and/or topic (rubric) without resetting variant approvals."
  updatePublication(id: ID!, input: UpdatePublicationInput!): Publication!
  fillPublicationFormats(publicationId: ID!): Int!
  addVariant(publicationId: ID!, accountId: ID!, content: String!, title: String, mediaIds: [ID!], submit: Boolean, format: String): Variant!
  "Add a platform from the closest approved variant and give the agent the rework: language, frame, note, and the edits and chunks left on (exclude turns off, include turns on by key)."
  adaptVariant(publicationId: ID!, accountId: ID!, format: String, variantId: ID, expectedPlanVersion: String, translate: Boolean, frame: String, convert: String, note: String, include: [String!], exclude: [String!]): AdaptResult!
  "post | short | video | story | video_note. Only before approval (draft, generating, pending_review, changes_requested); else CONFLICT."
  setVariantFormat(variantId: ID!, format: String!): Variant!
  setVariantSchedule(variantId: ID!, scheduledAt: String): Variant!

  "«Повторить» / «Передать другому агенту» (workerId)."
  retryPublish(variantId: ID!, workerId: ID): Variant!
  "«Опубликовал вручную»."
  markPublishedManually(variantId: ID!, externalUrl: String!, screenshotMediaId: ID, publishedAt: String): Variant!
  cancelVariant(variantId: ID!, comment: String): Variant!

  deleteMedia(id: ID!): Boolean!

  "Video review (human): place / change / delete an open note."
  addVideoNote(variantId: ID!, input: VideoNoteInput!): VideoNote!
  updateVideoNote(id: ID!, input: VideoNoteInput!): VideoNote!
  deleteVideoNote(id: ID!): Boolean!
  "Cancel the unsent edits of these variants (the task list): new ones are deleted, reopened ones return to the agent's answer. Returns how many."
  discardEdits(variantIds: [ID!]!): Int!
  "Close a note yourself: done | declined."
  resolveVideoNote(id: ID!, status: String!, reply: String): VideoNote!
  reopenVideoNote(id: ID!, comment: String): VideoNote!
  replyVideoNote(id: ID!, text: String!): VideoNote!

  "scope: consult = a key for the conversation runner (devtools/consultRunner.ts): reads the project and answers conversations only."
  issueWorkerKey(name: String!, allowedProjectIds: [ID!], scope: String): IssuedWorkerKey!
  rotateWorkerKey(id: ID!): IssuedWorkerKey!
  setWorkerStatus(id: ID!, status: String!): Worker!
  "Let the agent act in your name, or take it back. Only the agent's owner can allow it; there is no MCP tool for this."
  setWorkerActsForOwner(id: ID!, allowed: Boolean!): Worker!
}
`;

export const OPENPOST_V2_GRAPHQL_TYPES: string[] = [OPENPOST_V2_SDL];
