import { isId, parseId } from "../models/ids.js";
import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AudienceModel } from "../models/Audience.js";
import { ChunkModel, ChunkVersionModel } from "../models/Chunk.js";
import { CHUNK_KINDS, SOCIAL_NETWORKS, VARIANT_FORMATS, type ChunkKind, type SocialNetwork, type TaskType, type VariantFormat } from "../models/enums.js";
import { MediaFileModel } from "../models/MediaFile.js";
import { RubricModel } from "../models/Rubric.js";
import { toMediaDTO } from "./media/MediaServiceImpl.js";
import { WorkflowError, notFound, type Actor } from "./workflow/contracts.js";

/**
 * Chunks («Чанки»): ready-made pieces of a project — prompts, fixed texts, links, logos, stickers,
 * jingles, outro clips, whole project templates (zip) — that the agent gets with its tasks, so that
 * every post comes out the same way. Shared by GraphQL (UI), MCP (agent) and the workflow.
 *
 * Lifecycle:
 * 1. A human or the agent creates a chunk: what it is (kind), whether it is required, where it applies
 *    (bindings) and version 1 of its content (text, usage, files).
 * 2. When a task of CHUNK_TASK_TYPES is created, `pinChunks` picks the chunks that apply and stores
 *    `payload.chunks = [{ chunkId, versionId, forAccountIds, source }]`: the task keeps those versions
 *    even if the chunk changes later.
 * 3. The task context (`TaskContext.chunks`) resolves the pins into the content and the files, with
 *    `chunkRules` saying how to use them.
 * 4. A better version (a new template, a new logo) is a new version; it becomes current and the next
 *    tasks get it. An older version can be made current again.
 */

const invalid = (message: string, details: Record<string, unknown> = {}) => new WorkflowError("VALIDATION", message, details);

/** Task types that get chunks: new content only. Revise works on what the first task made. */
export const CHUNK_TASK_TYPES: readonly TaskType[] = ["generate", "update_listing"];

// ---- bindings --------------------------------------------------------------------------------

/** Where an `auto` chunk applies. Every non-empty list must match; all empty = everywhere. */
export interface ChunkBindings {
  topicIds: string[];
  postTypeIds: string[];
  audienceIds: string[];
  accountIds: string[];
  networks: SocialNetwork[];
  /**
   * Formats of the variant: post, short (Reels / Shorts / Клипы), video, story, video_note (кружок).
   * A platform whose format isn't chosen yet still gets the chunk; `forFormats` tells the agent when to use it.
   */
  formats: VariantFormat[];
}

const EMPTY_BINDINGS: ChunkBindings = { topicIds: [], postTypeIds: [], audienceIds: [], accountIds: [], networks: [], formats: [] };

function idArray(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter(isId))] : [];
}

/** Stored JSON → bindings (unknown keys and bad values dropped). */
export function bindingsOf(value: unknown): ChunkBindings {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      v = {};
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ...EMPTY_BINDINGS };
  const o = v as Record<string, unknown>;
  return {
    topicIds: idArray(o.topicIds),
    postTypeIds: idArray(o.postTypeIds),
    audienceIds: idArray(o.audienceIds),
    accountIds: idArray(o.accountIds),
    networks: Array.isArray(o.networks)
      ? [...new Set(o.networks.filter((n): n is SocialNetwork => SOCIAL_NETWORKS.includes(n as SocialNetwork)))]
      : [],
    formats: Array.isArray(o.formats) ? [...new Set(o.formats.filter((f): f is VariantFormat => VARIANT_FORMATS.includes(f as VariantFormat)))] : [],
  };
}

function idListInput(value: unknown, field: string): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw invalid(`${field} must be a list of ids`, { field });
  const ids = value.map(parseId);
  if (ids.some((n) => !n)) throw invalid(`${field} must contain ids (uuid)`, { field });
  return [...new Set(ids as string[])];
}

async function assertIn(model: { count: (o: object) => Promise<number> }, projectId: string, ids: string[], field: string) {
  if (!ids.length) return;
  const found = await model.count({ where: { id: { [Op.in]: ids }, projectId } });
  if (found !== ids.length) throw invalid(`${field}: some ids are not in this project`, { field });
}

