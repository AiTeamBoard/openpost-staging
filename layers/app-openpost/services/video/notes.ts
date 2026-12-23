import { parseId } from "../../models/ids.js";
import { Op, type Transaction, type WhereOptions } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { ChunkModel } from "../../models/Chunk.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";
import { VideoNoteModel, type VideoNoteMessage } from "../../models/VideoNote.js";
import {
  AUDIO_MODES,
  VIDEO_NOTE_KINDS,
  VIDEO_NOTE_STATUSES,
  type ActorType,
  type AudioMode,
  type VideoNoteKind,
  type VideoNoteStatus,
} from "../../models/enums.js";
import { WorkflowError, notFound, type Actor, type MediaDTO, type ProjectAccess, type UserActor } from "../workflow/contracts.js";
import { iso, jsonArray, num, idOf, idOrNull, numOrNull } from "../workflow/dto.js";
import { actorFields, journal, runTx } from "../workflow/WorkflowServiceImpl.js";
import { mediaUrl, toMediaDTO } from "../media/MediaServiceImpl.js";

/**
 * Review notes on a variant's media (UI «Проверка видео» / «Правки картинки», MCP `openpost.video.*`):
 * a human places timecoded notes and inserts on a video, or marks spots / areas on an image (a cover):
 * «нарисуй тут…», «напиши тут…», «фон — …», «вставь эту картинку сюда». Image notes have no time
 * (startSec 0, endSec null). The rest is the same: notes on a variant; «На доработку» hands the open ones to the agent with the revise
 * task; the agent answers each (done / declined + reply) and submits a new revision; the human may
 * reopen a note. Status changes are journalled (note_resolved / note_reopened).
 */

// ---- DTO -----------------------------------------------------------------------------------

export interface VideoNoteProps {
  /** Insert position: centre of the box, % of the frame (0..100). */
  x?: number;
  y?: number;
  /** Insert width, % of the frame width. */
  w?: number;
  /** Area height, % of the frame height (a marked area on an image: x/y = centre, w × h). */
  h?: number;
  /** Image covers the whole frame. */
  fullFrame?: boolean;
  /** Text: font size in % of the frame height. */
  fontSize?: number;
  color?: string;
  /** Text background (#rrggbb / #rrggbbaa) or null = none. */
  background?: string | null;
  bold?: boolean;
  /** Audio: 0..2 (1 = as is). */
  volume?: number;
  audioMode?: AudioMode;
  /** audioMode duck: lower the video's own sound by N dB. */
  duckDb?: number;
  /** chunk: the chunk of the project to use here. */
  chunkId?: string;
}

/** The chunk a «chunk» edit points at (null: deleted since). */
export interface NoteChunkRef {
  id: string;
  name: string;
  kind: string;
}

/** A platform an edit applies to. */
export interface NoteAudienceItem {
  variantId: string;
  accountId: string | null;
  accountName: string;
  socialNetwork: string | null;
}

/** What the note is placed on. */
export type NoteMediaKind = "video" | "image";

export interface VideoNoteDTO {
  id: string;
  /** video: timecoded; image: a spot / area on a picture, no time. */
  mediaKind: NoteMediaKind | null;
  /** The variant the edit was placed on. */
  variantId: string;
  publicationId: string | null;
  /** For every variant of the publication with this video (true) or only for `variantId`. */
  shared: boolean;
  /** Variants the edit applies to (shared: all that use / used the video). */
  audience: NoteAudienceItem[];
  revisionId: string | null;
  /** Number of that revision (1, 2…). */
  revisionNumber: number | null;
  mediaId: string | null;
  kind: VideoNoteKind;
  startSec: number;
  endSec: number | null;
  text: string | null;
  assetMediaId: string | null;
  asset: MediaDTO | null;
  /** kind chunk: the chunk to use (props.chunkId). */
  chunk: NoteChunkRef | null;
  props: VideoNoteProps;
  status: VideoNoteStatus;
  /** When the human sent it to the agent; null = a draft (open and not yet sent). */
  sentAt: string | null;
  /** Latest agent message (its answer). */
  reply: string | null;
  resolvedRevisionId: string | null;
  newStartSec: number | null;
  newEndSec: number | null;
  thread: VideoNoteMessage[];
  authorType: ActorType;
  authorUserId: number | null;
  authorWorkerId: string | null;
  /** Frame at the note's start (GET, same auth as /media). */
  frameUrl: string | null;
  /** Frame at the note's end (ranges only). */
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
  props?: Record<string, unknown> | null;
  /** All platforms with this video (default for new edits) or only this one. */
  shared?: boolean;
}

export interface ResolveInput {
  status: Exclude<VideoNoteStatus, "open">;
  reply?: string | null;
  /** The new revision that addresses the note (default: the variant's current one). */
  revisionId?: string | null;
  newStartSec?: number | null;
  newEndSec?: number | null;
}

/** A variant with edits placed but not yet sent to the agent. */
export interface UnsentEditsItem {
  variantId: string;
  publicationId: string;
  publicationName: string;
  accountName: string;
  socialNetwork: string | null;
  /** Open edits not sent yet, placed on this variant. */
  count: number;
  noteIds: string[];
}

