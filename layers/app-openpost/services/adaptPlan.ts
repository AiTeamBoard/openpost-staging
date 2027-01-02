import { createHash } from "node:crypto";
import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { AudienceModel } from "../models/Audience.js";
import { ChunkModel } from "../models/Chunk.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import type { VariantFormat } from "../models/enums.js";
import { bindingsOf, matchBindings, pinsOf, type ChunkBindings, type ChunkTarget } from "./chunks.js";
import { VideoNoteModel } from "../models/VideoNote.js";
import { formatTime, noteLine, toDTOs, type VideoNoteDTO } from "./video/notes.js";
import { idOf, idOrNull } from "./workflow/dto.js";
import { destination } from "./workflow/destinations.js";
import { notFound, WorkflowError, type Actor, type VariantDTO, type TaskDTO, type WorkflowService } from "./workflow/contracts.js";
import { formatFor } from "./formats.js";
import { adaptInstructions, type Conversion, type Reframe } from "./adapt.js";

/**
 * «What goes into a new platform of a publication» — one engine for the site, the app and the agent.
 *
 * Adding a platform (a reformat, a translation) used to copy one variant's text and media and nothing else, so
 * the edits and chunks that were already agreed on the publication's other platforms were lost (the greeting
 * chunk of the Russian video never reached the English one). The plan looks through ALL variants of the
 * publication and lists everything that could be carried over, each item with a default: included, or skipped
 * with the reason. The person can flip any item; what stays on goes into the agent's task.
 */

export interface AdaptSource {
  variantId: string;
  revisionId: string;
  name: string;
  language: string | null;
  status: string;
  format: string;
  /** The source is signed off (approved, scheduled or published). */
  approved: boolean;
}

export interface AdaptPlanItem {
  /** `chunk:<id>` | `edit:<id>` — what include/exclude lists name. */
  key: string;
  kind: "chunk" | "edit";
  /** A chunk's name, or the kind of the edit. */
  title: string;
  /** Where and what: «0:03–0:05 · замечание: …». */
  detail: string;
  /** The platforms it was made for. */
  from: string[];
  fromLanguage: string | null;
  /** The text must be put into the target's language (the edit was written for another one). */
  translate: boolean;
  /** The default: carried over. */
  include: boolean;
  /** Why it is skipped (include = false), or a short remark for an included one. */
  reason: string | null;
  chunkId: string | null;
  noteId: string | null;
  /** What to do with a chunk here (from the edit that used it). */
  note: string | null;
}

export interface AdaptPlan {
  /** Opaque equality check for the source, route and the edits and chunk versions shown. */
  version: string;
  manual: boolean;
  network: AccountModel["socialNetwork"];
  publicationId: string;
  accountId: string;
  accountName: string;
  format: string;
  language: string | null;
  source: AdaptSource | null;
  items: AdaptPlanItem[];
}

const APPROVED = new Set(["approved", "publishing", "scheduled", "published"]);

const VIVID: Record<string, string> = { comment: "замечание", text: "текст", image: "фото", audio: "аудио", chunk: "чанк" };

interface VariantInfo {
  id: string;
  accountId: string | null;
  status: string;
  format: string;
  name: string;
  language: string | null;
}

/**
 * The variant a new platform is made from: the closest one already signed off — same language, then same
 * format; nothing signed off → the one asked for, else the first variant.
 */
export function pickSourceVariant(variants: VariantInfo[], language: string | null, format: string, preferId: string | null): VariantInfo | null {
  const alive = variants.filter((v) => !["cancelled", "rejected"].includes(v.status));
  const score = (v: VariantInfo) => (APPROVED.has(v.status) ? 4 : 0) + (language && v.language === language ? 2 : 0) + (v.format === format ? 1 : 0);
  const best = [...alive].sort((a, b) => score(b) - score(a) || (b.id === preferId ? 1 : 0) - (a.id === preferId ? 1 : 0))[0];
  if (best && (APPROVED.has(best.status) || !preferId)) return best;
  return alive.find((v) => v.id === preferId) ?? best ?? null;
}

