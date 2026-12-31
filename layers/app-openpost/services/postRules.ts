import type { VariantFormat } from "../models/enums.js";
import type { PostVariantModel } from "../models/PostVariant.js";
import type { PublicationModel } from "../models/Publication.js";
import { normalizeFormat, isVariantFormat } from "./formats.js";
import { WorkflowError, type UserActor } from "./workflow/contracts.js";
import { jsonObject } from "./workflow/dto.js";
import type { MediaPreset, ResolvedAccountEntry } from "./audienceRouting.js";

/**
 * Stages 3, 4 & 5:
 * - Stage 3: Immutable publication launch snapshot (required outputs, rule version, audiences, chunk versions).
 * - Stage 4: Editorial base draft (no Telegram required; excluded from required platform outputs).
 * - Stage 5: Per-post exclusions with required reason, history, restore and exact progress counters.
 */

export interface RequiredOutput {
  accountId: string;
  format: VariantFormat;
  socialNetwork?: string;
  accountName?: string;
  audienceId?: string | null;
  language?: string | null;
  publishMode?: string;
}

export interface PublicationSnapshot {
  version: number;
  capturedAt: string;
  planId: string | null;
  postTypeId: string | null;
  postTypeName: string | null;
  mediaPresets: MediaPreset[];
  requiredOutputs: RequiredOutput[];
  chunkVersions: Array<{ chunkId: string; versionId: string; name?: string; required?: boolean }>;
  incomplete?: boolean;
}

export interface PostExclusionRecord {
  accountId: string;
  format: VariantFormat;
  reason: string;
  authorUserId: number;
  createdAt: string;
  active: boolean;
  restoredAt: string | null;
  restoredByUserId: number | null;
}

export interface EditorialBase {
  language: string | null;
  title: string | null;
  content: string;
  mediaIds: string[];
  note: string | null;
  approved: boolean;
  updatedAt: string;
  updatedByUserId: number;
}

const validation = (msg: string, details: Record<string, unknown> = {}) => new WorkflowError("VALIDATION", msg, details);
const pairKey = (accountId: string, format: VariantFormat) => `${accountId}:${format}`;

export function buildPublicationSnapshot(params: {
  planId: string | null;
  postTypeId: string | null;
  postTypeName: string | null;
  included: ResolvedAccountEntry[];
  mediaPresets?: MediaPreset[];
  chunkVersions?: Array<{ chunkId: string; versionId: string; name?: string; required?: boolean }>;
  now?: Date;
}): PublicationSnapshot {
  const requiredOutputs: RequiredOutput[] = [];
  const seen = new Set<string>();
  for (const entry of params.included) {
    for (const fmt of entry.formats) {
      const k = pairKey(entry.accountId, fmt);
      if (seen.has(k)) continue;
      seen.add(k);
      requiredOutputs.push({
        accountId: entry.accountId,
        format: fmt,
        socialNetwork: entry.socialNetwork,
        accountName: entry.name,
        audienceId: entry.audienceId,
        language: entry.language,
        publishMode: entry.publishMode,
      });
    }
  }
  return {
    version: 1,
    capturedAt: (params.now ?? new Date()).toISOString(),
    planId: params.planId,
    postTypeId: params.postTypeId,
    postTypeName: params.postTypeName,
    mediaPresets: params.mediaPresets ?? [],
    requiredOutputs,
    chunkVersions: params.chunkVersions ?? [],
  };
}

export function exclusionsOf(publication: Pick<PublicationModel, "postExclusions">): PostExclusionRecord[] {
  const raw = publication.postExclusions;
  const list = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => ({
      accountId: String(item.accountId ?? ""),
      format: normalizeFormat(item.format),
      reason: String(item.reason ?? ""),
      authorUserId: Number(item.authorUserId ?? 0),
      createdAt: String(item.createdAt ?? ""),
      active: Boolean(item.active),
      restoredAt: item.restoredAt ? String(item.restoredAt) : null,
      restoredByUserId: item.restoredByUserId != null ? Number(item.restoredByUserId) : null,
    }))
    .filter((x) => !!x.accountId);
}

function requiredOutputsOf(publication: Pick<PublicationModel, "planSnapshot" | "formatPlan">, variants: Array<Pick<PostVariantModel, "accountId" | "format" | "status">>): RequiredOutput[] {
  const snap = jsonObject(publication.planSnapshot);
  if (Array.isArray(snap.requiredOutputs) && snap.requiredOutputs.length) {
    return (snap.requiredOutputs as Array<Record<string, unknown>>)
      .filter((r) => typeof r.accountId === "string" && isVariantFormat(r.format))
      .map((r) => ({
        accountId: String(r.accountId),
        format: normalizeFormat(r.format),
        socialNetwork: typeof r.socialNetwork === "string" ? r.socialNetwork : undefined,
        accountName: typeof r.accountName === "string" ? r.accountName : undefined,
        audienceId: typeof r.audienceId === "string" ? r.audienceId : null,
        language: typeof r.language === "string" ? r.language : null,
        publishMode: typeof r.publishMode === "string" ? r.publishMode : undefined,
      }));
  }
  const fp = jsonObject(publication.formatPlan);
  const formats = jsonObject(fp.formats);
  const fromPlan: RequiredOutput[] = [];
  for (const [accountId, list] of Object.entries(formats)) {
    if (!Array.isArray(list)) continue;
    for (const f of list) {
      if (isVariantFormat(f)) fromPlan.push({ accountId, format: f });
    }
  }
  if (fromPlan.length) return fromPlan;
  // Legacy fallback: reconstruct strictly from non-cancelled variants.
  const seen = new Set<string>();
  const out: RequiredOutput[] = [];
  for (const v of variants) {
    if (!v.accountId) continue;
    const f = normalizeFormat(v.format);
    const k = pairKey(String(v.accountId), f);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ accountId: String(v.accountId), format: f });
  }
  return out;
}

