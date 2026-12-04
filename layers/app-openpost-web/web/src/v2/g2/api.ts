/*
 * G2 (review queue, publication editor, history): GraphQL v2 documents and the shapes they return.
 * Source of truth: layers/app-openpost/graphql/v2/schema.ts.
 */
import { GraphQLClientError, graphqlRequest } from "@/lib/graphql";
import type { AccountPublishMode, ActorType, MediaDTO, ReviewEventDTO, RevisionDTO, VariantStatus } from "@/v2/types";
import type { VariantFormat } from "@/v2/formats";

// ---- shapes ------------------------------------------------------------------------------

export type GMedia = MediaDTO;

export interface GAccount {
  id: number;
  name: string;
  socialNetwork: string;
  category: string;
  url: string | null;
  isActive: boolean;
  /** Formats the platform has (first = default): post | short | video | story | video_note. */
  formats?: string[];
  publishMode?: AccountPublishMode;
  /** Language of the account's posts — its audience's (ru, en, es…); null = not set. */
  language?: string | null;
  /** Who the account speaks to; null = no audience. */
  audience?: { id: number; name: string; language: string | null } | null;
}

export interface GTopic {
  id: number;
  name: string;
  color: string | null;
}

export interface GRevision extends RevisionDTO {
  media: GMedia[];
}

export type GEvent = ReviewEventDTO;

export interface GVariant {
  id: number;
  publicationId: number;
  accountId: number | null;
  account: GAccount | null;
  status: VariantStatus;
  content: string;
  mediaIds: number[];
  media: GMedia[];
  scheduledAt: string | null;
  effectiveScheduledAt: string | null;
  currentRevisionId: number | null;
  currentRevisionNumber: number | null;
  currentRevision: GRevision | null;
  approvedRevisionId: number | null;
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
  openTaskId: number | null;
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
}

export interface GNoteAudience {
  variantId: number;
  accountId: number | null;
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
  /** Area height on a picture, % of its height. */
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
  chunkId?: number;
}

export interface GVideoNoteMessage {
  actorType: ActorType;
  userId: number | null;
  workerId: number | null;
  text: string;
  status: VideoNoteStatus | "reopened" | null;
  revisionId: number | null;
  at: string;
}

export interface GVideoNote {
  id: number;
  /** video: timecoded; image: a mark on a picture (no time). */
  mediaKind: "video" | "image" | null;
  variantId: number;
  publicationId: number | null;
  /** For every platform with this video (true) or only for `variantId`. */
  shared: boolean;
  /** Platforms the edit applies to. */
  audience: GNoteAudience[];
  revisionId: number | null;
  revisionNumber: number | null;
  mediaId: number | null;
  kind: VideoNoteKind;
  startSec: number;
  endSec: number | null;
  text: string | null;
  assetMediaId: number | null;
  asset: GMedia | null;
  /** kind chunk: the chunk (null if deleted since). */
  chunk: { id: number; name: string; kind: string } | null;
  props: VideoNoteProps;
  status: VideoNoteStatus;
  reply: string | null;
  resolvedRevisionId: number | null;
  newStartSec: number | null;
  newEndSec: number | null;
  thread: GVideoNoteMessage[];
  authorType: ActorType;
  authorUserId: number | null;
  authorWorkerId: number | null;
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
  assetMediaId?: number | null;
  mediaId?: number | null;
  props?: VideoNoteProps;
  shared?: boolean;
}

export interface GWaveform {
  bucketSec: number;
  peaks: number[];
}

/** Sound waves of the variant's media (all revisions), by media id. Fetched apart: they are bulky. */
export function fetchWaveforms(variantId: number) {
  return graphqlRequest<{ variant: { revisions: Array<{ media: Array<{ id: number; waveform: GWaveform | null }> }> } }>(
    `query G2Waveforms($id: Int!) { variant(id: $id) { revisions { media { id waveform { bucketSec peaks } } } } }`,
    { id: variantId },
  ).then((d) => {
    const out: Record<number, GWaveform> = {};
    for (const r of d.variant.revisions) for (const m of r.media) if (m.waveform) out[m.id] = m.waveform;
    return out;
  });
}