/** Why a chunk with these bindings does not fit the target, or null when it fits (account-level fields only). */
export function whyChunkSkipped(b: ChunkBindings, target: ChunkTarget, names: { audiences: Map<string, string> }): string | null {
  const a = target.accounts[0];
  if (!a) return null;
  if (b.accountIds.length && !b.accountIds.includes(a.id)) return "только для других аккаунтов";
  if (b.audienceIds.length && (a.audienceId == null || !b.audienceIds.includes(a.audienceId))) {
    return `только для аудитории: ${b.audienceIds.map((id) => names.audiences.get(id) ?? "?").join(", ")}`;
  }
  if (b.networks.length && !b.networks.includes(a.socialNetwork as never)) return `только для площадок: ${b.networks.join(", ")}`;
  if (b.formats.length && a.format != null && !b.formats.includes(a.format)) return `только для формата: ${b.formats.join(", ")}`;
  return null;
}

function languageOf(n: VideoNoteDTO, byVariant: Map<string, VariantInfo>, byAccount: Map<string, string | null>): string | null {
  for (const a of n.audience) {
    const l = a.accountId != null ? byAccount.get(a.accountId) : null;
    if (l) return l;
  }
  return byVariant.get(n.variantId)?.language ?? null;
}

const TEXTY = new Set(["comment", "text", "audio", "image", "chunk"]);