export interface VideoNotesService {
  /** Variants of the project waiting for review with edits not sent yet (the «Правки к отправке» list). */
  unsent(actor: Actor, projectId: string): Promise<UnsentEditsItem[]>;
  list(actor: Actor, variantId: string, opts?: { status?: VideoNoteStatus[] }): Promise<VideoNoteDTO[]>;
  get(actor: Actor, noteId: string): Promise<VideoNoteDTO>;
  /** Human only. */
  add(actor: UserActor, variantId: string, input: VideoNoteInput): Promise<VideoNoteDTO>;
  /** Human only, open notes only. */
  update(actor: UserActor, noteId: string, input: VideoNoteInput): Promise<VideoNoteDTO>;
  /** Human only, open notes only. */
  remove(actor: UserActor, noteId: string): Promise<void>;
  /**
   * Human only: cancel the unsent edits of variants waiting for review (the «Правки к отправке» list).
   * A new edit is deleted; a reopened one goes back to the agent's answer. → how many edits.
   */
  discardUnsent(actor: UserActor, variantIds: string[]): Promise<number>;
  /** Agent (holding a task on the variant) or human: open → done / declined. */
  resolve(actor: Actor, noteId: string, input: ResolveInput): Promise<VideoNoteDTO>;
  /** Human: done / declined → open, with an optional comment. */
  reopen(actor: UserActor, noteId: string, comment?: string | null): Promise<VideoNoteDTO>;
  /** Anyone with access: a message in the note's thread, no status change. */
  reply(actor: Actor, noteId: string, text: string): Promise<VideoNoteDTO>;
}

// ---- helpers ---------------------------------------------------------------------------------

const invalid = (message: string, details?: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);
const MAX_TEXT = 4000;
const MAX_SEC = 24 * 3600;

function secondsOf(value: unknown, field: string): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_SEC) throw invalid(`${field} must be seconds (≥ 0)`, { field });
  return Math.round(n * 1000) / 1000;
}

function clamp(value: unknown, min: number, max: number, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw invalid(`props.${field} must be a number`, { field: `props.${field}` });
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}

const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function color(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !COLOR.test(value)) throw invalid(`props.${field} must be a #rrggbb color`, { field: `props.${field}` });
  return value.toLowerCase();
}

/** Only known keys, clamped; defaults per kind so the UI and the agent see the same thing. */
export function normalizeProps(kind: VideoNoteKind, raw: unknown): VideoNoteProps {
  const p = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (kind === "comment") {
    const out: VideoNoteProps = {};
    // The whole frame / picture («фон — тёплый закат»).
    if (p.fullFrame === true) return { fullFrame: true };
    // A comment may point at a spot in the frame («this logo») or mark an area (w × h around x/y).
    const x = clamp(p.x, 0, 100, "x");
    const y = clamp(p.y, 0, 100, "y");
    if (x !== undefined && y !== undefined) {
      Object.assign(out, { x, y });
      const w = clamp(p.w, 1, 100, "w");
      const h = clamp(p.h, 1, 100, "h");
      if (w !== undefined && h !== undefined) Object.assign(out, { w, h });
    }
    return out;
  }
  if (kind === "chunk") {
    const chunkId = parseId(p.chunkId);
    if (!chunkId) throw invalid("props.chunkId is required for a chunk edit", { field: "props.chunkId" });
    const out: VideoNoteProps = { chunkId };
    // Optionally where in the frame / on the picture («логотип сюда»).
    const x = clamp(p.x, 0, 100, "x");
    const y = clamp(p.y, 0, 100, "y");
    if (x !== undefined && y !== undefined) Object.assign(out, { x, y });
    return out;
  }
  if (kind === "text") {
    return {
      x: clamp(p.x, 0, 100, "x") ?? 50,
      y: clamp(p.y, 0, 100, "y") ?? 20,
      w: clamp(p.w, 5, 100, "w") ?? 80,
      fontSize: clamp(p.fontSize, 1, 30, "fontSize") ?? 5,
      color: color(p.color, "color") ?? "#ffffff",
      background: p.background === null ? null : (color(p.background, "background") ?? null),
      bold: p.bold === undefined ? true : p.bold === true,
    };
  }
  if (kind === "image") {
    const fullFrame = p.fullFrame === true;
    return {
      x: clamp(p.x, 0, 100, "x") ?? 50,
      y: clamp(p.y, 0, 100, "y") ?? 50,
      w: clamp(p.w, 1, 100, "w") ?? (fullFrame ? 100 : 30),
      fullFrame,
    };
  }
  const mode = p.audioMode === undefined ? "overlay" : p.audioMode;
  if (!AUDIO_MODES.includes(mode as AudioMode)) throw invalid(`props.audioMode must be one of: ${AUDIO_MODES.join(", ")}`, { field: "props.audioMode" });
  return {
    volume: clamp(p.volume, 0, 2, "volume") ?? 1,
    audioMode: mode as AudioMode,
    duckDb: mode === "duck" ? (clamp(p.duckDb, 0, 60, "duckDb") ?? 12) : undefined,
  };
}

function propsOf(value: unknown): VideoNoteProps {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" ? (v as VideoNoteProps) : {};
}

function threadOf(value: unknown): VideoNoteMessage[] {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? (v as VideoNoteMessage[]) : [];
}

function cleanText(value: unknown, field = "text"): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(`${field} must be a string`, { field });
  const t = value.trim();
  if (t.length > MAX_TEXT) throw invalid(`${field} is longer than ${MAX_TEXT} characters`, { field });
  return t || null;
}

const frameUrlOf = (mediaId: string | null, sec: number | null) =>
  mediaId == null || sec == null ? null : `${mediaUrl(mediaId)}/frame?t=${sec.toFixed(2)}&w=640`;

/** «0:07», «1:02.5» */
export function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  const whole = Math.floor(s);
  const frac = Math.round((s - whole) * 10);
  return `${m}:${String(whole).padStart(2, "0")}${frac ? `.${frac}` : ""}`;
}