export function computePostProgress(
  publication: Pick<PublicationModel, "planSnapshot" | "formatPlan" | "postExclusions" | "editorialBase">,
  variants: Array<Pick<PostVariantModel, "id" | "accountId" | "format" | "status" | "approvedRevisionId" | "errorReason" | "needsHuman">>,
) {
  const required = requiredOutputsOf(publication, variants);
  const allExclusions = exclusionsOf(publication);
  const activeExclusions = allExclusions.filter((e) => e.active);
  const excludedKeys = new Set(activeExclusions.map((e) => pairKey(e.accountId, e.format)));

  const items = required.map((req) => {
    const key = pairKey(req.accountId, req.format);
    const variant = variants.find((v) => String(v.accountId ?? "") === req.accountId && normalizeFormat(v.format) === req.format && v.status !== "cancelled") ?? null;
    const excluded = activeExclusions.find((e) => pairKey(e.accountId, e.format) === key) ?? null;
    const published = variant?.status === "published";
    return {
      ...req,
      variantId: variant ? String(variant.id) : null,
      status: variant ? variant.status : excluded ? "excluded" : "missing",
      published,
      approved: !!variant?.approvedRevisionId,
      needsHuman: Boolean(variant?.needsHuman),
      errorReason: variant?.errorReason ?? null,
      excluded: !!excluded,
      exclusion: excluded,
    };
  });

  const activeRequired = items.filter((i) => !excludedKeys.has(pairKey(i.accountId, i.format)));
  const excludedCount = items.filter((i) => excludedKeys.has(pairKey(i.accountId, i.format))).length;
  const totalRequired = activeRequired.length;
  const doneCount = activeRequired.filter((i) => i.published).length;
  const allExcluded = required.length > 0 && totalRequired === 0;
  const complete = totalRequired > 0 && doneCount === totalRequired;
  const missing = activeRequired.filter((i) => i.status === "missing").map((i) => ({ accountId: i.accountId, format: i.format }));

  const label = allExcluded
    ? "Нет обязательных выходов"
    : complete
      ? excludedCount > 0
        ? `План выполнен · Вышло ${doneCount} из ${totalRequired} · Исключено ${excludedCount}`
        : `План выполнен · Вышло ${doneCount} из ${totalRequired}`
      : excludedCount > 0
        ? `Вышло ${doneCount} из ${totalRequired} · Исключено ${excludedCount}`
        : `Вышло ${doneCount} из ${totalRequired}`;

  return {
    totalRequired,
    doneCount,
    remainingCount: Math.max(0, totalRequired - doneCount),
    excludedCount,
    allExcluded,
    complete,
    label,
    missing,
    items,
    exclusionHistory: allExclusions,
    editorialBase: publication.editorialBase ?? null,
  };
}

export async function excludePostOutput(
  publication: PublicationModel,
  input: { accountId: string; format: VariantFormat; reason: string },
  actor: UserActor,
  now = new Date(),
): Promise<PostExclusionRecord[]> {
  const reason = (input.reason ?? "").trim();
  if (!reason) throw validation("Укажите причину исключения.", { field: "reason" });
  if (!isVariantFormat(input.format)) throw validation("Неверный формат.", { field: "format" });
  const history = exclusionsOf(publication);
  const existing = history.find((e) => e.active && e.accountId === input.accountId && e.format === input.format);
  if (existing) return history; // idempotent: never double-counts
  const next: PostExclusionRecord[] = [
    ...history,
    {
      accountId: input.accountId,
      format: input.format,
      reason,
      authorUserId: actor.userId,
      createdAt: now.toISOString(),
      active: true,
      restoredAt: null,
      restoredByUserId: null,
    },
  ];
  await publication.update({ postExclusions: next as unknown as Array<Record<string, unknown>> });
  return next;
}

export async function restorePostOutput(
  publication: PublicationModel,
  input: { accountId: string; format: VariantFormat },
  actor: UserActor,
  now = new Date(),
): Promise<PostExclusionRecord[]> {
  const history = exclusionsOf(publication);
  let changed = false;
  const next = history.map((e) => {
    if (e.active && e.accountId === input.accountId && e.format === input.format) {
      changed = true;
      return { ...e, active: false, restoredAt: now.toISOString(), restoredByUserId: actor.userId };
    }
    return e;
  });
  if (changed) {
    await publication.update({ postExclusions: next as unknown as Array<Record<string, unknown>> });
  }
  return next;
}

export async function saveEditorialBase(
  publication: PublicationModel,
  input: { language?: string | null; title?: string | null; content: string; mediaIds?: string[]; note?: string | null; approved?: boolean },
  actor: UserActor,
  now = new Date(),
): Promise<EditorialBase> {
  if (typeof input.content !== "string" || !input.content.trim()) {
    throw validation("Текст основы не может быть пустым.", { field: "content" });
  }
  const base: EditorialBase = {
    language: input.language ? String(input.language) : null,
    title: input.title ? String(input.title).trim() : null,
    content: input.content,
    mediaIds: Array.isArray(input.mediaIds) ? input.mediaIds.map(String) : [],
    note: input.note ? String(input.note).trim() : null,
    approved: input.approved === true,
    updatedAt: now.toISOString(),
    updatedByUserId: actor.userId,
  };
  await publication.update({ editorialBase: base as unknown as Record<string, unknown> });
  return base;
}