/** Validated bindings input; every id must be of the project. */
export async function bindingsInput(projectId: string, value: unknown): Promise<ChunkBindings> {
  if (value == null) return { ...EMPTY_BINDINGS };
  if (typeof value !== "object" || Array.isArray(value)) throw invalid("bindings must be an object", { field: "bindings" });
  const o = value as Record<string, unknown>;
  const unknownKeys = Object.keys(o).filter((k) => !(k in EMPTY_BINDINGS));
  if (unknownKeys.length) throw invalid(`bindings: unknown keys ${unknownKeys.join(", ")}`, { field: "bindings" });
  const topicIds = idListInput(o.topicIds, "bindings.topicIds");
  const legacyPostTypeIds = idListInput(o.postTypeIds, "bindings.postTypeIds");
  const out: ChunkBindings = {
    topicIds: [...new Set([...topicIds, ...legacyPostTypeIds])],
    postTypeIds: [],
    audienceIds: idListInput(o.audienceIds, "bindings.audienceIds"),
    accountIds: idListInput(o.accountIds, "bindings.accountIds"),
    networks: [],
    formats: [],
  };
  if (o.formats != null) {
    if (!Array.isArray(o.formats) || o.formats.some((f) => !VARIANT_FORMATS.includes(f as VariantFormat))) {
      throw invalid(`bindings.formats must be a list of: ${VARIANT_FORMATS.join(", ")}`, { field: "bindings.formats" });
    }
    out.formats = [...new Set(o.formats as VariantFormat[])];
  }
  if (o.networks != null) {
    if (!Array.isArray(o.networks) || o.networks.some((n) => !SOCIAL_NETWORKS.includes(n as SocialNetwork))) {
      throw invalid(`bindings.networks must be a list of: ${SOCIAL_NETWORKS.join(", ")}`, { field: "bindings.networks" });
    }
    out.networks = [...new Set(o.networks as SocialNetwork[])];
  }
  await assertIn(RubricModel as never, projectId, out.topicIds, "bindings.topicIds");
  await assertIn(AudienceModel as never, projectId, out.audienceIds, "bindings.audienceIds");
  await assertIn(AccountModel as never, projectId, out.accountIds, "bindings.accountIds");
  return out;
}

const accountLevel = (b: ChunkBindings) => b.audienceIds.length + b.accountIds.length + b.networks.length + b.formats.length > 0;

export const hasAnyBinding = (b: ChunkBindings) =>
  b.topicIds.length + b.postTypeIds.length + b.audienceIds.length + b.accountIds.length + b.networks.length + b.formats.length > 0;

function assertNotDroppingLastBinding(row: ChunkModel, meta: ChunkMetaFields, input: Record<string, unknown>) {
  if (!meta.bindings) return;
  const staysAuto = meta.auto ?? row.auto;
  if (!staysAuto || input.allowGlobal === true) return;
  if (hasAnyBinding(bindingsOf(row.bindings)) && !hasAnyBinding(meta.bindings)) {
    throw invalid(
      "Нельзя автоматически убрать последнюю привязку у чанка: ограниченный материал станет общим. Передайте allowGlobal=true или отключите чанк.",
      { field: "bindings", code: "LAST_BINDING" },
    );
  }
}

export interface ChunkTarget {
  topicId: string | null;
  postTypeId: string | null;
  /** format: the one the human chose for this platform; null = not chosen yet (the agent picks). */
  accounts: Array<{ id: string; socialNetwork: string; audienceId: string | null; format?: VariantFormat | null }>;
}

/**
 * Does an auto chunk apply? null = no; otherwise the accounts it is for (null = the whole task).
 * Exported for tests.
 */
export function matchBindings(b: ChunkBindings, target: ChunkTarget): { forAccountIds: string[] | null; forFormats: VariantFormat[] | null } | null {
  const forFormats = b.formats.length ? [...b.formats] : null;
  const effectiveTopicId = target.topicId ?? target.postTypeId;
  const combinedTopics = [...new Set([...b.topicIds, ...b.postTypeIds])];
  if (combinedTopics.length && (effectiveTopicId == null || !combinedTopics.includes(effectiveTopicId))) return null;
  if (!accountLevel(b)) return { forAccountIds: null, forFormats };
  const matched = target.accounts.filter(
    (a) =>
      (!b.accountIds.length || b.accountIds.includes(a.id)) &&
      (!b.audienceIds.length || (a.audienceId != null && b.audienceIds.includes(a.audienceId))) &&
      (!b.networks.length || b.networks.includes(a.socialNetwork as SocialNetwork)) &&
      (!b.formats.length || a.format == null || b.formats.includes(a.format)),
  );
  if (!matched.length) return null;
  return { forAccountIds: matched.map((a) => a.id), forFormats };
}

