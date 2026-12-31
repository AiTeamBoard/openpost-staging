/*
 * G2 (review queue, publication editor, history): GraphQL v2 documents and the shapes they return.
 * Source of truth: layers/app-openpost/graphql/v2/schema.ts.
 */
import { asId } from "@/v2/url";
import { EXEC_FIELDS } from "@/v2/exec";
import { GraphQLClientError, graphqlRequest } from "@/lib/graphql";
import type { AccountPublishMode, ActorType, MediaDTO, ReviewEventDTO, RevisionDTO, VariantStatus } from "@/v2/types";
import type { VariantFormat } from "@/v2/formats";
import { STAT_FIELDS, type GPostStat } from "@/v2/stats";

// ---- shapes ------------------------------------------------------------------------------

export type GMedia = MediaDTO;

export interface GAccount {
  id: string;
  name: string;
  socialNetwork: string;
  category: string;
  url: string | null;
  isActive: boolean;
  /** Formats the platform has (first = default): post | short | video | story | video_note. */
  formats?: string[];
  /** Formats whose picture the platform crops (Telegram: a vertical video → the centre square, «кружок» → circle). */
  safeFields?: Array<{ format: string; shape: "square" | "circle"; x: number; y: number; w: number; h: number; guide: string }>;
  publishMode?: AccountPublishMode;
  /** Language of the account's posts — its audience's (ru, en, es…); null = not set. */
  language?: string | null;
  /** Who the account speaks to; null = no audience. */
  audience?: { id: string; name: string; language: string | null } | null;
}

export interface GTopic {
  id: string;
  name: string;
  color: string | null;
}

export interface GRevision extends RevisionDTO {
  media: GMedia[];
}

export type GEvent = ReviewEventDTO;

export interface GVariant {
  id: string;
  publicationId: string;
  accountId: string | null;
  account: GAccount | null;
  status: VariantStatus;
  content: string;
  mediaIds: string[];
  media: GMedia[];
  scheduledAt: string | null;
  effectiveScheduledAt: string | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
  currentRevision: GRevision | null;
  approvedRevisionId: string | null;
  approvedAt: string | null;
  approvedByUserId: number | null;
  externalUrl: string | null;
  screenshotUrl: string | null;
  publishedAt: string | null;
  /** v3: when the post is queued to go out (status `scheduled`). */
  platformScheduledAt: string | null;
  /** v3: who publishes — the agent or OpenPost's own sender. */
  publishMode: AccountPublishMode;
  /** post | short | video | story | video_note */
  format: VariantFormat;
  errorReason: string | null;
  needsHuman: boolean;
  openTaskId: string | null;
  waitingSince: string | null;
}

export interface GVariantFull extends GVariant {
  revisions: GRevision[];
  events: GEvent[];
  videoNotes: GVideoNote[];
  /** Other platforms of the publication with the same video (shared edits reach them). */
  videoPeers: GNoteAudience[];
  /** Other platforms of the publication with the same picture. */
  imagePeers?: GNoteAudience[];
  /** The waiting or running collect_stats task of a published post. */
  statsTaskId: string | null;
  /** Measurements of the published post, oldest first. */
  stats: GPostStat[];
}

export interface GNoteAudience {
  variantId: string;
  accountId: string | null;
  accountName: string;
  socialNetwork: string | null;
}

// ---- video review ------------------------------------------------------------------------

export type VideoNoteKind = "comment" | "text" | "image" | "audio" | "chunk";
export type VideoNoteStatus = "open" | "done" | "declined";
export type AudioMode = "overlay" | "replace" | "duck";

export interface VideoNoteProps {
  x?: number;
  y?: number;
  w?: number;
  /** Area height on a picture or video frame, % of its height. */
  h?: number;
  fullFrame?: boolean;
  fontSize?: number;
  color?: string;
  background?: string | null;
  bold?: boolean;
  volume?: number;
  audioMode?: AudioMode;
  duckDb?: number;
  /** chunk: the chunk of the project to use there. */
  chunkId?: string;
}