export const videoNoteMutations = {
  add: (variantId: number, input: VideoNoteInput) =>
    graphqlRequest<{ addVideoNote: GVideoNote }>(
      `mutation G2AddNote($variantId: Int!, $input: VideoNoteInput!) { addVideoNote(variantId: $variantId, input: $input) { ${VIDEO_NOTE} } }`,
      { variantId, input },
    ).then((d) => d.addVideoNote),
  update: (id: number, input: VideoNoteInput) =>
    graphqlRequest<{ updateVideoNote: GVideoNote }>(
      `mutation G2UpdateNote($id: Int!, $input: VideoNoteInput!) { updateVideoNote(id: $id, input: $input) { ${VIDEO_NOTE} } }`,
      { id, input },
    ).then((d) => d.updateVideoNote),
  remove: (id: number) => graphqlRequest(`mutation G2DeleteNote($id: Int!) { deleteVideoNote(id: $id) }`, { id }),
  resolve: (id: number, status: "done" | "declined", reply?: string | null) =>
    graphqlRequest(`mutation G2ResolveNote($id: Int!, $status: String!, $reply: String) { resolveVideoNote(id: $id, status: $status, reply: $reply) { id status } }`, {
      id,
      status,
      reply: reply ?? null,
    }),
  reopen: (id: number, comment?: string | null) =>
    graphqlRequest(`mutation G2ReopenNote($id: Int!, $comment: String) { reopenVideoNote(id: $id, comment: $comment) { id status } }`, {
      id,
      comment: comment ?? null,
    }),
  reply: (id: number, text: string) =>
    graphqlRequest(`mutation G2ReplyNote($id: Int!, $text: String!) { replyVideoNote(id: $id, text: $text) { id } }`, { id, text }),
};

export interface GPublication {
  id: number;
  projectId: number;
  name: string;
  topicId: number | null;
  topic: GTopic | null;
  scheduledAt: string | null;
  rollup: string;
  variants: GVariantFull[];
  prototype?: { accountId: number; approved: boolean; waitingAccountIds: number[]; queuedAccountIds: number[] } | null;
}

export interface GQueueGroup {
  publication: { id: number; name: string; topic: GTopic | null; scheduledAt: string | null };
  variants: GVariant[];
}

export interface GWorker {
  id: number;
  name: string;
}

// ---- fragments ---------------------------------------------------------------------------

const MEDIA = `id projectId variantId name kind source mimeType size status url previewUrl generationPrompt createdAt
  av { status error durationSec width height fps hasVideo hasAudio storyboard { url intervalSec count cols rows tileW tileH }
    proxy { url width height size } proxyBuilding }`;
const REVISION = `id variantId number content title mediaIds authorType authorUserId authorWorkerId note video createdAt media { ${MEDIA} }`;
const AUDIENCE = `variantId accountId accountName socialNetwork`;
export const VIDEO_NOTE = `id mediaKind variantId publicationId shared audience { ${AUDIENCE} } revisionId revisionNumber mediaId kind startSec endSec text assetMediaId asset { ${MEDIA} }
  chunk { id name kind } props status reply resolvedRevisionId newStartSec newEndSec thread { actorType userId workerId text status revisionId at }
  authorType authorUserId authorWorkerId frameUrl endFrameUrl createdAt updatedAt`;
const ACCOUNT = `id name socialNetwork category url isActive formats publishMode language audience { id name language }`;
const VARIANT = `id publicationId accountId account { ${ACCOUNT} } status content mediaIds media { ${MEDIA} }
  scheduledAt effectiveScheduledAt currentRevisionId currentRevisionNumber currentRevision { ${REVISION} }
  approvedRevisionId approvedAt approvedByUserId externalUrl screenshotUrl publishedAt platformScheduledAt publishMode format
  errorReason needsHuman openTaskId waitingSince`;