const KIND_LABEL: Record<VideoNoteKind, string> = { comment: "замечание", text: "текст", image: "фото", audio: "аудио", chunk: "чанк" };

function placeOf(p: VideoNoteProps): string {
  if (p.fullFrame) return " (весь кадр / фон)";
  if (p.x == null || p.y == null) return "";
  if (p.w != null && p.h != null) return ` (область: центр ${p.x}%/${p.y}%, ${p.w}% × ${p.h}%)`;
  return ` (место: ${p.x}%/${p.y}%)`;
}

/**
 * One line of the revise task's instructions: «0:03–0:05 · текст «−20%» (позиция 50%/20%)», or for a
 * picture «картинка #12 · замечание: нарисовать кота (область …)».
 */
export function noteLine(n: Pick<VideoNoteDTO, "kind" | "startSec" | "endSec" | "text" | "props" | "asset" | "id" | "mediaKind" | "mediaId" | "chunk">): string {
  const image = n.mediaKind === "image";
  const time = image ? `картинка #${n.mediaId ?? "?"}` : n.endSec != null ? `${formatTime(n.startSec)}–${formatTime(n.endSec)}` : formatTime(n.startSec);
  const p = n.props;
  let what = "";
  if (n.kind === "comment") what = `${n.text ?? ""}${placeOf(p)}`;
  else if (n.kind === "text") what = `вставить текст «${n.text ?? ""}» (центр ${p.x}%/${p.y}%, ширина ${p.w}%, кегль ${p.fontSize}% высоты, ${p.color}${p.background ? ` на ${p.background}` : ""}${p.bold ? ", жирный" : ""})`;
  else if (n.kind === "image") what = `вставить фото «${n.asset?.name ?? "файл"}» (${p.fullFrame ? "на весь кадр" : `центр ${p.x}%/${p.y}%, ширина ${p.w}%`})${n.text ? `: ${n.text}` : ""}`;
  else if (n.kind === "chunk")
    what = `используй чанк «${n.chunk?.name ?? "удалён"}» (#${p.chunkId ?? "?"}, он в \`chunks\` задания)${placeOf(p)}${n.text ? `: ${n.text}` : ""}`;
  else what = `аудио «${n.asset?.name ?? "файл"}» (${p.audioMode === "replace" ? "вместо звука" : p.audioMode === "duck" ? `поверх, исходный звук −${p.duckDb} дБ` : "поверх"}, громкость ${Math.round((p.volume ?? 1) * 100)}%)${n.text ? `: ${n.text}` : ""}`;
  return `#${n.id} ${time} · ${KIND_LABEL[n.kind]}: ${what}`;
}

function heading(dtos: VideoNoteDTO[]): string {
  const video = dtos.some((n) => n.mediaKind !== "image");
  const image = dtos.some((n) => n.mediaKind === "image");
  return video && image ? "Правки на видео и картинках" : image ? "Правки на картинках (обложках)" : "Правки на видео";
}

/**
 * Open edits a variant sees → {ids, text} for its revise task, and `peerVariantIds`: other variants
 * the shared ones apply to (they get the same edits; WorkflowService.requestChanges).
 */
export async function openNotesBrief(
  variantId: string,
  t?: Transaction,
): Promise<{ ids: string[]; text: string; peerVariantIds: string[]; chunks: Array<{ chunkId: string; name: string; note: string }> }> {
  const rows = await VideoNoteModel.findAll({
    where: { [Op.and]: [await visibleWhere(variantId, t), { status: "open" }] },
    order: [["startSec", "ASC"], ["id", "ASC"]],
    transaction: t,
  });
  if (!rows.length) return { ids: [], text: "", peerVariantIds: [], chunks: [] };
  const dtos = await toDTOs(rows, t);
  const peers = new Map<string, string>();
  for (const n of dtos) if (n.shared) for (const a of n.audience) if (a.variantId !== variantId) peers.set(a.variantId, a.accountName);
  const lines = dtos.map((n) => `${noteLine(n)}${n.shared ? "" : " [только для этой площадки]"}`);
  const shared =
    peers.size > 0
      ? `\nОбщие правки (без пометки «только для этой площадки») относятся и к вариантам: ${[...peers].map(([id, name]) => `${name} (#${id})`).join(", ")}. ` +
        "Сделайте исправленный файл (видео / картинку) один раз и поставьте его во все эти варианты; ответьте по каждой правке один раз."
      : "";
  return {
    ids: dtos.map((n) => n.id),
    text: `${heading(dtos)} (${dtos.length}), ответьте по каждой через openpost.video.notes.resolve:\n${lines.join("\n")}${shared}`,
    peerVariantIds: [...peers.keys()],
    // «chunk» edits: the task gets these chunks, each with where and what to do (from the edit).
    chunks: dtos
      .filter((n) => n.kind === "chunk" && n.chunk)
      .map((n) => ({
        chunkId: n.chunk!.id,
        name: n.chunk!.name,
        note: `${n.mediaKind === "image" ? "" : `${n.endSec != null ? `${formatTime(n.startSec)}–${formatTime(n.endSec)}` : formatTime(n.startSec)}: `}${n.text ?? "используй здесь"} (правка #${n.id})`,
      })),
  };
}

// ---- who sees an edit -------------------------------------------------------------------------

/** Variant id → every media id its revisions (and the variant itself) ever used. */
async function mediaHistory(variantIds: string[], t?: Transaction): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>(variantIds.map((id) => [id, new Set<string>()]));
  if (!variantIds.length) return out;
  const [variants, revisions] = await Promise.all([
    PostVariantModel.findAll({ attributes: ["id", "mediaIds"], where: { id: { [Op.in]: variantIds } }, transaction: t }),
    VariantRevisionModel.findAll({ attributes: ["variantId", "mediaIds"], where: { variantId: { [Op.in]: variantIds } }, transaction: t }),
  ]);
  for (const v of variants) for (const m of jsonArray(v.mediaIds)) out.get(idOf(v.id))?.add(m);
  for (const r of revisions) for (const m of jsonArray(r.mediaIds)) out.get(idOf(r.variantId))?.add(m);
  return out;
}