export interface GVideoNoteMessage {
  actorType: ActorType;
  userId: number | null;
  workerId: string | null;
  text: string;
  status: VideoNoteStatus | "reopened" | null;
  revisionId: string | null;
  at: string;
}

export interface GVideoNote {
  id: string;
  /** video: timecoded; image: a mark on a picture (no time). */
  mediaKind: "video" | "image" | null;
  variantId: string;
  publicationId: string | null;
  /** For every platform with this video (true) or only for `variantId`. */
  shared: boolean;
  /** Platforms the edit applies to. */
  audience: GNoteAudience[];
  revisionId: string | null;
  revisionNumber: number | null;
  mediaId: string | null;
  kind: VideoNoteKind;
  startSec: number;
  endSec: number | null;
  text: string | null;
  assetMediaId: string | null;
  asset: GMedia | null;
  /** kind chunk: the chunk (null if deleted since). */
  chunk: { id: string; name: string; kind: string } | null;
  props: VideoNoteProps;
  status: VideoNoteStatus;
  /** When the human sent it to the agent; null = a draft. */
  sentAt: string | null;
  reply: string | null;
  resolvedRevisionId: string | null;
  newStartSec: number | null;
  newEndSec: number | null;
  thread: GVideoNoteMessage[];
  authorType: ActorType;
  authorUserId: number | null;
  authorWorkerId: string | null;
  frameUrl: string | null;
  endFrameUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VideoNoteInput {
  kind?: VideoNoteKind;
  startSec?: number;
  endSec?: number | null;
  text?: string | null;
  assetMediaId?: string | null;
  mediaId?: string | null;
  props?: VideoNoteProps;
  shared?: boolean;
}

export interface GWaveform {
  bucketSec: number;
  peaks: number[];
}

/** Sound waves of the variant's media (all revisions), by media id. Fetched apart: they are bulky. */
export function fetchWaveforms(variantId: string) {
  return graphqlRequest<{ variant: { revisions: Array<{ media: Array<{ id: string; waveform: GWaveform | null }> }> } }>(
    `query G2Waveforms($id: ID!) { variant(id: $id) { revisions { media { id waveform { bucketSec peaks } } } } }`,
    { id: variantId },
  ).then((d) => {
    const out: Record<string, GWaveform> = {};
    for (const r of d.variant.revisions) for (const m of r.media) if (m.waveform) out[m.id] = m.waveform;
    return out;
  });
}

export const videoNoteMutations = {
  add: (variantId: string, input: VideoNoteInput) =>
    graphqlRequest<{ addVideoNote: GVideoNote }>(
      `mutation G2AddNote($variantId: ID!, $input: VideoNoteInput!) { addVideoNote(variantId: $variantId, input: $input) { ${VIDEO_NOTE} } }`,
      { variantId, input },
    ).then((d) => d.addVideoNote),
  update: (id: string, input: VideoNoteInput) =>
    graphqlRequest<{ updateVideoNote: GVideoNote }>(
      `mutation G2UpdateNote($id: ID!, $input: VideoNoteInput!) { updateVideoNote(id: $id, input: $input) { ${VIDEO_NOTE} } }`,
      { id, input },
    ).then((d) => d.updateVideoNote),
  remove: (id: string) => graphqlRequest(`mutation G2DeleteNote($id: ID!) { deleteVideoNote(id: $id) }`, { id }),
  resolve: (id: string, status: "done" | "declined", reply?: string | null) =>
    graphqlRequest(`mutation G2ResolveNote($id: ID!, $status: String!, $reply: String) { resolveVideoNote(id: $id, status: $status, reply: $reply) { id status } }`, {
      id,
      status,
      reply: reply ?? null,
    }),
  reopen: (id: string, comment?: string | null) =>
    graphqlRequest(`mutation G2ReopenNote($id: ID!, $comment: String) { reopenVideoNote(id: $id, comment: $comment) { id status } }`, {
      id,
      comment: comment ?? null,
    }),
  reply: (id: string, text: string) =>
    graphqlRequest(`mutation G2ReplyNote($id: ID!, $text: String!) { replyVideoNote(id: $id, text: $text) { id } }`, { id, text }),
};

export interface GPublication {
  id: string;
  projectId: string;
  name: string;
  topicId: string | null;
  topic: GTopic | null;
  scheduledAt: string | null;
  rollup: string;
  variants: GVariantFull[];
  formatPlan?: {
    name: string;
    targets: Array<{ accountId: string; format: VariantFormat }>;
    missing: Array<{ accountId: string; format: VariantFormat }>;
    canFill: boolean;
  } | null;
  prototype?: { accountId: string; approved: boolean; waitingAccountIds: string[]; queuedAccountIds: string[] } | null;
}

export interface GQueueGroup {
  publication: { id: string; name: string; topic: GTopic | null; scheduledAt: string | null };
  variants: GVariant[];
}

export interface GWorker {
  id: string;
  name: string;
}

// ---- fragments ---------------------------------------------------------------------------

const MEDIA = `id projectId variantId name kind source mimeType size status url previewUrl generationPrompt createdAt
  av { status error durationSec width height fps hasVideo hasAudio storyboard { url intervalSec count cols rows tileW tileH }
    proxy { url width height size } proxyBuilding }`;
const REVISION = `id variantId number content title mediaIds authorType authorUserId authorWorkerId authorWorkerName note video exec { ${EXEC_FIELDS} } createdAt media { ${MEDIA} }`;
const AUDIENCE = `variantId accountId accountName socialNetwork`;
export const VIDEO_NOTE = `id mediaKind variantId publicationId shared audience { ${AUDIENCE} } revisionId revisionNumber mediaId kind startSec endSec text assetMediaId asset { ${MEDIA} }
  chunk { id name kind } props status sentAt reply resolvedRevisionId newStartSec newEndSec thread { actorType userId workerId text status revisionId at }
  authorType authorUserId authorWorkerId frameUrl endFrameUrl createdAt updatedAt`;
const ACCOUNT = `id name socialNetwork category url isActive formats safeFields { format shape x y w h guide } publishMode language audience { id name language }`;
const VARIANT = `id publicationId accountId account { ${ACCOUNT} } status content mediaIds media { ${MEDIA} }
  scheduledAt effectiveScheduledAt currentRevisionId currentRevisionNumber currentRevision { ${REVISION} }
  approvedRevisionId approvedAt approvedByUserId externalUrl screenshotUrl publishedAt platformScheduledAt publishMode format
  errorReason needsHuman openTaskId waitingSince`;
const EVENT = `id variantId revisionId action fromStatus toStatus comment actorType userId workerId taskId data createdAt`;
const VARIANT_FULL = `${VARIANT} statsTaskId stats { ${STAT_FIELDS} extra } revisions { ${REVISION} } events { ${EVENT} } videoNotes { ${VIDEO_NOTE} } videoPeers { ${AUDIENCE} } imagePeers { ${AUDIENCE} }`;

// ---- errors ------------------------------------------------------------------------------

/** `extensions.code` of the first GraphQL error (CONFLICT, INVALID_TRANSITION, …). */
export function errorCode(e: unknown): string | null {
  if (e instanceof GraphQLClientError) {
    const first = e.errors[0] as { extensions?: { code?: unknown } } | undefined;
    return typeof first?.extensions?.code === "string" ? first.extensions.code : null;
  }
  return null;
}

export const CONFLICT_MESSAGE = "Появилась новая версия — проверьте ещё раз";

const CODE_MESSAGES: Record<string, string> = {
  CONFLICT: CONFLICT_MESSAGE,
  INVALID_TRANSITION: "Это действие сейчас недоступно: статус варианта уже изменился. Обновите страницу.",
  FORBIDDEN: "Нет доступа",
  NOT_FOUND: "Не найдено",
  UNAUTHENTICATED: "Нужно войти заново",
};

/** User-facing Russian message for an API error. */
export function errorMessage(e: unknown): string {
  const code = errorCode(e);
  if (code && code !== "VALIDATION" && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
  if (e instanceof Error && e.message) return e.message;
  return "Не удалось выполнить действие";
}

// ---- queries -----------------------------------------------------------------------------

export function fetchReviewQueue(projectId: string, filter: { accountId?: string | null; topicId?: string | null }) {
  return graphqlRequest<{ reviewQueue: { groups: GQueueGroup[]; total: number } }>(
    `query G2Queue($projectId: ID!, $filter: ReviewQueueFilterInput) {
      reviewQueue(projectId: $projectId, filter: $filter) {
        total
        groups { publication { id name scheduledAt topic { id name color } } variants { ${VARIANT} } }
      }
    }`,
    { projectId, filter: { accountId: filter.accountId ?? null, topicId: filter.topicId ?? null } },
  ).then((d) => d.reviewQueue);
}

export function fetchProjectRefs(projectId: string) {
  return graphqlRequest<{ accounts: GAccount[]; topics: GTopic[]; project: { id: string; name: string; timezone: string } | null }>(
    `query G2Refs($projectId: ID!) {
      project(id: $projectId) { id name timezone }
      accounts(projectId: $projectId) { ${ACCOUNT} }
      topics(projectId: $projectId) { id name color }
    }`,
    { projectId },
  );
}

export function fetchWorkers() {
  return graphqlRequest<{ workers: GWorker[] }>(`query G2Workers { workers { id name } }`).then((d) => d.workers);
}

export function fetchPublication(id: string) {
  return graphqlRequest<{ publication: GPublication }>(
    `query G2Publication($id: ID!) {
      publication(id: $id) { id projectId name topicId topic { id name color } scheduledAt rollup prototype { accountId approved waitingAccountIds queuedAccountIds } formatPlan { name canFill targets { accountId format } missing { accountId format } } variants { ${VARIANT_FULL} } }
    }`,
    { id },
  ).then((d) => d.publication);
}

/** One variant with revisions, journal and video notes (the queue's video review). */
export function fetchVariantFull(id: string) {
  return graphqlRequest<{ variant: GVariantFull }>(`query G2VariantFull($id: ID!) { variant(id: $id) { ${VARIANT_FULL} } }`, { id }).then((d) => d.variant);
}

export function fetchMediaLibrary(projectId: string, kind?: string | null) {
  return graphqlRequest<{ media: { items: GMedia[]; total: number }; mediaUploadInfo: MediaUploadInfo }>(
    `query G2Media($projectId: ID!, $kind: String) {
      media(projectId: $projectId, kind: $kind, limit: 200) { total items { ${MEDIA} } }
      mediaUploadInfo(projectId: $projectId) { url method maxImageBytes maxVideoBytes allowedMimeTypes }
    }`,
    { projectId, kind: kind ?? null },
  );
}

export interface MediaUploadInfo {
  url: string;
  method: string;
  maxImageBytes: number;
  maxVideoBytes: number;
  allowedMimeTypes: string[];
}

// ---- mutations ---------------------------------------------------------------------------

const V = `variant { id status currentRevisionId }`;

export const mutations = {
  collectStats: (variantId: string) =>
    graphqlRequest(`mutation G2CollectStats($variantId: ID!) { collectVariantStats(variantId: $variantId) { id } }`, { variantId }),
  updatePublicationTopic: (id: string, topicId: string | null) =>
    graphqlRequest<{ updatePublication: { id: string; topicId: string | null } }>(
      `mutation G2UpdatePublicationTopic($id: ID!, $input: UpdatePublicationInput!) { updatePublication(id: $id, input: $input) { id topicId } }`,
      { id, input: { topicId } },
    ),
  approve: (variantId: string, expectedRevisionId: string) =>
    graphqlRequest(`mutation G2Approve($variantId: ID!, $rev: ID!) { approveVariant(variantId: $variantId, expectedRevisionId: $rev) { id status } }`, {
      variantId,
      rev: expectedRevisionId,
    }),
  requestChanges: (variantId: string, comment: string, chunks?: Array<{ chunkId: string; note: string | null }>, allPlatforms?: boolean) =>
    graphqlRequest(
      `mutation G2Changes($variantId: ID!, $comment: String, $chunks: [ChunkRequestInput!], $allPlatforms: Boolean) { requestChanges(variantId: $variantId, comment: $comment, chunks: $chunks, allPlatforms: $allPlatforms) { id status } }`,
      { variantId, comment, chunks: chunks?.length ? chunks : null, allPlatforms: allPlatforms === true },
    ),
  reject: (variantId: string, comment: string | undefined, redo: boolean) =>
    graphqlRequest(
      `mutation G2Reject($variantId: ID!, $comment: String, $redo: Boolean) { rejectVariant(variantId: $variantId, comment: $comment, redo: $redo) { id status } }`,
      { variantId, comment: comment ?? null, redo },
    ),
  revoke: (variantId: string, comment?: string) =>
    graphqlRequest(`mutation G2Revoke($variantId: ID!, $comment: String) { revokeApproval(variantId: $variantId, comment: $comment) { id status } }`, {
      variantId,
      comment: comment ?? null,
    }),
  submit: (variantId: string, comment?: string) =>
    graphqlRequest(`mutation G2Submit($variantId: ID!, $comment: String) { submitVariant(variantId: $variantId, comment: $comment) { id status } }`, {
      variantId,
      comment: comment ?? null,
    }),
  saveRevision: (input: { variantId: string; expectedRevisionId: string | null; expectedTargetVersion?: string | null; content: string; title: string | null; mediaIds: string[]; note?: string | null; approve: boolean }) =>
    graphqlRequest<{ saveVariantRevision: { revision: { id: string; number: number }; variant: { id: string; status: string } } }>(
      `mutation G2Save($variantId: ID!, $expectedRevisionId: ID, $expectedTargetVersion: String, $content: String!, $title: String, $mediaIds: [ID!], $note: String, $approve: Boolean) {
        saveVariantRevision(variantId: $variantId, expectedRevisionId: $expectedRevisionId, expectedTargetVersion: $expectedTargetVersion, content: $content, title: $title, mediaIds: $mediaIds, note: $note, approve: $approve) {
          revision { id number } ${V}
        }
      }`,
      { ...input, expectedTargetVersion: input.expectedTargetVersion ?? null, note: input.note ?? null },
    ),
  comment: (variantId: string, comment: string) =>
    graphqlRequest(`mutation G2Comment($variantId: ID!, $comment: String!) { addVariantComment(variantId: $variantId, comment: $comment) { id } }`, {
      variantId,
      comment,
    }),
  cancel: (variantId: string, comment?: string) =>
    graphqlRequest(`mutation G2Cancel($variantId: ID!, $comment: String) { cancelVariant(variantId: $variantId, comment: $comment) { id status } }`, {
      variantId,
      comment: comment ?? null,
    }),
  schedule: (variantId: string, scheduledAt: string | null) =>
    graphqlRequest(
      `mutation G2Schedule($variantId: ID!, $scheduledAt: String) { setVariantSchedule(variantId: $variantId, scheduledAt: $scheduledAt) { id scheduledAt } }`,
      { variantId, scheduledAt },
    ),
  fillFormats: (publicationId: string) =>
    graphqlRequest<{ fillPublicationFormats: number }>(
      `mutation G2FillFormats($publicationId: ID!) { fillPublicationFormats(publicationId: $publicationId) }`,
      { publicationId },
    ).then((d) => d.fillPublicationFormats),
  addVariant: (input: {
    publicationId: string;
    accountId: string;
    content: string;
    title: string | null;
    mediaIds: string[];
    submit: boolean;
    format?: VariantFormat | null;
  }) =>
    graphqlRequest<{ addVariant: { id: string } }>(
      `mutation G2AddVariant($publicationId: ID!, $accountId: ID!, $content: String!, $title: String, $mediaIds: [ID!], $submit: Boolean, $format: String) {
        addVariant(publicationId: $publicationId, accountId: $accountId, content: $content, title: $title, mediaIds: $mediaIds, submit: $submit, format: $format) { id }
      }`,
      { ...input, format: input.format ?? null },
    ).then((d) => d.addVariant),
  /** What a new platform would carry over from the publication's other platforms (nothing is created). */
  adaptPlan: (publicationId: string, accountId: string, format: VariantFormat, variantId?: string) =>
    graphqlRequest<{ adaptPlan: GAdaptPlan }>(
      `query G2AdaptPlan($publicationId: ID!, $accountId: ID!, $format: String, $variantId: ID) {
        adaptPlan(publicationId: $publicationId, accountId: $accountId, format: $format, variantId: $variantId) {
          accountId format language manual version
          source { variantId revisionId name language status format approved }
          items { key kind title detail from fromLanguage translate include reason }
        }
      }`,
      { publicationId, accountId, format, variantId },
    ).then((d) => d.adaptPlan),
  /** Queue exactly the source and version shown in the preview. */
  adaptVariant: (input: {
    publicationId: string;
    variantId: string;
    expectedPlanVersion: string;
    accountId: string;
    format: VariantFormat | null;
    translate: boolean | null;
    frame: string | null;
    convert: string | null;
    note: string | null;
    include: string[];
    exclude: string[];
  }) =>
    graphqlRequest<{ adaptVariant: { taskId: string; variant: { id: string } } }>(
      `mutation G2AdaptVariant($publicationId: ID!, $accountId: ID!, $format: String, $variantId: ID!, $expectedPlanVersion: String!, $translate: Boolean, $frame: String, $convert: String, $note: String, $include: [String!], $exclude: [String!]) {
        adaptVariant(publicationId: $publicationId, accountId: $accountId, format: $format, variantId: $variantId, expectedPlanVersion: $expectedPlanVersion, translate: $translate, frame: $frame, convert: $convert, note: $note, include: $include, exclude: $exclude) { taskId variant { id } }
      }`,
      input,
    ).then((d) => d.adaptVariant),
  setFormat: (variantId: string, format: VariantFormat) =>
    graphqlRequest<{ setVariantFormat: { id: string; format: VariantFormat } }>(
      `mutation G2SetFormat($variantId: ID!, $format: String!) { setVariantFormat(variantId: $variantId, format: $format) { id format } }`,
      { variantId, format },
    ).then((d) => d.setVariantFormat),
  queueVideoBuild: (variantId: string, input: {
    requestId: string;
    expectedRevisionId: string;
    format: VariantFormat;
    separate: boolean;
    frame: string;
    durationSec: number | null;
    content: string;
    title: string | null;
    mediaIds: string[];
    note: string | null;
  }) =>
    graphqlRequest<{ queueVideoBuild: GVideoBuildTask }>(
      `mutation G2QueueVideoBuild($variantId: ID!, $input: VideoBuildInput!) {
        queueVideoBuild(variantId: $variantId, input: $input) {
          id variantId status runAt claimedAt lastError payload
          progress { current percent message }
        }
      }`,
      { variantId, input },
    ).then((d) => d.queueVideoBuild),
  cancelTask: (id: string) =>
    graphqlRequest<{ cancelTask: { id: string; status: string } }>(
      `mutation G2CancelTask($id: ID!) { cancelTask(id: $id) { id status } }`,
      { id },
    ).then((d) => d.cancelTask),
  createPublication: (input: {
    projectId: string;
    name: string;
    topicId: string | null;
    postTypeId?: string | null;
    scheduledAt: string | null;
    submit: boolean;
    variants: Array<{ accountId: string; content: string; title: string | null; mediaIds: string[]; format?: VariantFormat | null }>;
  }) =>
    graphqlRequest<{ createPublication: { id: string; variants: Array<{ id: string }> } }>(
      `mutation G2CreatePublication($input: CreatePublicationInput!) { createPublication(input: $input) { id variants { id } } }`,
      { input },
    ).then((d) => d.createPublication),
};

// ---- readiness ---------------------------------------------------------------------------

export interface GReadinessCheck {
  group: "content" | "delivery";
  ok: boolean;
  level: "error" | "warning" | "info";
  text: string;
}

export interface GReadiness {
  targetReview: { version: string; label: string } | null;
  variantId: string;
  format: VariantFormat;
  formatLabel: string;
  publishMode: AccountPublishMode;
  ok: boolean;
  sender: string | null;
  checks: GReadinessCheck[];
}

/** Content vs format + the bot's rights for this format (Telegram API call on the server). */
export async function fetchReadiness(variantId: string): Promise<GReadiness> {
  const d = await graphqlRequest<{ publishReadiness: GReadiness }>(
    `query G2Readiness($variantId: ID!) { publishReadiness(variantId: $variantId) { variantId format formatLabel publishMode ok sender targetReview { version label } checks { group ok level text } } }`,
    { variantId },
  );
  return d.publishReadiness;
}

/** Raw upload: POST bytes to /api/media/upload?projectId=&name= with the file's Content-Type. */
export async function uploadMedia(projectId: string, file: File): Promise<GMedia> {
  const url = `/api/media/upload?projectId=${encodeURIComponent(String(projectId))}&name=${encodeURIComponent(file.name)}`;
  const res = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // non-JSON error body
  }
  if (!res.ok) {
    const p = payload as { error?: unknown; message?: unknown } | null;
    const msg = typeof p?.message === "string" ? p.message : typeof p?.error === "string" ? p.error : `HTTP ${res.status}`;
    throw new Error(`Не удалось загрузить «${file.name}»: ${msg}`);
  }
  return payload as GMedia;
}

// ---- helpers -----------------------------------------------------------------------------

export const ACTOR_NAME_FALLBACK: Record<ActorType, string> = { user: "человек", agent: "агент", system: "система" };

/** «2026-12-01T10:00» for <input type="datetime-local"> in the browser's timezone. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export const idParam = (v: unknown): string | null => asId(v);

export function continuePrototype(publicationId: string, accountIds: string[]) {
  return graphqlRequest<{ continuePrototype: { id: string } }>(
    `mutation G2ContinuePrototype($publicationId: ID!, $accountIds: [ID!]!) {
      continuePrototype(publicationId: $publicationId, accountIds: $accountIds) { id }
    }`,
    { publicationId, accountIds },
  );
}

export interface GAdaptItem {
  key: string;
  kind: "chunk" | "edit";
  title: string;
  detail: string;
  from: string[];
  fromLanguage: string | null;
  translate: boolean;
  include: boolean;
  reason: string | null;
}

export interface GAdaptPlan {
  version: string;
  accountId: string;
  format: VariantFormat;
  manual: boolean;
  language: string | null;
  source: { variantId: string; revisionId: string; name: string; language: string | null; status: string; format: string; approved: boolean } | null;
  items: GAdaptItem[];
}

export interface GVideoBuildMeta {
  requestId: string;
  sourceVariantId: string;
  sourceRevisionId: string;
  targetRevisionId: string;
  format: VariantFormat;
  frame: string;
  durationSec: number | null;
  separate: boolean;
  draft: { content: string; title?: string | null; mediaIds?: string[]; note?: string | null };
}

export interface GVideoBuildTask {
  id: string;
  variantId: string | null;
  status: string;
  runAt: string;
  claimedAt: string | null;
  lastError: string | null;
  payload: { videoBuild?: GVideoBuildMeta } | null;
  progress: { current: string | null; percent: number | null; message: string | null } | null;
}

export interface GVideoBuildStatus {
  task: GVideoBuildTask | null;
  serverTime: string;
}

export async function fetchVideoBuild(variantId: string): Promise<GVideoBuildStatus> {
  const d = await graphqlRequest<{ videoBuild: GVideoBuildStatus }>(
    `query G2VideoBuild($variantId: ID!) {
      videoBuild(variantId: $variantId) {
        serverTime
        task {
          id variantId status runAt claimedAt lastError payload
          progress { current percent message }
        }
      }
    }`,
    { variantId },
  );
  return d.videoBuild;
}