// ---- fields ------------------------------------------------------------------------------------

function text(value: unknown, field: string, max?: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`${field} must be a string`, { field });
  if (max && value.length > max) throw invalid(`${field} is longer than ${max} characters`, { field });
  return value;
}

function bool(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalid(`${field} must be true or false`, { field });
  return value;
}

export interface ChunkMetaFields {
  name?: string;
  kind?: ChunkKind;
  required?: boolean;
  auto?: boolean;
  isActive?: boolean;
  bindings?: ChunkBindings;
}

/** name, kind, required, auto, isActive, bindings — `undefined` = not given. */
export async function chunkMetaInput(projectId: string, input: Record<string, unknown>): Promise<ChunkMetaFields> {
  const out: ChunkMetaFields = {};
  const name = text(input.name, "name", 255);
  if (name !== undefined) {
    if (!name?.trim()) throw invalid("name is required", { field: "name" });
    out.name = name.trim();
  }
  if (input.kind !== undefined && input.kind !== null) {
    if (!CHUNK_KINDS.includes(input.kind as ChunkKind)) throw invalid(`kind must be one of: ${CHUNK_KINDS.join(", ")}`, { field: "kind" });
    out.kind = input.kind as ChunkKind;
  }
  const required = bool(input.required, "required");
  if (required !== undefined) out.required = required;
  const auto = bool(input.auto, "auto");
  if (auto !== undefined) out.auto = auto;
  const isActive = bool(input.isActive, "isActive");
  if (isActive !== undefined) out.isActive = isActive;
  if (input.bindings !== undefined) out.bindings = await bindingsInput(projectId, input.bindings);
  return out;
}

export interface ChunkContentFields {
  text?: string | null;
  usage?: string | null;
  mediaIds?: string[];
  note?: string | null;
}

/** text, usage, mediaIds, note — `undefined` = not given. Files must be ready media of the project. */
export async function chunkContentInput(projectId: string, input: Record<string, unknown>): Promise<ChunkContentFields> {
  const out: ChunkContentFields = {};
  const t = text(input.text, "text");
  if (t !== undefined) out.text = t?.trim() ? t : null;
  const usage = text(input.usage, "usage");
  if (usage !== undefined) out.usage = usage?.trim() ? usage.trim() : null;
  const note = text(input.note, "note", 2000);
  if (note !== undefined) out.note = note?.trim() ? note.trim() : null;
  if (input.mediaIds !== undefined) {
    const ids = idListInput(input.mediaIds, "mediaIds");
    if (ids.length) {
      const rows = await MediaFileModel.findAll({ where: { id: { [Op.in]: ids }, projectId }, attributes: ["id", "status"] });
      if (rows.length !== ids.length) throw invalid("mediaIds: some files are not in this project", { field: "mediaIds" });
      if (rows.some((r) => r.status !== "ready")) throw invalid("mediaIds: some files are not uploaded yet", { field: "mediaIds" });
    }
    out.mediaIds = ids;
  }
  return out;
}

const hasContent = (c: { text?: string | null; mediaIds?: string[] }) => !!c.text?.trim() || !!c.mediaIds?.length;

function authorOf(actor: Actor) {
  return {
    createdByUserId: actor.type === "user" ? actor.userId : null,
    createdByWorkerId: actor.type === "agent" ? actor.workerId : null,
  };
}

async function inTx<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
  return ChunkModel.sequelize!.transaction(fn);
}

// ---- writes --------------------------------------------------------------------------------------

/** A chunk with version 1. It needs a text or at least one file. */
export async function createChunk(projectId: string, input: Record<string, unknown>, actor: Actor): Promise<ChunkModel> {
  const meta = await chunkMetaInput(projectId, input);
  if (!meta.name) throw invalid("name is required", { field: "name" });
  const content = await chunkContentInput(projectId, input);
  if (!hasContent(content)) throw invalid("A chunk needs a text or at least one file", { field: "text" });
  return inTx(async (t) => {
    const chunk = await ChunkModel.create({ bindings: EMPTY_BINDINGS, ...meta, projectId } as never, { transaction: t });
    const version = await ChunkVersionModel.create(
      {
        chunkId: chunk.id,
        number: 1,
        text: content.text ?? null,
        usage: content.usage ?? null,
        mediaIds: content.mediaIds ?? [],
        note: content.note ?? null,
        ...authorOf(actor),
      } as never,
      { transaction: t },
    );
    await chunk.update({ currentVersionId: version.id }, { transaction: t });
    return chunk;
  });
}