const EVENT = `id variantId revisionId action fromStatus toStatus comment actorType userId workerId taskId data createdAt`;
const VARIANT_FULL = `${VARIANT} revisions { ${REVISION} } events { ${EVENT} } videoNotes { ${VIDEO_NOTE} } videoPeers { ${AUDIENCE} } imagePeers { ${AUDIENCE} }`;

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

export function fetchReviewQueue(projectId: number, filter: { accountId?: number | null; topicId?: number | null }) {
  return graphqlRequest<{ reviewQueue: { groups: GQueueGroup[]; total: number } }>(
    `query G2Queue($projectId: Int!, $filter: ReviewQueueFilterInput) {
      reviewQueue(projectId: $projectId, filter: $filter) {
        total
        groups { publication { id name scheduledAt topic { id name color } } variants { ${VARIANT} } }
      }
    }`,
    { projectId, filter: { accountId: filter.accountId ?? null, topicId: filter.topicId ?? null } },
  ).then((d) => d.reviewQueue);
}

export function fetchProjectRefs(projectId: number) {
  return graphqlRequest<{ accounts: GAccount[]; topics: GTopic[]; project: { id: number; name: string; timezone: string } | null }>(
    `query G2Refs($projectId: Int!) {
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

export function fetchPublication(id: number) {
  return graphqlRequest<{ publication: GPublication }>(
    `query G2Publication($id: Int!) {
      publication(id: $id) { id projectId name topicId topic { id name color } scheduledAt rollup prototype { accountId approved waitingAccountIds queuedAccountIds } variants { ${VARIANT_FULL} } }
    }`,
    { id },
  ).then((d) => d.publication);
}

/** One variant with revisions, journal and video notes (the queue's video review). */
export function fetchVariantFull(id: number) {
  return graphqlRequest<{ variant: GVariantFull }>(`query G2VariantFull($id: Int!) { variant(id: $id) { ${VARIANT_FULL} } }`, { id }).then((d) => d.variant);
}

export function fetchMediaLibrary(projectId: number, kind?: string | null) {
  return graphqlRequest<{ media: { items: GMedia[]; total: number }; mediaUploadInfo: MediaUploadInfo }>(
    `query G2Media($projectId: Int!, $kind: String) {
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
  approve: (variantId: number, expectedRevisionId: number) =>
    graphqlRequest(`mutation G2Approve($variantId: Int!, $rev: Int!) { approveVariant(variantId: $variantId, expectedRevisionId: $rev) { id status } }`, {
      variantId,
      rev: expectedRevisionId,
    }),
  requestChanges: (variantId: number, comment: string, chunks?: Array<{ chunkId: number; note: string | null }>) =>
    graphqlRequest(
      `mutation G2Changes($variantId: Int!, $comment: String, $chunks: [ChunkRequestInput!]) { requestChanges(variantId: $variantId, comment: $comment, chunks: $chunks) { id status } }`,
      { variantId, comment, chunks: chunks?.length ? chunks : null },
    ),
  reject: (variantId: number, comment: string | undefined, redo: boolean) =>
    graphqlRequest(
      `mutation G2Reject($variantId: Int!, $comment: String, $redo: Boolean) { rejectVariant(variantId: $variantId, comment: $comment, redo: $redo) { id status } }`,
      { variantId, comment: comment ?? null, redo },
    ),
  revoke: (variantId: number, comment?: string) =>
    graphqlRequest(`mutation G2Revoke($variantId: Int!, $comment: String) { revokeApproval(variantId: $variantId, comment: $comment) { id status } }`, {
      variantId,
      comment: comment ?? null,
    }),
  submit: (variantId: number, comment?: string) =>
    graphqlRequest(`mutation G2Submit($variantId: Int!, $comment: String) { submitVariant(variantId: $variantId, comment: $comment) { id status } }`, {
      variantId,
      comment: comment ?? null,
    }),
  saveRevision: (input: { variantId: number; content: string; title: string | null; mediaIds: number[]; note?: string | null; approve: boolean }) =>
    graphqlRequest<{ saveVariantRevision: { revision: { id: number; number: number }; variant: { id: number; status: string } } }>(
      `mutation G2Save($variantId: Int!, $content: String!, $title: String, $mediaIds: [Int!], $note: String, $approve: Boolean) {
        saveVariantRevision(variantId: $variantId, content: $content, title: $title, mediaIds: $mediaIds, note: $note, approve: $approve) {
          revision { id number } ${V}
        }
      }`,
      { ...input, note: input.note ?? null },
    ),
  comment: (variantId: number, comment: string) =>
    graphqlRequest(`mutation G2Comment($variantId: Int!, $comment: String!) { addVariantComment(variantId: $variantId, comment: $comment) { id } }`, {
      variantId,
      comment,
    }),
  cancel: (variantId: number, comment?: string) =>
    graphqlRequest(`mutation G2Cancel($variantId: Int!, $comment: String) { cancelVariant(variantId: $variantId, comment: $comment) { id status } }`, {
      variantId,
      comment: comment ?? null,
    }),
  schedule: (variantId: number, scheduledAt: string | null) =>
    graphqlRequest(
      `mutation G2Schedule($variantId: Int!, $scheduledAt: String) { setVariantSchedule(variantId: $variantId, scheduledAt: $scheduledAt) { id scheduledAt } }`,
      { variantId, scheduledAt },
    ),
  addVariant: (input: {
    publicationId: number;
    accountId: number;
    content: string;
    title: string | null;
    mediaIds: number[];
    submit: boolean;
    format?: VariantFormat | null;
  }) =>
    graphqlRequest<{ addVariant: { id: number } }>(
      `mutation G2AddVariant($publicationId: Int!, $accountId: Int!, $content: String!, $title: String, $mediaIds: [Int!], $submit: Boolean, $format: String) {
        addVariant(publicationId: $publicationId, accountId: $accountId, content: $content, title: $title, mediaIds: $mediaIds, submit: $submit, format: $format) { id }
      }`,
      { ...input, format: input.format ?? null },
    ).then((d) => d.addVariant),
  setFormat: (variantId: number, format: VariantFormat) =>
    graphqlRequest<{ setVariantFormat: { id: number; format: VariantFormat } }>(
      `mutation G2SetFormat($variantId: Int!, $format: String!) { setVariantFormat(variantId: $variantId, format: $format) { id format } }`,
      { variantId, format },
    ).then((d) => d.setVariantFormat),
  createPublication: (input: {
    projectId: number;
    name: string;
    topicId: number | null;
    scheduledAt: string | null;
    submit: boolean;
    variants: Array<{ accountId: number; content: string; title: string | null; mediaIds: number[]; format?: VariantFormat | null }>;
  }) =>
    graphqlRequest<{ createPublication: { id: number; variants: Array<{ id: number }> } }>(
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
  variantId: number;
  format: VariantFormat;
  formatLabel: string;
  publishMode: AccountPublishMode;
  ok: boolean;
  sender: string | null;
  checks: GReadinessCheck[];
}

/** Content vs format + the bot's rights for this format (Telegram API call on the server). */
export async function fetchReadiness(variantId: number): Promise<GReadiness> {
  const d = await graphqlRequest<{ publishReadiness: GReadiness }>(
    `query G2Readiness($variantId: Int!) { publishReadiness(variantId: $variantId) { variantId format formatLabel publishMode ok sender checks { group ok level text } } }`,
    { variantId },
  );
  return d.publishReadiness;
}

/** Raw upload: POST bytes to /api/media/upload?projectId=&name= with the file's Content-Type. */
export async function uploadMedia(projectId: number, file: File): Promise<GMedia> {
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

export function numParam(v: unknown): number | null {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function continuePrototype(publicationId: number, accountIds: number[]) {
  return graphqlRequest<{ continuePrototype: { id: number } }>(
    `mutation G2ContinuePrototype($publicationId: Int!, $accountIds: [Int!]!) {
      continuePrototype(publicationId: $publicationId, accountIds: $accountIds) { id }
    }`,
    { publicationId, accountIds },
  );
}