/** Edits a variant sees: its own, plus shared edits of its publication on a video it uses or used. */
export async function visibleWhere(variantId: string, t?: Transaction): Promise<WhereOptions> {
  const variant = await PostVariantModel.findByPk(variantId, { attributes: ["id", "publicationId"], transaction: t });
  if (!variant) return { variantId };
  const media = [...((await mediaHistory([variantId], t)).get(variantId) ?? [])];
  if (!media.length) return { variantId };
  return {
    [Op.or]: [{ variantId }, { shared: true, publicationId: variant.publicationId, mediaId: { [Op.in]: media } }],
  };
}

/** Audience of each edit: shared → variants of the publication with its video; else its own variant. */
async function audiencesOf(rows: VideoNoteModel[], t?: Transaction): Promise<Map<string, NoteAudienceItem[]>> {
  const pubIds = [...new Set(rows.filter((r) => r.shared && r.publicationId != null).map((r) => idOf(r.publicationId)))];
  const own = rows.map((r) => idOf(r.variantId));
  const variants = await PostVariantModel.findAll({
    attributes: ["id", "accountId", "publicationId", "status"],
    where: pubIds.length ? { [Op.or]: [{ id: { [Op.in]: own } }, { publicationId: { [Op.in]: pubIds } }] } : { id: { [Op.in]: own } },
    order: [["id", "ASC"]],
    transaction: t,
  });
  const live = variants.filter((v) => !["cancelled", "rejected"].includes(v.status) || own.includes(idOf(v.id)));
  const history = await mediaHistory(live.map((v) => idOf(v.id)), t);
  const accountIds = [...new Set(live.map((v) => idOrNull(v.accountId)).filter((x): x is string => x != null))];
  const accounts = accountIds.length
    ? await AccountModel.findAll({ attributes: ["id", "name", "socialNetwork"], where: { id: { [Op.in]: accountIds } }, transaction: t })
    : [];
  const accountOf = new Map(accounts.map((a) => [idOf(a.id), a]));
  const item = (v: PostVariantModel): NoteAudienceItem => {
    const a = v.accountId != null ? accountOf.get(idOf(v.accountId)) : undefined;
    return { variantId: idOf(v.id), accountId: idOrNull(v.accountId), accountName: a?.name ?? `Вариант #${v.id}`, socialNetwork: a?.socialNetwork ?? null };
  };
  const out = new Map<string, NoteAudienceItem[]>();
  for (const r of rows) {
    const origin = live.find((v) => idOf(v.id) === idOf(r.variantId));
    if (!r.shared || r.mediaId == null) {
      out.set(idOf(r.id), origin ? [item(origin)] : []);
      continue;
    }
    const mediaId = idOf(r.mediaId);
    const list = live.filter(
      (v) => idOf(v.id) === idOf(r.variantId) || (idOrNull(v.publicationId) === idOrNull(r.publicationId) && history.get(idOf(v.id))?.has(mediaId)),
    );
    out.set(idOf(r.id), list.map(item));
  }
  return out;
}

async function assetsOf(rows: VideoNoteModel[], t?: Transaction): Promise<Map<string, MediaDTO>> {
  const ids = [...new Set(rows.map((r) => idOrNull(r.assetMediaId)).filter((x): x is string => x != null))];
  if (!ids.length) return new Map();
  const media = await MediaFileModel.findAll({ where: { id: { [Op.in]: ids } }, transaction: t });
  return new Map(media.map((m) => [idOf(m.id), toMediaDTO(m)]));
}

function baseDTO(r: VideoNoteModel) {
  const thread = threadOf(r.thread);
  const lastAgent = [...thread].reverse().find((m) => m.actorType === "agent");
  const mediaId = idOrNull(r.mediaId);
  const startSec = Number(r.startSec);
  const endSec = r.endSec == null ? null : Number(r.endSec);
  return {
    id: idOf(r.id),
    variantId: idOf(r.variantId),
    publicationId: idOrNull(r.publicationId),
    shared: !!r.shared,
    revisionId: idOrNull(r.revisionId),
    mediaId,
    kind: r.kind,
    startSec,
    endSec,
    text: r.text ?? null,
    assetMediaId: idOrNull(r.assetMediaId),
    props: propsOf(r.props),
    status: r.status,
    sentAt: iso(r.sentAt),
    reply: lastAgent?.text ?? null,
    resolvedRevisionId: idOrNull(r.resolvedRevisionId),
    newStartSec: r.newStartSec == null ? null : Number(r.newStartSec),
    newEndSec: r.newEndSec == null ? null : Number(r.newEndSec),
    thread,
    authorType: r.authorType,
    authorUserId: numOrNull(r.authorUserId),
    authorWorkerId: idOrNull(r.authorWorkerId),
    frameUrl: frameUrlOf(mediaId, startSec),
    endFrameUrl: frameUrlOf(mediaId, endSec),
    mediaKind: null as NoteMediaKind | null,
    createdAt: iso(r.createdAt)!,
    updatedAt: iso(r.updatedAt)!,
  };
}

