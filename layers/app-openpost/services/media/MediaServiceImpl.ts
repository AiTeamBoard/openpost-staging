import { isId } from "../../models/ids.js";
import { randomUUID } from "node:crypto";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";
import type { MediaKind, MediaStatus } from "../../models/enums.js";
import {
  ENV_DEFAULTS,
  WorkflowError,
  notFound,
  type Actor,
  type MediaAvSummary,
  type MediaDTO,
  type MediaService,
  type MediaStorage,
  type ProjectAccess,
  type UploadSlot,
} from "../workflow/contracts.js";
import { TOO_LARGE } from "./LocalDiskStorage.js";
import { avMetaOf, derivedKeyOf } from "../video/processor.js";
import { VideoNoteModel } from "../../models/VideoNote.js";
import { ChunkModel, ChunkVersionModel } from "../../models/Chunk.js";

/** Whitelisted MIME types → file extension and kind. */
export const MEDIA_MIME_TYPES: Record<string, { ext: string; kind: MediaKind }> = {
  "image/jpeg": { ext: "jpg", kind: "image" },
  "image/png": { ext: "png", kind: "image" },
  "image/webp": { ext: "webp", kind: "image" },
  "image/gif": { ext: "gif", kind: "image" },
  // May carry scripts: GET /media/:id serves it sandboxed (routes/media.ts).
  "image/svg+xml": { ext: "svg", kind: "image" },
  "video/mp4": { ext: "mp4", kind: "video" },
  "video/webm": { ext: "webm", kind: "video" },
  "video/quicktime": { ext: "mov", kind: "video" },
  "audio/mpeg": { ext: "mp3", kind: "audio" },
  "audio/mp4": { ext: "m4a", kind: "audio" },
  "audio/x-m4a": { ext: "m4a", kind: "audio" },
  "audio/aac": { ext: "aac", kind: "audio" },
  "audio/wav": { ext: "wav", kind: "audio" },
  "audio/x-wav": { ext: "wav", kind: "audio" },
  "audio/ogg": { ext: "ogg", kind: "audio" },
  "audio/webm": { ext: "weba", kind: "audio" },
  "application/pdf": { ext: "pdf", kind: "other" },
  // Project templates for chunks (services/chunks.ts): big, so they get the video limit.
  "application/zip": { ext: "zip", kind: "other" },
  "application/x-zip-compressed": { ext: "zip", kind: "other" },
};

const ARCHIVE_MIMES = new Set(["application/zip", "application/x-zip-compressed"]);

export const UPLOAD_SLOT_TTL_MS = 60 * 60 * 1000;
/**
 * Transient status while a PUT streams the bytes (status is a plain STRING column).
 * TODO(enums): add "uploading" to MEDIA_STATUSES.
 */
export const UPLOADING: MediaStatus = "uploading";
const MB = 1024 * 1024;

/** `image/PNG; charset=x` → `image/png`. */
export function normalizeMime(mime: string | null | undefined): string {
  return (mime ?? "").split(";")[0].trim().toLowerCase();
}