/** Everything that could go into the new platform, each with its default. */
export async function buildAdaptPlan(input: { publicationId: string; accountId: string; format?: string | null; sourceVariantId?: string | null; approvedOnly?: boolean }, t?: Transaction): Promise<AdaptPlan> {
  const publication = await PublicationModel.findByPk(input.publicationId, { transaction: t });
  if (!publication) throw notFound("Publication");
  const projectId = idOf(publication.projectId);
  const rows = await PostVariantModel.findAll({ where: { publicationId: input.publicationId }, order: [["id", "ASC"]], transaction: t, lock: t?.LOCK.UPDATE });
  const accountIds = [...new Set([input.accountId, ...rows.map((r) => (r.accountId == null ? null : idOf(r.accountId))).filter((x): x is string => x != null)])];
  const accounts = await AccountModel.findAll({ where: { id: { [Op.in]: accountIds }, projectId }, attributes: { exclude: ["credentials"] }, order: [["id", "ASC"]], transaction: t, lock: t?.LOCK.SHARE });
  const byAccount = new Map(accounts.map((a) => [idOf(a.id), a]));
  const target = byAccount.get(input.accountId);
  if (!target) throw notFound("Account");
  if (!target.isActive) throw new WorkflowError("VALIDATION", "Площадка отключена. Выберите другую площадку.");
  const format = formatFor(target.socialNetwork, input.format);
  const language = target.language || null;

  const variants: VariantInfo[] = rows.map((r) => {
    const a = r.accountId == null ? null : byAccount.get(idOf(r.accountId));
    return { id: idOf(r.id), accountId: a ? idOf(a.id) : null, status: String(r.status), format: String(r.format ?? ""), name: a?.name ?? "площадка", language: a?.language ?? null };
  });
  const byVariant = new Map(variants.map((v) => [v.id, v]));
  const langOfAccount = new Map(accounts.map((a) => [idOf(a.id), a.language ?? null]));
  const byId = new Map(rows.map(row => [row.id, row]));
  if (input.sourceVariantId && !byId.has(input.sourceVariantId)) throw notFound("Source variant");
  const candidates = variants.filter(v => {
    const row = byId.get(v.id)!;
    if (!v.accountId || !byAccount.get(v.accountId)?.isActive || !row.currentRevisionId) return false;
    if (input.sourceVariantId && v.id !== input.sourceVariantId) return false;
    if (APPROVED.has(v.status)) return row.approvedRevisionId === row.currentRevisionId;
    return !input.approvedOnly;
  });
  const source = pickSourceVariant(candidates, language, format, input.sourceVariantId ?? null);
  if (!source && input.sourceVariantId) {
    throw new WorkflowError("CONFLICT", "Выбранная основа больше недоступна. Проверьте вариант и его согласование.");
  }

  const audiences = await AudienceModel.findAll({ where: { projectId }, attributes: ["id", "name"], transaction: t });
  const audienceNames = new Map(audiences.map((a) => [idOf(a.id), a.name]));
  const chunkTarget: ChunkTarget = {
    topicId: idOrNull(publication.rubricId) ?? publication.formatPlan?.postTypeId ?? null,
    postTypeId: publication.formatPlan?.postTypeId ?? idOrNull(publication.rubricId),
    accounts: [{ id: idOf(target.id), socialNetwork: target.socialNetwork, audienceId: idOrNull(target.audienceId), format: format as VariantFormat }],
  };

  // The publication's tasks: the post type, and the chunks pinned there (plus which versions the source used).
  const tasks = await AgentTaskModel.findAll({
    where: {
      [Op.or]: [{ publicationId: input.publicationId }, ...(publication.originTaskId ? [{ id: publication.originTaskId }] : [])],
    },
    attributes: ["variantId", "payload"],
    order: [["id", "ASC"]],
    transaction: t,
  });
  const pinned = new Set<string>();
  const sourceChunkVersions = new Map<string, string>();
  const publicationChunkVersions = new Map<string, string>();
  for (const t of tasks) {
    const payload = (t.payload ?? {}) as Record<string, unknown>;
    const pt = payload.postType as { id?: unknown } | undefined;
    if (chunkTarget.topicId == null) chunkTarget.topicId = idOrNull(payload.topicId as string) ?? (pt?.id != null ? idOrNull(pt.id as string) : null);
    if (chunkTarget.postTypeId == null && pt?.id != null) chunkTarget.postTypeId = idOrNull(pt.id as string);
    const taskVariantId = idOrNull(t.variantId);
    for (const p of pinsOf(payload.chunks)) {
      pinned.add(p.chunkId);
      if (p.versionId) {
        if (source && taskVariantId === source.id) sourceChunkVersions.set(p.chunkId, p.versionId);
        if (taskVariantId == null) publicationChunkVersions.set(p.chunkId, p.versionId);
      }
    }
  }
  const usedVersionOf = (chunkId: string) => sourceChunkVersions.get(chunkId) ?? publicationChunkVersions.get(chunkId) ?? null;

  const noteRows = variants.length
    ? await VideoNoteModel.findAll({
        where: { status: "done", [Op.or]: [{ publicationId: input.publicationId }, { variantId: { [Op.in]: variants.map((v) => v.id) } }] },
        order: [["startSec", "ASC"], ["id", "ASC"]],
        transaction: t,
      })
    : [];
  const notes = (await toDTOs(noteRows, t)).filter((n) => byVariant.has(n.variantId) || n.audience.length);

  const chunkRows = await ChunkModel.findAll({ where: { projectId }, order: [["id", "ASC"]], transaction: t, lock: t?.LOCK.SHARE });
  const chunks = new Map(chunkRows.map((c) => [idOf(c.id), c]));
  const items: AdaptPlanItem[] = [];
  const seenChunk = new Set<string>();

  const chunkItem = (c: ChunkModel, extra: Partial<AdaptPlanItem>): AdaptPlanItem | null => {
    const b = bindingsOf(c.bindings);
    const hit = matchBindings(b, chunkTarget);
    const why = hit ? null : (whyChunkSkipped(b, chunkTarget, { audiences: audienceNames }) ?? "не подходит по теме или типу поста");
    // A chunk named only by topic/post type that does not fit this publication is not worth listing.
    if (!hit && why === "не подходит по теме или типу поста") return null;
    const specific = b.audienceIds.length + b.accountIds.length + b.networks.length + b.formats.length > 0;
    const prevVersionId = hit ? usedVersionOf(idOf(c.id)) : null;
    const versionChanged = prevVersionId != null && idOrNull(c.currentVersionId) != null && prevVersionId !== idOf(c.currentVersionId);
    const defaultReason = versionChanged
      ? "обновилась версия чанка — нужен переформат"
      : specific && !extra.detail ? "по умолчанию для этой площадки" : (extra.reason ?? null);
    return {
      key: `chunk:${idOf(c.id)}`,
      kind: "chunk",
      title: c.name,
      detail: extra.detail ?? (c.required ? "обязательный чанк" : "чанк"),
      from: extra.from ?? [],
      fromLanguage: extra.fromLanguage ?? null,
      translate: false,
      include: hit != null,
      reason: hit ? (versionChanged && extra.reason ? `${extra.reason}; обновилась версия чанка` : defaultReason) : why,
      chunkId: idOf(c.id),
      noteId: null,
      note: versionChanged ? [extra.note, "обновилась версия чанка — примени актуальную"].filter(Boolean).join("; ") : (extra.note ?? null),
    };
  };

  // 1. Chunks that edits already used on other platforms.
  for (const n of notes.filter((x) => x.kind === "chunk")) {
    const id = n.props.chunkId != null ? String(n.props.chunkId) : null;
    const c = id ? chunks.get(id) : undefined;
    if (!c || seenChunk.has(id!)) continue;
    const from = [...new Set(n.audience.map((a) => a.accountName))];
    const fromLanguage = languageOf(n, byVariant, langOfAccount);
    const place = n.endSec != null ? `${formatTime(n.startSec)}–${formatTime(n.endSec)}` : formatTime(n.startSec);
    const item = chunkItem(c, { from, fromLanguage, detail: `${place}${n.text ? `: ${n.text}` : ""}`, note: `${place}: ${n.text ?? "используй здесь"}` });
    if (!item) continue;
    seenChunk.add(id!);
    if (item.include && fromLanguage && language && fromLanguage !== language) {
      item.translate = true;
      item.reason = `сделан для ${fromLanguage}-варианта, текст чанка будет адаптирован на ${language}`;
    }
    items.push(item);
  }
  // 2. Chunks pinned in the publication's tasks, and the project's auto chunks that fit (or are for another platform).
  for (const [id, c] of chunks) {
    if (seenChunk.has(id) || !c.isActive) continue;
    if (!c.auto && !pinned.has(id)) continue;
    const item = chunkItem(c, {});
    if (!item) continue;
    seenChunk.add(id);
    items.push(item);
  }
  // 3. The edits agreed on the other platforms.
  for (const n of notes.filter((x) => x.kind !== "chunk")) {
    const from = [...new Set(n.audience.map((a) => a.accountName))];
    if (!from.length) from.push(byVariant.get(n.variantId)?.name ?? "площадка");
    const fromLanguage = languageOf(n, byVariant, langOfAccount);
    const other = !!fromLanguage && !!language && fromLanguage !== language;
    const onlyThere = !n.shared;
    items.push({
      key: `edit:${n.id}`,
      kind: "edit",
      title: VIVID[n.kind] ?? n.kind,
      detail: noteLine(n),
      from,
      fromLanguage,
      translate: other && TEXTY.has(n.kind),
      include: !onlyThere,
      reason: onlyThere ? `правка только для площадки «${from.join(", ")}»` : other ? `написана для ${fromLanguage}-варианта, будет переведена на ${language}` : null,
      chunkId: null,
      noteId: n.id,
      note: null,
    });
  }

  const base = source ? {
    variantId: source.id, revisionId: byId.get(source.id)!.currentRevisionId!, name: source.name,
    language: source.language, status: source.status, format: source.format, approved: APPROVED.has(source.status),
  } : null;
  const version = createHash("sha256").update(JSON.stringify({
    publicationId: publication.id, destination: destination(target), format, base,
    source: source?.accountId ? destination(byAccount.get(source.accountId)!) : null,
    items: items.map(item => [item, item.chunkId ? chunks.get(item.chunkId)?.currentVersionId : null]),
  })).digest("hex");
  return {
    version, manual: target.publishMode === "human", network: target.socialNetwork,
    publicationId: input.publicationId, accountId: input.accountId, accountName: target.name,
    format, language, source: base, items,
  };
}