/** What it is and where it applies; the content is changed by `addChunkVersion`. */
export async function updateChunk(row: ChunkModel, input: Record<string, unknown>): Promise<ChunkModel> {
  const meta = await chunkMetaInput(String(row.projectId), input);
  if (!Object.keys(meta).length) throw invalid("Nothing to update: give at least one field");
  assertNotDroppingLastBinding(row, meta, input);
  await row.update(meta);
  return row;
}

/**
 * The next version: fields not given are copied from the current one. It becomes current, so the next
 * tasks get it; tasks already created keep theirs.
 */
export async function addChunkVersion(row: ChunkModel, input: Record<string, unknown>, actor: Actor): Promise<ChunkVersionModel> {
  const content = await chunkContentInput(String(row.projectId), input);
  if (content.text === undefined && content.usage === undefined && content.mediaIds === undefined) {
    throw invalid("A new version needs text, usage or mediaIds");
  }
  return inTx(async (t) => {
    const locked = (await ChunkModel.findByPk(row.id, { transaction: t, lock: t.LOCK.UPDATE }))!;
    const current = locked.currentVersionId != null ? await ChunkVersionModel.findByPk(locked.currentVersionId, { transaction: t }) : null;
    const next = {
      text: content.text !== undefined ? content.text : (current?.text ?? null),
      usage: content.usage !== undefined ? content.usage : (current?.usage ?? null),
      mediaIds: content.mediaIds !== undefined ? content.mediaIds : idArray(current?.mediaIds),
    };
    if (!hasContent(next)) throw invalid("A chunk needs a text or at least one file", { field: "text" });
    const max = (await ChunkVersionModel.max("number", { where: { chunkId: locked.id }, transaction: t })) as number | null;
    const version = await ChunkVersionModel.create(
      { chunkId: locked.id, number: (Number(max) || 0) + 1, ...next, note: content.note ?? null, ...authorOf(actor) } as never,
      { transaction: t },
    );
    await locked.update({ currentVersionId: version.id }, { transaction: t });
    await row.reload();
    return version;
  });
}

/**
 * The UI's «Сохранить»: meta fields update the chunk; text / usage / mediaIds make a new version only
 * when they differ from the current one.
 */
export async function saveChunk(row: ChunkModel, input: Record<string, unknown>, actor: Actor): Promise<ChunkModel> {
  const meta = await chunkMetaInput(String(row.projectId), input);
  assertNotDroppingLastBinding(row, meta, input);
  if (Object.keys(meta).length) await row.update(meta);
  const content = await chunkContentInput(String(row.projectId), input);
  const current = row.currentVersionId != null ? await ChunkVersionModel.findByPk(row.currentVersionId) : null;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const changed =
    (content.text !== undefined && !same(content.text, current?.text)) ||
    (content.usage !== undefined && !same(content.usage, current?.usage)) ||
    (content.mediaIds !== undefined && !same(content.mediaIds, idArray(current?.mediaIds)));
  if (changed) await addChunkVersion(row, input, actor);
  return row;
}

/** Make an existing version current again (roll back or forward). */
export async function setCurrentChunkVersion(row: ChunkModel, number: number): Promise<ChunkVersionModel> {
  const version = await ChunkVersionModel.findOne({ where: { chunkId: row.id, number } });
  if (!version) throw notFound("Chunk version");
  await row.update({ currentVersionId: version.id });
  return version;
}

/** Tasks that pinned it keep only a name in their context («удалён»). Prefer isActive=false. */
export async function deleteChunk(row: ChunkModel): Promise<void> {
  await inTx(async (t) => {
    await ChunkVersionModel.destroy({ where: { chunkId: row.id }, transaction: t });
    await row.destroy({ transaction: t });
  });
}

/** A chunk a human attaches to a task (e.g. with «На доработку») and what to do with it there. */
export interface ChunkRequest {
  chunkId: string;
  /** What to do with it in this task («вставь перебивку в конец ролика»); null = use it as its usage says. */
  note: string | null;
}