async function chunksOf(rows: VideoNoteModel[], t?: Transaction): Promise<Map<string, NoteChunkRef>> {
  const ids = [...new Set(rows.filter((r) => r.kind === "chunk").map((r) => parseId(propsOf(r.props).chunkId)).filter((x) => x !== null))];
  if (!ids.length) return new Map();
  const chunks = await ChunkModel.findAll({ attributes: ["id", "name", "kind"], where: { id: { [Op.in]: ids } }, transaction: t });
  return new Map(chunks.map((c) => [idOf(c.id), { id: idOf(c.id), name: c.name, kind: c.kind }]));
}

async function mediaKindsOf(rows: VideoNoteModel[], t?: Transaction): Promise<Map<string, NoteMediaKind>> {
  const ids = [...new Set(rows.map((r) => idOrNull(r.mediaId)).filter((x): x is string => x != null))];
  if (!ids.length) return new Map();
  const media = await MediaFileModel.findAll({ attributes: ["id", "kind"], where: { id: { [Op.in]: ids } }, transaction: t });
  return new Map(media.map((m) => [idOf(m.id), m.kind === "image" ? "image" : "video"]));
}

export async function toDTOs(rows: VideoNoteModel[], t?: Transaction): Promise<VideoNoteDTO[]> {
  const [assets, audiences, kinds, chunks] = await Promise.all([assetsOf(rows, t), audiencesOf(rows, t), mediaKindsOf(rows, t), chunksOf(rows, t)]);
  const revIds = [...new Set(rows.map((r) => idOrNull(r.revisionId)).filter((x): x is string => x != null))];
  const revs = revIds.length ? await VariantRevisionModel.findAll({ attributes: ["id", "number"], where: { id: { [Op.in]: revIds } }, transaction: t }) : [];
  const numbers = new Map(revs.map((r) => [idOf(r.id), num(r.number)]));
  return rows.map((r) => {
    const base = baseDTO(r);
    const mediaKind = base.mediaId != null ? (kinds.get(base.mediaId) ?? null) : null;
    const image = mediaKind === "image";
    return {
      ...base,
      mediaKind,
      // A picture is its own «frame».
      frameUrl: image ? mediaUrl(base.mediaId!) : base.frameUrl,
      endFrameUrl: image ? null : base.endFrameUrl,
      audience: audiences.get(base.id) ?? [],
      revisionNumber: base.revisionId != null ? (numbers.get(base.revisionId) ?? null) : null,
      asset: base.assetMediaId != null ? (assets.get(base.assetMediaId) ?? null) : null,
      chunk: base.kind === "chunk" && base.props.chunkId != null ? (chunks.get(base.props.chunkId) ?? null) : null,
    };
  });
}

/**
 * Edits a variant sees, whose access the caller has already checked (the agent's task context):
 * with `statuses`, plus `alsoIds` whatever their status (the task's edits another variant's task
 * may have answered already).
 */
export async function notesOfVariant(variantId: string, statuses?: VideoNoteStatus[], alsoIds: string[] = []): Promise<VideoNoteDTO[]> {
  const filters: WhereOptions[] = [];
  if (statuses?.length) filters.push({ status: { [Op.in]: statuses } });
  if (alsoIds.length) filters.push({ id: { [Op.in]: alsoIds } });
  const where = { [Op.and]: [await visibleWhere(variantId), ...(filters.length ? [{ [Op.or]: filters }] : [])] };
  return toDTOs(await VideoNoteModel.findAll({ where, order: [["startSec", "ASC"], ["id", "ASC"]] }));
}

// ---- service ---------------------------------------------------------------------------------