/** The items that stay on: the defaults, minus `exclude`, plus `include` (keys of {@link AdaptPlanItem}). */
export function selectedItems(plan: AdaptPlan, include: string[] = [], exclude: string[] = []): AdaptPlanItem[] {
  const on = new Set(include);
  const off = new Set(exclude);
  return plan.items.filter((i) => !off.has(i.key) && (i.include || on.has(i.key)));
}

/** The part of the agent's task about carried-over edits and chunks. Empty when nothing goes. */
export function carryBrief(plan: AdaptPlan, picked: AdaptPlanItem[]): string {
  const edits = picked.filter((i) => i.kind === "edit");
  const chunks = picked.filter((i) => i.kind === "chunk");
  const skipped = plan.items.filter((i) => !picked.includes(i));
  const lang = plan.language ? `язык площадки: ${plan.language}` : "язык площадки не задан";
  const lines: string[] = [];
  if (edits.length) {
    lines.push(
      `Правки, уже принятые на других площадках этой публикации, — примени их и к этой версии (время и места указаны по видео-основе тех площадок; ${lang}). Правки, помеченные «перевести», написаны на другом языке: переведи их текст и надписи на язык площадки, смысл сохрани:`,
      ...edits.map((i) => `- ${i.detail}${i.translate ? " [перевести]" : ""} (для: ${i.from.join(", ")})`),
    );
  }
  if (chunks.length) {
    lines.push(
      "Используй чанки (они в `chunks` задания, у каждого `note` — что сделать):",
      ...chunks.map((i) => `- «${i.title}»${i.note ? ` — ${i.note}` : ""}${i.translate ? " [текст адаптировать на язык площадки]" : ""}`),
    );
  }
  if (skipped.length) {
    lines.push(`Не применяй (отключено или не для этой площадки): ${skipped.map((i) => `«${i.title}» (${i.reason ?? "отключено"})`).join("; ")}.`);
  }
  return lines.join("\n");
}