/**
 * `[{ chunkId, note? }]` → ids + notes (chunkId → note). Every chunk must be of the project.
 * undefined = not given.
 */
export async function chunkRequestsInput(
  projectId: string,
  value: unknown,
  field = "chunks",
): Promise<{ chunkIds: string[]; chunkNotes: Record<string, string> } | undefined> {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid(`${field} must be a list of { chunkId, note }`, { field });
  const chunkIds: string[] = [];
  const chunkNotes: Record<string, string> = {};
  for (const item of value) {
    const o = item && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
    const id = parseId(o?.chunkId);
    if (!o || !id) throw invalid(`${field}: each item needs a chunkId`, { field });
    const note = text(o.note, `${field}.note`, 4000);
    if (!chunkIds.includes(id)) chunkIds.push(id);
    if (note?.trim()) chunkNotes[String(id)] = note.trim();
  }
  await assertIn(ChunkModel as never, projectId, chunkIds, field);
  return { chunkIds, chunkNotes };
}

/** Stored `payload.chunkNotes` → chunkId → note. */
export function chunkNotesOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim()),
  );
}

/** Chunk ids named by a plan or a task: all must be of the project. */
export async function chunkIdsInput(projectId: string, value: unknown, field = "chunkIds"): Promise<string[] | undefined> {
  if (value === undefined) return undefined;
  const ids = idListInput(value, field);
  await assertIn(ChunkModel as never, projectId, ids, field);
  return ids;
}

// ---- DTOs ------------------------------------------------------------------------------------------

async function mediaOf(ids: string[]) {
  if (!ids.length) return [];
  const rows = await MediaFileModel.findAll({ where: { id: { [Op.in]: ids } } });
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [toMediaDTO(r)] : [];
  });
}