export function createVideoNotesService(deps: { access: ProjectAccess; now?: () => Date }): VideoNotesService {
  const now = deps.now ?? (() => new Date());

  async function loadVariant(actor: Actor, variantId: string, t?: Transaction) {
    const variant = await PostVariantModel.findByPk(variantId, { transaction: t });
    if (!variant) throw notFound("Variant");
    const publication = await PublicationModel.findByPk(variant.publicationId, { transaction: t });
    if (!publication) throw notFound("Variant");
    try {
      await deps.access.assertProject(actor, idOf(publication.projectId));
    } catch (e) {
      if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Variant");
      throw e;
    }
    return { variant, publication };
  }

  async function loadNote(actor: Actor, noteId: string, t?: Transaction) {
    const note = await VideoNoteModel.findByPk(noteId, { transaction: t, lock: t ? t.LOCK.UPDATE : undefined });
    if (!note) throw notFound("Note");
    try {
      const ctx = await loadVariant(actor, idOf(note.variantId), t);
      return { note, ...ctx };
    } catch (e) {
      if (e instanceof WorkflowError && e.code === "NOT_FOUND") throw notFound("Note");
      throw e;
    }
  }

  function assertHuman(actor: Actor): asserts actor is UserActor {
    if (actor.type !== "user") throw new WorkflowError("FORBIDDEN", "Only a human places and edits review notes");
  }

  const one = async (row: VideoNoteModel, t?: Transaction) => (await toDTOs([row], t))[0];

  /**
   * The video or picture the note is about: given (must be a video / image of the current revision),
   * else the first video, else the first image.
   */
  async function targetOf(variant: PostVariantModel, given: string | null | undefined, t: Transaction): Promise<{ mediaId: string; kind: NoteMediaKind }> {
    const revision = variant.currentRevisionId != null ? await VariantRevisionModel.findByPk(variant.currentRevisionId, { transaction: t }) : null;
    const ids = jsonArray(revision?.mediaIds ?? variant.mediaIds);
    const media = ids.length
      ? await MediaFileModel.findAll({ attributes: ["id", "kind"], where: { id: { [Op.in]: ids }, kind: { [Op.in]: ["video", "image"] } }, transaction: t })
      : [];
    const kindOf = new Map(media.map((m) => [idOf(m.id), m.kind as NoteMediaKind]));
    if (given != null) {
      const kind = kindOf.get(given);
      if (!kind) throw invalid("mediaId must be a video or an image of the variant's current revision", { field: "mediaId" });
      return { mediaId: given, kind };
    }
    const first = ids.find((id) => kindOf.get(id) === "video") ?? ids.find((id) => kindOf.get(id) === "image");
    if (first == null) throw invalid("The variant's current revision has no video or image", { field: "mediaId" });
    return { mediaId: first, kind: kindOf.get(first)! };
  }

  async function kindOfMedia(mediaId: string | null, t: Transaction): Promise<NoteMediaKind> {
    if (mediaId == null) return "video";
    const m = await MediaFileModel.findByPk(mediaId, { attributes: ["id", "kind"], transaction: t });
    return m?.kind === "image" ? "image" : "video";
  }

  async function checkAsset(kind: VideoNoteKind, assetMediaId: string | null, projectId: string, t: Transaction) {
    if (kind === "image" || kind === "audio") {
      if (assetMediaId == null) throw invalid(`An ${kind} insert needs assetMediaId (a file from the media library)`, { field: "assetMediaId" });
    } else if (assetMediaId != null) {
      throw invalid("assetMediaId is only for image / audio inserts", { field: "assetMediaId" });
    }
    if (assetMediaId == null) return;
    const media = await MediaFileModel.findOne({ where: { id: assetMediaId, projectId, status: "ready" }, transaction: t });
    if (!media) throw invalid("assetMediaId: no such ready file in this project", { field: "assetMediaId" });
    const ok = kind === "image" ? media.kind === "image" : media.kind === "audio" || media.kind === "video";
    if (!ok) throw invalid(kind === "image" ? "assetMediaId must be an image" : "assetMediaId must be an audio (or video) file", { field: "assetMediaId" });
  }

  /** A chunk edit points at a chunk of the project. */
  async function checkChunk(kind: VideoNoteKind, props: VideoNoteProps, projectId: string, t: Transaction) {
    if (kind !== "chunk") return;
    const found = await ChunkModel.count({ where: { id: props.chunkId!, projectId }, transaction: t });
    if (!found) throw invalid("props.chunkId: no such chunk in this project", { field: "props.chunkId" });
  }

  function validateShape(kind: VideoNoteKind, startSec: number, endSec: number | null, text: string | null, target: NoteMediaKind) {
    if ((kind === "comment" || kind === "text") && !text) throw invalid(kind === "comment" ? "Write what to change" : "Text of the insert is required", { field: "text" });
    if (target === "image") {
      if (kind === "audio") throw invalid("A picture can't get an audio insert", { field: "kind" });
      return;
    }
    if (endSec != null && endSec <= startSec) throw invalid("endSec must be after startSec", { field: "endSec" });
    if ((kind === "text" || kind === "image") && endSec == null) throw invalid("An insert needs a time range (endSec)", { field: "endSec" });
  }

  function message(actor: Actor, text: string, extra: Partial<VideoNoteMessage> = {}): VideoNoteMessage {
    const f = actorFields(actor);
    return { actorType: f.actorType, userId: f.userId, workerId: f.workerId, text, at: now().toISOString(), ...extra };
  }

  /**
   * An agent may answer an edit only while it works on one of the variants the edit applies to
   * (a claimed task, or its own revision waiting for review). Returns that variant (for the default
   * revision of the answer).
   */
  async function assertAgentHolds(actor: Actor, audienceIds: string[], publication: PublicationModel, t: Transaction): Promise<string | null> {
    if (actor.type !== "agent") return null;
    const task = await AgentTaskModel.findOne({
      where: {
        status: "claimed",
        workerId: actor.workerId,
        [Op.or]: [{ variantId: { [Op.in]: audienceIds } }, { variantId: null, publicationId: publication.id }],
      },
      order: [["id", "DESC"]],
      transaction: t,
    });
    if (task) return idOrNull(task.variantId);
    // Already submitted (upsert with submit: true closes the task): the author of the waiting revision may still answer.
    const waiting = await PostVariantModel.findAll({ where: { id: { [Op.in]: audienceIds }, status: "pending_review" }, transaction: t });
    for (const v of waiting) {
      if (v.currentRevisionId == null) continue;
      const rev = await VariantRevisionModel.findByPk(v.currentRevisionId, { attributes: ["id", "authorWorkerId"], transaction: t });
      if (rev && idOrNull(rev.authorWorkerId) === actor.workerId) return idOf(v.id);
    }
    throw new WorkflowError("FORBIDDEN", "Claim the revise task of this variant first (openpost.tasks.claim)");
  }

  return {
    async unsent(actor, projectId) {
      await deps.access.assertProject(actor, projectId);
      const publications = await PublicationModel.findAll({ attributes: ["id", "name"], where: { projectId } });
      if (!publications.length) return [];
      const rows = await VideoNoteModel.findAll({
        where: { publicationId: { [Op.in]: publications.map((p) => p.id) }, status: "open", sentAt: null },
        order: [["createdAt", "ASC"], ["id", "ASC"]],
      });
      if (!rows.length) return [];
      const variants = await PostVariantModel.findAll({
        attributes: ["id", "accountId", "publicationId", "status"],
        where: { id: { [Op.in]: [...new Set(rows.map((r) => r.variantId))] }, status: "pending_review" },
      });
      const accountIds = [...new Set(variants.map((v) => idOrNull(v.accountId)).filter((x): x is string => x != null))];
      const accounts = accountIds.length ? await AccountModel.findAll({ attributes: ["id", "name", "socialNetwork"], where: { id: { [Op.in]: accountIds } } }) : [];
      const accountOf = new Map(accounts.map((a) => [idOf(a.id), a]));
      const nameOf = new Map(publications.map((p) => [idOf(p.id), p.name]));
      const out: UnsentEditsItem[] = [];
      for (const v of variants) {
        const ids = rows.filter((r) => idOf(r.variantId) === idOf(v.id)).map((r) => idOf(r.id));
        const a = v.accountId != null ? accountOf.get(idOf(v.accountId)) : undefined;
        out.push({
          variantId: idOf(v.id),
          publicationId: idOf(v.publicationId),
          publicationName: nameOf.get(idOf(v.publicationId)) ?? "",
          accountName: a?.name ?? `Вариант #${v.id}`,
          socialNetwork: a?.socialNetwork ?? null,
          count: ids.length,
          noteIds: ids,
        });
      }
      return out.sort((x, y) => x.publicationName.localeCompare(y.publicationName) || x.accountName.localeCompare(y.accountName));
    },

    async list(actor, variantId, opts = {}) {
      await loadVariant(actor, variantId);
      return notesOfVariant(variantId, opts.status?.length ? opts.status : undefined);
    },

    async get(actor, noteId) {
      const { note } = await loadNote(actor, noteId);
      return one(note);
    },

    async add(actor, variantId, input) {
      assertHuman(actor);
      const kind = input.kind;
      if (!kind || !VIDEO_NOTE_KINDS.includes(kind)) throw invalid(`kind must be one of: ${VIDEO_NOTE_KINDS.join(", ")}`, { field: "kind" });
      const text = cleanText(input.text);
      const row = await runTx(async (t) => {
        const { variant, publication } = await loadVariant(actor, variantId, t);
        if (["published", "cancelled", "rejected"].includes(variant.status)) throw new WorkflowError("CONFLICT", "The variant is closed: notes can't be added");
        const target = await targetOf(variant, input.mediaId ?? null, t);
        const mediaId = target.mediaId;
        // A picture has no timeline.
        const startSec = target.kind === "image" ? 0 : secondsOf(input.startSec, "startSec");
        const endSec = target.kind === "image" || input.endSec == null ? null : secondsOf(input.endSec, "endSec");
        validateShape(kind, startSec, endSec, text, target.kind);
        const assetMediaId = input.assetMediaId ?? null;
        await checkAsset(kind, assetMediaId, idOf(publication.projectId), t);
        const props = normalizeProps(kind, input.props);
        await checkChunk(kind, props, idOf(publication.projectId), t);
        const f = actorFields(actor);
        return VideoNoteModel.create(
          {
            variantId: variant.id,
            publicationId: publication.id,
            // New edits apply to every platform with this video unless the human says otherwise.
            shared: input.shared !== false,
            revisionId: idOrNull(variant.currentRevisionId),
            mediaId,
            kind,
            startSec,
            endSec,
            text,
            assetMediaId,
            props,
            status: "open",
            thread: [],
            authorType: f.actorType,
            authorUserId: f.userId,
            authorWorkerId: f.workerId,
          },
          { transaction: t },
        );
      });
      return one(row);
    },

    async update(actor, noteId, input) {
      assertHuman(actor);
      const row = await runTx(async (t) => {
        const { note, publication } = await loadNote(actor, noteId, t);
        if (note.status !== "open") throw new WorkflowError("CONFLICT", "The agent has already answered this note: reopen it to change it");
        const kind = input.kind ?? note.kind;
        if (!VIDEO_NOTE_KINDS.includes(kind)) throw invalid(`kind must be one of: ${VIDEO_NOTE_KINDS.join(", ")}`, { field: "kind" });
        const target = await kindOfMedia(idOrNull(note.mediaId), t);
        const image = target === "image";
        const startSec = image ? 0 : input.startSec === undefined ? Number(note.startSec) : secondsOf(input.startSec, "startSec");
        const endSec = image ? null : input.endSec === undefined ? (note.endSec == null ? null : Number(note.endSec)) : input.endSec === null ? null : secondsOf(input.endSec, "endSec");
        const text = input.text === undefined ? (note.text ?? null) : cleanText(input.text);
        validateShape(kind, startSec, endSec, text, target);
        const assetMediaId = input.assetMediaId === undefined ? (kind === note.kind ? idOrNull(note.assetMediaId) : null) : input.assetMediaId;
        await checkAsset(kind, assetMediaId, idOf(publication.projectId), t);
        const props = normalizeProps(kind, input.props === undefined ? (kind === note.kind ? note.props : {}) : input.props);
        await checkChunk(kind, props, idOf(publication.projectId), t);
        note.set({ kind, startSec, endSec, text, assetMediaId, props, ...(input.shared === undefined ? {} : { shared: input.shared }) });
        await note.save({ transaction: t });
        return note;
      });
      return one(row);
    },

    async remove(actor, noteId) {
      assertHuman(actor);
      await runTx(async (t) => {
        const { note } = await loadNote(actor, noteId, t);
        if (note.status !== "open" || threadOf(note.thread).length) {
          throw new WorkflowError("CONFLICT", "The note already has an answer: it stays in the history");
        }
        await note.destroy({ transaction: t });
      });
    },

    async discardUnsent(actor, variantIds) {
      assertHuman(actor);
      return runTx(async (t) => {
        let count = 0;
        for (const variantId of [...new Set(variantIds)]) {
          const { variant } = await loadVariant(actor, variantId, t);
          // Sent or approved meanwhile: the list no longer shows it, leave its edits alone.
          if (variant.status !== "pending_review") continue;
          const drafts = await VideoNoteModel.findAll({
            where: { variantId: variant.id, status: "open", sentAt: null },
            transaction: t,
            lock: t.LOCK.UPDATE,
          });
          for (const note of drafts) {
            count += 1;
            const thread = threadOf(note.thread);
            const answer = [...thread].reverse().find((m) => m.status === "done" || m.status === "declined");
            if (!answer) {
              await note.destroy({ transaction: t });
              continue;
            }
            const status = answer.status as Exclude<VideoNoteStatus, "open">;
            const revisionId = answer.revisionId ?? null;
            const comment = "Переоткрытие отменено";
            note.set({ status, resolvedRevisionId: revisionId, thread: [...thread, message(actor, comment, { status, revisionId })] });
            await note.save({ transaction: t });
            await journal(t, {
              variantId: idOf(variant.id),
              action: "note_resolved",
              from: variant.status,
              to: variant.status,
              actor,
              revisionId,
              comment,
              data: { noteId: idOf(note.id), status, startSec: Number(note.startSec), endSec: note.endSec == null ? null : Number(note.endSec) },
            });
          }
        }
        return count;
      });
    },

    async resolve(actor, noteId, input) {
      if (!input || !["done", "declined"].includes(input.status)) throw invalid("status must be done or declined", { field: "status" });
      const reply = cleanText(input.reply, "reply");
      if (input.status === "declined" && !reply) throw invalid("Explain why the note can't be done (reply)", { field: "reply" });
      const newStartSec = input.newStartSec == null ? null : secondsOf(input.newStartSec, "newStartSec");
      const newEndSec = input.newEndSec == null ? null : secondsOf(input.newEndSec, "newEndSec");
      if (newStartSec != null && newEndSec != null && newEndSec <= newStartSec) throw invalid("newEndSec must be after newStartSec", { field: "newEndSec" });
      const row = await runTx(async (t) => {
        const { note, variant, publication } = await loadNote(actor, noteId, t);
        const audienceIds = ((await audiencesOf([note], t)).get(idOf(note.id)) ?? []).map((a) => a.variantId);
        if (!audienceIds.includes(idOf(variant.id))) audienceIds.push(idOf(variant.id));
        const workingOn = await assertAgentHolds(actor, audienceIds, publication, t);
        if (note.status !== "open") throw new WorkflowError("CONFLICT", `The note is already ${note.status}`);
        // Default: the current revision of the variant being worked on (the agent's), else the note's own.
        const base = workingOn != null && workingOn !== idOf(variant.id) ? await PostVariantModel.findByPk(workingOn, { transaction: t }) : variant;
        let revisionId = input.revisionId ?? idOrNull(base?.currentRevisionId ?? variant.currentRevisionId);
        if (revisionId != null) {
          const rev = await VariantRevisionModel.findOne({ where: { id: revisionId, variantId: { [Op.in]: audienceIds } }, attributes: ["id"], transaction: t });
          if (!rev) throw invalid("revisionId is not a revision of a variant this edit applies to", { field: "revisionId" });
          revisionId = idOf(rev.id);
        }
        const status = input.status;
        note.set({
          status,
          resolvedRevisionId: revisionId,
          newStartSec,
          newEndSec,
          thread: [...threadOf(note.thread), message(actor, reply ?? (status === "done" ? "Сделано" : ""), { status, revisionId })],
        });
        await note.save({ transaction: t });
        await journal(t, {
          variantId: idOf(variant.id),
          action: "note_resolved",
          from: variant.status,
          to: variant.status,
          actor,
          revisionId,
          comment: reply,
          data: { noteId: idOf(note.id), status, startSec: Number(note.startSec), endSec: note.endSec == null ? null : Number(note.endSec) },
        });
        return note;
      });
      return one(row);
    },

    async reopen(actor, noteId, comment) {
      assertHuman(actor);
      const text = cleanText(comment, "comment");
      const row = await runTx(async (t) => {
        const { note, variant } = await loadNote(actor, noteId, t);
        if (note.status === "open") throw new WorkflowError("CONFLICT", "The note is already open");
        note.set({
          status: "open",
          sentAt: null,
          resolvedRevisionId: null,
          thread: [...threadOf(note.thread), message(actor, text ?? "Переоткрыто", { status: "reopened" })],
        });
        await note.save({ transaction: t });
        await journal(t, {
          variantId: idOf(variant.id),
          action: "note_reopened",
          from: variant.status,
          to: variant.status,
          actor,
          revisionId: idOrNull(variant.currentRevisionId),
          comment: text,
          data: { noteId: idOf(note.id) },
        });
        return note;
      });
      return one(row);
    },

    async reply(actor, noteId, text) {
      const body = cleanText(text, "text");
      if (!body) throw invalid("text is required", { field: "text" });
      const row = await runTx(async (t) => {
        const { note } = await loadNote(actor, noteId, t);
        note.set({ thread: [...threadOf(note.thread), message(actor, body)] });
        await note.save({ transaction: t });
        return note;
      });
      return one(row);
    },
  };
}

export { VIDEO_NOTE_STATUSES };