function envNumber(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Max bytes for a kind; read at call time so env changes apply. Audio and zip archives share the video limit, other `other` (pdf) the image one. */
export function maxBytesFor(kind: MediaKind, mime?: string | null): number {
  return kind === "video" || kind === "audio" || ARCHIVE_MIMES.has(normalizeMime(mime))
    ? envNumber("MEDIA_MAX_VIDEO_MB", ENV_DEFAULTS.MEDIA_MAX_VIDEO_MB) * MB
    : envNumber("MEDIA_MAX_IMAGE_MB", ENV_DEFAULTS.MEDIA_MAX_IMAGE_MB) * MB;
}

function resolveMime(mimeType: string): { mime: string; ext: string; kind: MediaKind } {
  const mime = normalizeMime(mimeType);
  const info = MEDIA_MIME_TYPES[mime];
  if (!info) {
    throw new WorkflowError("VALIDATION", `MIME type not allowed: ${mimeType || "(none)"}`, {
      allowed: Object.keys(MEDIA_MIME_TYPES),
    });
  }
  return { mime, ...info };
}

function cleanName(name: string): string {
  const n = (name ?? "").trim();
  if (!n) throw new WorkflowError("VALIDATION", "name is required");
  return n.slice(0, 255);
}

export function mediaUrl(id: string): string {
  return `/media/${id}`;
}

export function toMediaDTO(row: MediaFileModel): MediaDTO {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    variantId: row.variantId == null ? null : String(row.variantId),
    name: row.name,
    kind: row.kind,
    source: row.source,
    mimeType: row.mimeType,
    size: Number(row.size),
    status: row.status,
    url: mediaUrl(String(row.id)),
    previewUrl: row.previewUrl ?? null,
    generationPrompt: row.generationPrompt ?? null,
    av: avSummaryOf(row.metadata, String(row.id)),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** metadata.av without the bulky waveform: what lists and the agent need about a video/audio file. */
export function avSummaryOf(metadata: unknown, mediaId?: string): MediaAvSummary | null {
  const av = avMetaOf(metadata);
  if (!av) return null;
  const p = av.proxy;
  return {
    proxy: p && p.status === "ready" && mediaId != null ? { url: `${mediaUrl(mediaId)}/preview`, width: p.width, height: p.height, size: p.size } : null,
    proxyBuilding: p?.status === "building",
    status: av.status,
    error: av.error ?? null,
    durationSec: av.durationSec ?? null,
    width: av.width ?? null,
    height: av.height ?? null,
    fps: av.fps ?? null,
    hasVideo: av.hasVideo ?? null,
    hasAudio: av.hasAudio ?? null,
    videoCodec: av.videoCodec ?? null,
    audioCodec: av.audioCodec ?? null,
    storyboard: av.storyboard ?? null,
  };
}

export interface MediaServiceDeps {
  storage: MediaStorage;
  access: ProjectAccess;
  now?: () => Date;
  /** A file became ready (video/audio → ffmpeg processing, services/video). */
  onReady?: (media: MediaDTO) => void;
  /** A media row was deleted (drop its derived files, kept under `derivedKey`). */
  onRemoved?: (mediaId: string, derivedKey: string) => void;
}

export function createMediaService(deps: MediaServiceDeps): MediaService {
  const { storage, access } = deps;
  const now = deps.now ?? (() => new Date());
  const ready = (dto: MediaDTO) => {
    try {
      deps.onReady?.(dto);
    } catch (e) {
      console.warn("[openpost/media] onReady failed", e);
    }
    return dto;
  };

  const sourceOf = (actor: Actor) => (actor.type === "agent" ? "agent" : "user");

  function newStoragePath(projectId: string, ext: string): string {
    const d = now();
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    return `${projectId}/${ym}/${randomUUID()}.${ext}`;
  }

  async function load(actor: Actor, mediaId: string): Promise<MediaFileModel> {
    const row = isId(mediaId) ? await MediaFileModel.findByPk(mediaId) : null;
    if (!row) throw notFound("Media");
    await access.assertProject(actor, String(row.projectId));
    return row;
  }

  return {
    async createUploadSlot(actor, input): Promise<UploadSlot> {
      await access.assertProject(actor, input.projectId);
      const { mime, ext, kind } = resolveMime(input.mimeType);
      const name = cleanName(input.name);
      const maxBytes = maxBytesFor(kind, mime);
      if (input.size != null && (!Number.isFinite(input.size) || input.size < 0)) {
        throw new WorkflowError("VALIDATION", "size must be a non-negative number");
      }
      if (input.size != null && input.size > maxBytes) {
        throw new WorkflowError("VALIDATION", `File exceeds the limit of ${maxBytes} bytes`, { reason: TOO_LARGE, maxBytes });
      }
      const expiresAt = new Date(now().getTime() + UPLOAD_SLOT_TTL_MS).toISOString();
      const row = await MediaFileModel.create({
        projectId: input.projectId,
        name,
        fileUrl: "",
        mimeType: mime,
        size: 0,
        kind,
        source: sourceOf(actor),
        generationPrompt: input.generationPrompt ?? null,
        status: "pending",
        storagePath: null,
        metadata: {
          upload: { expiresAt, maxBytes, plannedPath: newStoragePath(input.projectId, ext), declaredSize: input.size ?? null },
        },
      } as never);
      await row.update({ fileUrl: mediaUrl(String(row.id)) });
      return { mediaId: String(row.id), uploadUrl: `/api/agent/v1/uploads/${row.id}`, method: "PUT", maxBytes, expiresAt };
    },

    async receiveUpload(actor, mediaId, body, contentType): Promise<MediaDTO> {
      const row = await load(actor, mediaId);
      if (row.status !== "pending") throw new WorkflowError("CONFLICT", "Upload slot already used");
      const upload = (row.metadata?.upload ?? {}) as { expiresAt?: string; maxBytes?: number; plannedPath?: string };
      if (!upload.expiresAt || new Date(upload.expiresAt).getTime() <= now().getTime()) {
        throw new WorkflowError("VALIDATION", "Upload slot expired", { reason: "expired" });
      }
      if (contentType && normalizeMime(contentType) !== row.mimeType) {
        throw new WorkflowError("VALIDATION", `Content-Type ${normalizeMime(contentType)} does not match the slot (${row.mimeType})`);
      }
      const id = String(row.id);
      // Claim the slot in the DB (works across processes): only one PUT may write to it.
      const [claimed] = await MediaFileModel.update({ status: UPLOADING }, { where: { id, status: "pending" } });
      if (claimed !== 1) throw new WorkflowError("CONFLICT", "Upload already in progress or slot already used");
      let stored: { storagePath: string; size: number } | null = null;
      try {
        const ext = MEDIA_MIME_TYPES[row.mimeType]?.ext ?? "bin";
        // A fresh path per attempt: a failed attempt's leftovers never collide with the next one.
        const maxBytes = Math.min(upload.maxBytes ?? Infinity, maxBytesFor(row.kind, row.mimeType));
        stored = await storage.put(newStoragePath(String(row.projectId), ext), body, { maxBytes });
        const { upload: _drop, ...restMeta } = (row.metadata ?? {}) as Record<string, unknown>;
        const [count] = await MediaFileModel.update(
          { status: "ready", size: stored.size, storagePath: stored.storagePath, metadata: { ...restMeta, uploadedAt: now().toISOString() } },
          { where: { id, status: UPLOADING } },
        );
        if (count !== 1) throw new WorkflowError("CONFLICT", "Upload slot is no longer pending");
        return ready(toMediaDTO((await MediaFileModel.findByPk(id))!));
      } catch (err) {
        if (stored) await storage.remove(stored.storagePath).catch(() => undefined);
        // Give the slot back so the agent can PUT again (no-op if the row is gone or moved on).
        await MediaFileModel.update({ status: "pending" }, { where: { id, status: UPLOADING } }).catch(() => undefined);
        throw err;
      }
    },

    async upload(actor, input): Promise<MediaDTO> {
      await access.assertProject(actor, input.projectId);
      const { mime, ext, kind } = resolveMime(input.mimeType);
      const name = cleanName(input.name);
      const stored = await storage.put(newStoragePath(input.projectId, ext), input.body, { maxBytes: maxBytesFor(kind, mime) });
      try {
        const row = await MediaFileModel.create({
          projectId: input.projectId,
          name,
          fileUrl: "",
          mimeType: mime,
          size: stored.size,
          kind,
          source: sourceOf(actor),
          generationPrompt: input.generationPrompt ?? null,
          status: "ready",
          storagePath: stored.storagePath,
          metadata: {},
        } as never);
        await row.update({ fileUrl: mediaUrl(String(row.id)) });
        return ready(toMediaDTO(row));
      } catch (err) {
        await storage.remove(stored.storagePath).catch(() => undefined);
        throw err;
      }
    },

    async get(actor, mediaId) {
      return toMediaDTO(await load(actor, mediaId));
    },

    async list(actor, filter) {
      await access.assertProject(actor, filter.projectId);
      const where: Record<string, unknown> = { projectId: filter.projectId, status: "ready" };
      if (filter.kind) where.kind = filter.kind;
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
      const offset = Math.max(filter.offset ?? 0, 0);
      const { rows, count } = await MediaFileModel.findAndCountAll({
        where,
        order: [["createdAt", "DESC"], ["id", "DESC"]],
        limit,
        offset,
      });
      return { items: rows.map(toMediaDTO), total: count };
    },

    async remove(actor, mediaId) {
      const row = await load(actor, mediaId);
      // Revisions are immutable: a file any revision (or a publish screenshot) points to must stay,
      // otherwise an approved post would silently lose media.
      if (await isMediaInUse(String(row.id), String(row.projectId))) {
        throw new WorkflowError("CONFLICT", "Media is used in a post revision or as a publish screenshot", { reason: "in_use" });
      }
      const storagePath = row.storagePath;
      await row.destroy();
      if (storagePath) await storage.remove(storagePath);
      deps.onRemoved?.(String(row.id), derivedKeyOf(String(row.id), row.metadata));
    },
  };
}

async function isMediaInUse(mediaId: string, projectId: string): Promise<boolean> {
  // A file of any chunk version: tasks pinned to that version still need it.
  const chunkVersions = await ChunkVersionModel.findAll({
    attributes: ["mediaIds"],
    include: [{ model: ChunkModel, as: "chunk", attributes: [], where: { projectId }, required: true }],
  });
  if (chunkVersions.some((v) => Array.isArray(v.mediaIds) && v.mediaIds.some((x) => x === mediaId))) return true;
  const inProject = {
    model: PublicationModel,
    as: "publication",
    attributes: [],
    where: { projectId },
    required: true,
  };
  const variants = await PostVariantModel.findAll({
    attributes: ["id", "mediaIds", "screenshotMediaId"],
    include: [inProject],
  });
  const has = (ids: unknown) => Array.isArray(ids) && ids.some((x) => x === mediaId);
  if (variants.some((v) => String(v.screenshotMediaId) === mediaId || has(v.mediaIds))) return true;
  if (variants.length === 0) return false;
  // An insert of a video review note (the agent still needs the file).
  if (await VideoNoteModel.count({ where: { assetMediaId: mediaId, variantId: variants.map((v) => v.id) } })) return true;
  const revisions = await VariantRevisionModel.findAll({
    attributes: ["mediaIds"],
    where: { variantId: variants.map((v) => v.id) },
  });
  return revisions.some((r) => has(r.mediaIds));
}

/** For the GET route: the storage path of a media row (access must be checked by the caller). */
export async function storagePathOf(mediaId: string): Promise<string | null> {
  const row = await MediaFileModel.findByPk(mediaId, { attributes: ["id", "storagePath", "status"] });
  return row && row.status === "ready" ? row.storagePath : null;
}