export async function chunkVersionDTO(row: ChunkVersionModel) {
  const mediaIds = idArray(row.mediaIds);
  return {
    id: String(row.id),
    chunkId: String(row.chunkId),
    number: Number(row.number),
    text: row.text ?? null,
    usage: row.usage ?? null,
    mediaIds,
    media: await mediaOf(mediaIds),
    note: row.note ?? null,
    createdByUserId: row.createdByUserId == null ? null : Number(row.createdByUserId),
    createdByWorkerId: row.createdByWorkerId == null ? null : String(row.createdByWorkerId),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}
export type ChunkVersionDTO = Awaited<ReturnType<typeof chunkVersionDTO>>;

/** The chunk with its current version's content; `versions` lists every version (newest first) without files. */
export async function chunkDTO(row: ChunkModel, opts: { versions?: boolean } = {}) {
  const current = row.currentVersionId != null ? await ChunkVersionModel.findByPk(row.currentVersionId) : null;
  const versions = opts.versions
    ? (await ChunkVersionModel.findAll({ where: { chunkId: row.id }, order: [["number", "DESC"]] })).map((v) => ({
        id: String(v.id),
        number: Number(v.number),
        note: v.note ?? null,
        mediaCount: idArray(v.mediaIds).length,
        createdByUserId: v.createdByUserId == null ? null : Number(v.createdByUserId),
        createdByWorkerId: v.createdByWorkerId == null ? null : String(v.createdByWorkerId),
        createdAt: new Date(v.createdAt).toISOString(),
      }))
    : undefined;
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    kind: row.kind,
    required: !!row.required,
    auto: !!row.auto,
    isActive: !!row.isActive,
    bindings: bindingsOf(row.bindings),
    currentVersion: current ? await chunkVersionDTO(current) : null,
    ...(versions ? { versions } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export type ChunkDTO = Awaited<ReturnType<typeof chunkDTO>>;

// ---- tasks: pick, pin, resolve -------------------------------------------------------------------

/** What a task stores in `payload.chunks`. */
export interface ChunkPin {
  chunkId: string;
  versionId: string;
  /** The task's accounts it is for; null = all of them. */
  forAccountIds: string[] | null;
  /** Only for variants of these formats (bindings.formats); null = any format. */
  forFormats?: VariantFormat[] | null;
  /** explicit = named by the plan / the task; auto = matched by its bindings. */
  source: "explicit" | "auto";
  /** What to do with it in this task (a human wrote it, e.g. with «На доработку»). */
  note?: string | null;
}

export function pinsOf(value: unknown): ChunkPin[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const o = x as Record<string, unknown>;
    const chunkId = parseId(o.chunkId);
    const versionId = parseId(o.versionId);
    if (!chunkId || !versionId) return [];
    return [
      {
        chunkId,
        versionId,
        forAccountIds: Array.isArray(o.forAccountIds) ? idArray(o.forAccountIds) : null,
        forFormats: Array.isArray(o.forFormats) ? o.forFormats.filter((f): f is VariantFormat => VARIANT_FORMATS.includes(f as VariantFormat)) : null,
        source: o.source === "explicit" ? "explicit" : "auto",
        note: typeof o.note === "string" && o.note.trim() ? o.note : null,
      } satisfies ChunkPin,
    ];
  });
}

/**
 * The chunks a new task gets: the explicit ones (plan / task `chunkIds`) for the whole task, plus every
 * active `auto` chunk whose bindings match. `keep` = pins of an earlier task of the same post (the
 * prototype's): those chunks stay on the same version so all platforms use the same thing.
 */
export async function pickChunks(
  projectId: string,
  input: {
    topicId: string | null;
    postTypeId: string | null;
    accountIds: string[];
    explicitIds?: string[];
    /** accountId → the format the human chose there (payload.variantFormats). */
    formats?: Record<string, VariantFormat>;
    keep?: ChunkPin[];
    /** chunkId → what to do with it in this task. */
    notes?: Record<string, string>;
    /** Only the explicit chunks (revise and other follow-up tasks: no auto ones). */
    explicitOnly?: boolean;
    /** Only chunks of these kinds (a text-only run takes no media pieces). */
    kinds?: ChunkKind[];
  },
  t?: Transaction,
): Promise<ChunkPin[]> {
  const explicit = new Set(input.explicitIds ?? []);
  if (input.explicitOnly && !explicit.size) return [];
  // A chunk named on purpose comes even from the archive; auto ones only while active.
  const where = input.explicitOnly
    ? { projectId, id: { [Op.in]: [...explicit] } }
    : { projectId, [Op.or]: [{ isActive: true }, { id: { [Op.in]: [...explicit] } }] };
  const chunks = await ChunkModel.findAll({ where, order: [["id", "ASC"]], transaction: t });
  if (!chunks.length) return [];
  const accounts = input.accountIds.length
    ? await AccountModel.findAll({
        where: { id: { [Op.in]: input.accountIds }, projectId },
        attributes: ["id", "socialNetwork", "audienceId"],
        transaction: t,
      })
    : [];
  const target: ChunkTarget = {
    topicId: input.topicId ?? input.postTypeId ?? null,
    postTypeId: input.postTypeId ?? input.topicId ?? null,
    accounts: accounts.map((a) => ({
      id: String(a.id),
      socialNetwork: a.socialNetwork,
      audienceId: a.audienceId == null ? null : String(a.audienceId),
      format: input.formats?.[String(a.id)] ?? null,
    })),
  };
  const kept = new Map((input.keep ?? []).map((p) => [p.chunkId, p.versionId]));
  const pins: ChunkPin[] = [];
  for (const c of chunks) {
    if (c.currentVersionId == null) continue;
    if (input.kinds && !input.kinds.includes(c.kind as ChunkKind)) continue;
    const id = String(c.id);
    let pin: Omit<ChunkPin, "versionId"> | null = null;
    if (explicit.has(id)) pin = { chunkId: id, forAccountIds: null, forFormats: null, source: "explicit" };
    else if (c.auto) {
      const m = matchBindings(bindingsOf(c.bindings), target);
      if (m) pin = { chunkId: id, forAccountIds: m.forAccountIds, forFormats: m.forFormats, source: "auto" };
    }
    if (pin) pins.push({ ...pin, versionId: kept.get(id) ?? String(c.currentVersionId), note: input.notes?.[String(id)] ?? null });
  }
  return pins;
}

/** One chunk as the agent gets it in a task context. */
export interface TaskChunk {
  chunkId: string;
  versionId: string;
  /** Version number; `latestVersion` > it = the chunk changed after the task was created (use this one). */
  version: number | null;
  latestVersion: number | null;
  name: string;
  kind: ChunkKind | null;
  required: boolean;
  /** The content: a prompt to follow, the exact text / links to insert, or a description of the files. */
  text: string | null;
  /** How and where to use it. */
  usage: string | null;
  /** Files: download each by `url` with your key (`/media/<id>`). */
  media: Array<{ id: string; name: string; kind: string; mimeType: string; size: number; url: string }>;
  /** Only for these of the task's accounts; null = all of them. */
  forAccountIds: string[] | null;
  /** Only for variants of these formats (post, short, video, story, video_note); null = any. */
  forFormats: VariantFormat[] | null;
  source: "explicit" | "auto";
  /** What to do with it in this task — a human's instruction (e.g. added with «На доработку»): do exactly this. */
  note: string | null;
  /** The chunk was deleted after the task was created: nothing to use. */
  deleted: boolean;
}

export async function resolvePins(pins: ChunkPin[]): Promise<TaskChunk[]> {
  if (!pins.length) return [];
  const chunks = new Map(
    (await ChunkModel.findAll({ where: { id: { [Op.in]: pins.map((p) => p.chunkId) } } })).map((c) => [String(c.id), c]),
  );
  const versions = new Map(
    (await ChunkVersionModel.findAll({ where: { id: { [Op.in]: pins.map((p) => p.versionId) } } })).map((v) => [String(v.id), v]),
  );
  const out: TaskChunk[] = [];
  for (const pin of pins) {
    const chunk = chunks.get(pin.chunkId);
    const version = versions.get(pin.versionId);
    const latest = chunk?.currentVersionId != null ? versions.get(String(chunk.currentVersionId)) ?? (await ChunkVersionModel.findByPk(chunk.currentVersionId)) : null;
    const mediaIds = idArray(version?.mediaIds);
    out.push({
      chunkId: pin.chunkId,
      versionId: pin.versionId,
      version: version ? Number(version.number) : null,
      latestVersion: latest ? Number(latest.number) : null,
      name: chunk?.name ?? `#${pin.chunkId}`,
      kind: chunk?.kind ?? null,
      required: chunk ? !!chunk.required : false,
      text: version?.text ?? null,
      usage: version?.usage ?? null,
      media: (await mediaOf(mediaIds)).map((m) => ({ id: m.id, name: m.name, kind: m.kind, mimeType: m.mimeType, size: m.size, url: m.url })),
      forAccountIds: pin.forAccountIds,
      forFormats: pin.forFormats ?? null,
      source: pin.source,
      note: pin.note ?? null,
      deleted: !chunk || !version,
    });
  }
  return out;
}

/** How the agent must treat `TaskContext.chunks` (sent with every context that has them). */
export const CHUNK_RULES = [
  "chunks — заготовки проекта для этого задания (тексты, промпты, ссылки, логотипы, стикеры, звук, видео, шаблоны).",
  "1. required: true — использовать обязательно, в каждом варианте, к которому чанк относится (forAccountIds; null — ко всем площадкам задания) и только в вариантах форматов из forFormats (post — пост, short — Reels/Shorts/клип, video — видео, story — сторис, video_note — кружок; null — любой формат). required: false — по желанию, если подходит.",
  "2. usage — как и где использовать; следуй ему буквально. text — по kind: prompt — указания, которые надо выполнить; text и link — вставить как есть (ссылки не менять и не сокращать); для файлов — описание.",
  "3. Файлы (media[].url) скачивай с тем же ключом. logo / sticker / image — накладывай или прикладывай, не перерисовывая; audio / video — вставляй, как сказано в usage (заставка, перебивка в конце, фон).",
  "3a. note — указание человека, что сделать с этим чанком именно в этом задании (например, чанк добавлен на правках). Это обязательная правка: выполни её и в ответе на правки / в note ревизии напиши, что сделано. Правка вида chunk (в правках видео / картинки) — то же самое с местом: в этот момент / в эту точку кадра; ответь на неё через openpost.video.notes.resolve.",
  "4. template — архив проекта: на каждое задание распакуй свежую копию в новую папку, делай работу в ней, исходник не меняй.",
  "5. Чанки задания закреплены на версии (version). Сам чанк меняй, только когда человек об этом попросил (в задании, в правках или в ответе на вопрос): тогда выпусти новую версию через openpost.chunks.addVersion с note «что изменилось». Есть идея, как улучшить, — предложи через openpost.tasks.ask.",
  "6. В заметке к ревизии (note) перечисли, какие чанки использованы и где; если обязательный чанк применить нельзя — объясни почему.",
].join("\n");