export interface AdaptRequest {
  expectedPlanVersion?: string | null;
  publicationId: string;
  accountId: string;
  format?: string | null;
  /** The base variant; default: the closest approved one ({@link pickSourceVariant}). */
  sourceVariantId?: string | null;
  /** null = when the account's language differs from the source's. */
  translate?: boolean | null;
  frame?: Reframe | null;
  /** Make a video out of the pictures or pictures out of the video. */
  convert?: Conversion | null;
  note?: string | null;
  include?: string[];
  exclude?: string[];
  assignedWorkerId?: string | null;
}

export interface AdaptResult {
  variant: VariantDTO;
  task: TaskDTO;
  plan: AdaptPlan;
  carried: string[];
}

export function defaultAdaptationBrief(plan: AdaptPlan, label: string) {
  if (!plan.source) throw notFound("Source variant");
  const picked = selectedItems(plan);
  const instructions = [
    `Адаптируй согласованный вариант «${plan.source.name}» для площадки «${plan.accountName}», формат «${label}». Сохрани замысел и подготовь текст и медиа под требования формата.`,
    plan.language && `Язык площадки: ${plan.language}.`,
    carryBrief(plan, picked),
  ].filter(Boolean).join("\n\n");
  return { picked, instructions };
}

export function adaptationBrief(plan: AdaptPlan, req: AdaptRequest) {
  if (!plan.source) throw notFound("Source variant");
  const keys = new Set(plan.items.map(item => item.key));
  if ([...(req.include ?? []), ...(req.exclude ?? [])].some(key => !keys.has(key))) {
    throw new WorkflowError("CONFLICT", "Список правок или чанков изменился. Обновите предпросмотр.");
  }
  const translate = req.translate ?? (!!plan.language && plan.language !== plan.source.language);
  if (translate && !plan.language) throw notFound("Language of the account");
  const picked = selectedItems(plan, req.include, req.exclude);
  const base = adaptInstructions(plan.source.name, translate ? plan.language : null, req.frame ?? null, req.note ?? null, req.convert ?? null);
  const carry = carryBrief(plan, picked);
  if (!base && !carry) throw new Error("NOTHING_TO_ADAPT");
  const instructions = [base ?? `Основа — вариант «${plan.source.name}», его текст и медиа скопированы сюда.`, carry].filter(Boolean).join("\n\n");

  return { instructions, picked };
}

export function adaptPublication(workflow: WorkflowService, actor: Actor, req: AdaptRequest): Promise<AdaptResult> {
  return workflow.adaptVariant(actor, req);
}
