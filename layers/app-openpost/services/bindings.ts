import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { AudienceModel } from "../models/Audience.js";
import { ChunkModel } from "../models/Chunk.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { RubricModel } from "../models/Rubric.js";
import { isId } from "../models/ids.js";
import type { VariantFormat } from "../models/enums.js";
import { bindingsOf, hasAnyBinding, matchBindings, type ChunkBindings } from "./chunks.js";
import { formatLabel, formatsOf, variantFormatsOf } from "./formats.js";
import { topicAccountIds } from "./topics.js";
import { WorkflowError } from "./workflow/contracts.js";
import { jsonArray, jsonObject } from "./workflow/dto.js";

/**
 * A1: Read-only bindings audit ("Проверка привязок" / "Где используется") and
 * "Сейчас / После изменения" change simulator. Never writes rows, creates tasks, or alters dates.
 */

export type BindingIssueLevel = "error" | "warning";
export type BindingEntityKind = "account" | "audience" | "postType" | "plan" | "chunk" | "publication";

export interface BindingIssue {
  level: BindingIssueLevel;
  kind:
    | "empty_selection"
    | "unavailable_prototype"
    | "disabled_in_list"
    | "stale_exclusion"
    | "unsupported_format"
    | "unused_format_setting"
    | "account_without_audience"
    | "missing_chunk_target";
  entityKind: BindingEntityKind;
  entityId: string;
  title: string;
  detail: string;
}

export interface AccountRef {
  id: string;
  name: string;
  socialNetwork: string;
  category: string;
  audienceId: string | null;
  audienceName: string | null;
  language: string | null;
  isActive: boolean;
  publishMode: string;
  formats: VariantFormat[];
  reason: string;
}

export interface PlanResolved {
  id: string;
  name: string;
  isActive: boolean;
  brief: string;
  postTypeId: string | null;
  postTypeName: string | null;
  topicId: string | null;
  topicName: string | null;
  prototypeAccountId: string | null;
  prototypeOk: boolean;
  prototypeReason: string | null;
  accounts: AccountRef[];
  excludedAccounts: AccountRef[];
  disabledInList: AccountRef[];
  staleExcludedAccountIds: string[];
  chunkMatches: Array<{ id: string; name: string; kind: string; required: boolean; source: "manual" | "auto"; forAccountIds: string[] | null }>;
  openTaskCount: number;
  scheduledVariantCount: number;
  historyVariantCount: number;
  issues: BindingIssue[];
}

export interface BindingsChangeInput {
  kind: "account" | "postType" | "topic" | "plan" | "chunk";
  id: string;
  patch?: Record<string, unknown>;
}

const ACTIVE_VARIANT_STATUSES = new Set(["draft", "generating", "pending_review", "changes_requested", "approved", "publishing", "scheduled"]);
const OPEN_TASK_STATUSES = new Set(["pending", "claimed"]);

function storedIds(value: unknown): string[] {
  return jsonArray(value).filter(isId);
}

function variantFormatsMap(value: unknown): Record<string, VariantFormat[]> {
  const obj = jsonObject(value);
  const out: Record<string, VariantFormat[]> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v)) out[k] = v.filter((x): x is VariantFormat => typeof x === "string");
  }
  return out;
}

interface Snapshot {
  audiences: AudienceModel[];
  accounts: AccountModel[];
  postTypes: RubricModel[];
  plans: ContentPlanModel[];
  chunks: ChunkModel[];
  topics: RubricModel[];
  openTasks: AgentTaskModel[];
  publications: PublicationModel[];
  variants: PostVariantModel[];
}

async function loadSnapshot(projectId: string): Promise<Snapshot> {
  const [audiences, accounts, plans, chunks, topics, openTasks, publications] = await Promise.all([
    AudienceModel.findAll({ where: { projectId }, order: [["name", "ASC"], ["id", "ASC"]] }),
    AccountModel.findAll({ where: { projectId }, order: [["name", "ASC"], ["id", "ASC"]] }),
    ContentPlanModel.findAll({ where: { projectId }, order: [["name", "ASC"], ["id", "ASC"]] }),
    ChunkModel.findAll({ where: { projectId }, order: [["name", "ASC"], ["id", "ASC"]] }),
    RubricModel.findAll({ where: { projectId }, order: [["name", "ASC"], ["id", "ASC"]] }),
    AgentTaskModel.findAll({ where: { projectId, status: { [Op.in]: [...OPEN_TASK_STATUSES] } }, order: [["id", "DESC"]] }),
    PublicationModel.findAll({ where: { projectId }, order: [["createdAt", "DESC"], ["id", "DESC"]], limit: 100 }),
  ]);
  const pubIds = publications.map((p) => p.id);
  const variants = pubIds.length
    ? await PostVariantModel.findAll({ where: { publicationId: { [Op.in]: pubIds } }, order: [["id", "ASC"]] })
    : [];
  return { audiences, accounts, postTypes: topics, plans, chunks, topics, openTasks, publications, variants };
}

function accountState(
  a: AccountModel,
  override?: { audienceId?: string | null; language?: string | null; category?: string; socialNetwork?: string; isActive?: boolean },
) {
  return {
    id: String(a.id),
    name: a.name,
    socialNetwork: override?.socialNetwork ?? a.socialNetwork,
    category: override?.category ?? a.category,
    audienceId: override && "audienceId" in override ? (override.audienceId ?? null) : (a.audienceId ?? null),
    language: override && "language" in override ? (override.language ?? null) : (a.language ?? null),
    isActive: override?.isActive ?? Boolean(a.isActive),
    publishMode: a.publishMode,
  };
}

function resolvePlanFromSnapshot(
  plan: ContentPlanModel,
  snap: Snapshot,
  overrides: {
    accounts?: Map<string, ReturnType<typeof accountState>>;
    postType?: { id: string; accountIds: string[]; variantFormats: Record<string, VariantFormat[]> };
    plan?: {
      postTypeId?: string | null;
      accountIds?: string[];
      excludedAccountIds?: string[];
      prototypeAccountId?: string | null;
      variantFormats?: Record<string, string>;
      chunkIds?: string[];
    };
  } = {},
): PlanResolved {
  const audienceById = new Map(snap.audiences.map((a) => [String(a.id), a]));
  const topicById = new Map(snap.topics.map((t) => [String(t.id), t]));
  const postTypeById = new Map(snap.postTypes.map((pt) => [String(pt.id), pt]));
  const accMap =
    overrides.accounts ?? new Map(snap.accounts.map((a) => [String(a.id), accountState(a)]));

  const explicitPostTypeId =
    overrides.plan && "postTypeId" in overrides.plan ? (overrides.plan.postTypeId ?? null) : (plan.postTypeId ?? null);
  const effectiveTopicId =
    overrides.plan && "topicId" in overrides.plan
      ? ((overrides.plan as { topicId?: string | null }).topicId ?? explicitPostTypeId)
      : overrides.plan && "postTypeId" in overrides.plan
        ? (overrides.plan.postTypeId ?? plan.topicId ?? null)
        : (plan.topicId ?? explicitPostTypeId);
  const rawTopic = effectiveTopicId ? postTypeById.get(effectiveTopicId) ?? null : null;
  const rawTopicAccounts =
    overrides.postType && overrides.postType.id === effectiveTopicId
      ? overrides.postType.accountIds
      : rawTopic
        ? topicAccountIds(rawTopic)
        : [];
  const inheritsFromTopic =
    rawTopic != null &&
    (rawTopicAccounts.length > 0 || (explicitPostTypeId != null && String(explicitPostTypeId) === String(rawTopic.id)));
  const postTypeId = inheritsFromTopic ? String(rawTopic!.id) : null;
  const rawType = inheritsFromTopic ? rawTopic : null;
  const typeAccountIds = inheritsFromTopic ? rawTopicAccounts : [];
  const typeVariantFormats =
    overrides.postType && overrides.postType.id === postTypeId
      ? overrides.postType.variantFormats
      : rawType
        ? variantFormatsMap(rawType.variantFormats)
        : {};

  const planAccountList =
    overrides.plan && "accountIds" in overrides.plan && overrides.plan.accountIds
      ? overrides.plan.accountIds
      : storedIds(plan.accountIds);
  const excludedIds =
    overrides.plan && "excludedAccountIds" in overrides.plan && overrides.plan.excludedAccountIds
      ? overrides.plan.excludedAccountIds
      : storedIds(plan.excludedAccountIds);
  const excludedSet = new Set(excludedIds);
  const useTopicList = postTypeId != null && (typeAccountIds.length > 0 || planAccountList.length === 0);
  const sourceIds = useTopicList ? typeAccountIds : planAccountList;
  const sourceSet = new Set(sourceIds);
  const planPrimaryFormats =
    overrides.plan && "variantFormats" in overrides.plan && overrides.plan.variantFormats
      ? variantFormatsOf(overrides.plan.variantFormats)
      : variantFormatsOf(plan.variantFormats);
  const manualChunkIds =
    overrides.plan && "chunkIds" in overrides.plan && overrides.plan.chunkIds
      ? overrides.plan.chunkIds
      : storedIds(plan.chunkIds);

  const toRef = (accountId: string, reason: string): AccountRef | null => {
    const a = accMap.get(accountId);
    if (!a) return null;
    const allowed = formatsOf(a.socialNetwork);
    const configured = [...new Set([planPrimaryFormats[accountId], ...(typeVariantFormats[accountId] ?? [])])]
      .filter((f): f is VariantFormat => f != null && allowed.includes(f));
    return {
      id: a.id,
      name: a.name,
      socialNetwork: a.socialNetwork,
      category: a.category,
      audienceId: a.audienceId,
      audienceName: a.audienceId ? audienceById.get(a.audienceId)?.name ?? null : null,
      language: a.language,
      isActive: a.isActive,
      publishMode: a.publishMode,
      formats: configured.length ? configured : [allowed[0]],
      reason,
    };
  };

  const accounts: AccountRef[] = [];
  const excludedAccounts: AccountRef[] = [];
  const disabledInList: AccountRef[] = [];
  const issues: BindingIssue[] = [];

  for (const id of sourceIds) {
    const a = accMap.get(id);
    if (!a) continue;
    if (excludedSet.has(id)) {
      const ref = toRef(id, "Исключён в плане");
      if (ref) excludedAccounts.push(ref);
      continue;
    }
    if (!a.isActive) {
      const ref = toRef(id, postTypeId ? `Выключен (в типе «${rawType?.name ?? postTypeId}»)` : "Выключен (в списке плана)");
      if (ref) disabledInList.push(ref);
      issues.push({
        level: "warning",
        kind: "disabled_in_list",
        entityKind: "plan",
        entityId: String(plan.id),
        title: `План «${plan.name}»: выключенная площадка «${a.name}»`,
        detail: postTypeId
          ? `Аккаунт включён в тип «${rawType?.name ?? postTypeId}», но сейчас отключён.`
          : "Аккаунт указан в списке плана, но сейчас отключён.",
      });
      continue;
    }
    const reason = postTypeId ? `Из типа «${rawType?.name ?? postTypeId}»` : "Личный список плана";
    const ref = toRef(id, reason);
    if (ref) accounts.push(ref);
    const chosen = planPrimaryFormats[id];
    if (chosen && !formatsOf(a.socialNetwork).includes(chosen)) {
      issues.push({
        level: "error",
        kind: "unsupported_format",
        entityKind: "plan",
        entityId: String(plan.id),
        title: `План «${plan.name}»: формат «${formatLabel(a.socialNetwork, chosen)}» не поддерживается`,
        detail: `Площадка «${a.name}» (${a.socialNetwork}) не поддерживает выбранный формат ${chosen}.`,
      });
    }
  }

  const staleExcludedAccountIds = postTypeId ? excludedIds.filter((id) => !sourceSet.has(id)) : [];
  for (const id of staleExcludedAccountIds) {
    const a = accMap.get(id);
    issues.push({
      level: "warning",
      kind: "stale_exclusion",
      entityKind: "plan",
      entityId: String(plan.id),
      title: `План «${plan.name}»: устаревшее исключение`,
      detail: `Аккаунт «${a?.name ?? id}» исключён в плане, но уже отсутствует в типе «${rawType?.name ?? postTypeId}».`,
    });
  }

  for (const [id, fmt] of Object.entries(planPrimaryFormats)) {
    if (!sourceSet.has(id) || excludedSet.has(id) || !accMap.get(id)?.isActive) {
      const a = accMap.get(id);
      issues.push({
        level: "warning",
        kind: "unused_format_setting",
        entityKind: "plan",
        entityId: String(plan.id),
        title: `План «${plan.name}»: лишняя настройка формата (${fmt})`,
        detail: `Для аккаунта «${a?.name ?? id}» задан формат, но он не входит в активный состав плана.`,
      });
    }
  }

  if (plan.isActive && accounts.length === 0) {
    issues.push({
      level: "error",
      kind: "empty_selection",
      entityKind: "plan",
      entityId: String(plan.id),
      title: `План «${plan.name}»: пустой состав`,
      detail: "Нет ни одной активной площадки для следующего запуска.",
    });
  }

  const prototypeAccountId =
    overrides.plan && "prototypeAccountId" in overrides.plan
      ? (overrides.plan.prototypeAccountId ?? null)
      : (plan.prototypeAccountId ?? null);
  let prototypeOk = true;
  let prototypeReason: string | null = null;
  if (prototypeAccountId) {
    const proto = accMap.get(prototypeAccountId);
    if (!proto) {
      prototypeOk = false;
      prototypeReason = "Основа удалена";
    } else if (!proto.isActive) {
      prototypeOk = false;
      prototypeReason = `Основа «${proto.name}» отключена`;
    } else if (!accounts.some((a) => a.id === prototypeAccountId)) {
      prototypeOk = false;
      prototypeReason = `Основа «${proto.name}» не входит в состав плана`;
    }
    if (!prototypeOk) {
      issues.push({
        level: "error",
        kind: "unavailable_prototype",
        entityKind: "plan",
        entityId: String(plan.id),
        title: `План «${plan.name}»: основа недоступна`,
        detail: prototypeReason!,
      });
    }
  }

  const chunkTarget = {
    topicId: plan.topicId ? String(plan.topicId) : null,
    postTypeId,
    accounts: accounts.map((a) => ({
      id: a.id,
      socialNetwork: a.socialNetwork,
      audienceId: a.audienceId,
      format: a.formats[0] ?? null,
    })),
  };
  const manualSet = new Set(manualChunkIds);
  const chunkMatches: PlanResolved["chunkMatches"] = [];
  for (const ch of snap.chunks) {
    if (!ch.isActive) continue;
    const chId = String(ch.id);
    if (manualSet.has(chId)) {
      chunkMatches.push({ id: chId, name: ch.name, kind: ch.kind, required: Boolean(ch.required), source: "manual", forAccountIds: null });
      continue;
    }
    if (!ch.auto) continue;
    const matched = matchBindings(bindingsOf(ch.bindings), chunkTarget);
    if (matched) {
      chunkMatches.push({ id: chId, name: ch.name, kind: ch.kind, required: Boolean(ch.required), source: "auto", forAccountIds: matched.forAccountIds });
    }
  }

  const planTasks = snap.openTasks.filter((t) => String(t.planId ?? "") === String(plan.id));
  const planPubIds = new Set(snap.publications.filter((p) => String(p.planId ?? "") === String(plan.id)).map((p) => String(p.id)));
  const planVariants = snap.variants.filter((v) => planPubIds.has(String(v.publicationId)));
  const scheduledVariantCount = planVariants.filter((v) => v.status === "scheduled").length;
  const historyVariantCount = planVariants.filter((v) => !ACTIVE_VARIANT_STATUSES.has(v.status)).length;

  return {
    id: String(plan.id),
    name: plan.name,
    isActive: Boolean(plan.isActive),
    brief: plan.brief,
    postTypeId,
    postTypeName: rawType?.name ?? null,
    topicId: plan.topicId ? String(plan.topicId) : null,
    topicName: plan.topicId ? topicById.get(String(plan.topicId))?.name ?? null : null,
    prototypeAccountId,
    prototypeOk,
    prototypeReason,
    accounts,
    excludedAccounts,
    disabledInList,
    staleExcludedAccountIds,
    chunkMatches,
    openTaskCount: planTasks.length,
    scheduledVariantCount,
    historyVariantCount,
    issues,
  };
}

export async function buildBindingsReport(projectId: string) {
  const snap = await loadSnapshot(projectId);
  const audienceById = new Map(snap.audiences.map((a) => [String(a.id), a]));
  const accountById = new Map(snap.accounts.map((a) => [String(a.id), a]));
  const planById = new Map(snap.plans.map((p) => [String(p.id), p]));
  const postTypeById = new Map(snap.postTypes.map((pt) => [String(pt.id), pt]));

  const plans = snap.plans.map((p) => resolvePlanFromSnapshot(p, snap));
  const issues: BindingIssue[] = plans.flatMap((p) => p.issues);

  for (const a of snap.accounts) {
    if (a.isActive && !a.audienceId) {
      issues.push({
        level: "warning",
        kind: "account_without_audience",
        entityKind: "account",
        entityId: String(a.id),
        title: `Площадка «${a.name}» без аудитории`,
        detail: "У активной площадки не назначена аудитория, поэтому язык не определён.",
      });
    }
  }

  const postTypes = snap.postTypes.map((pt) => {
    const ptId = String(pt.id);
    const ids = topicAccountIds(pt);
    const formats = variantFormatsMap(pt.variantFormats);
    const typeIssues: BindingIssue[] = [];
    const accounts = ids.map((id) => {
      const a = accountById.get(id);
      if (!a) return null;
      const entryFormats = formats[id] ?? [];
      for (const fmt of entryFormats) {
        if (!formatsOf(a.socialNetwork).includes(fmt)) {
          typeIssues.push({
            level: "error",
            kind: "unsupported_format",
            entityKind: "postType",
            entityId: ptId,
            title: `Тип «${pt.name}»: неподдерживаемый формат ${fmt}`,
            detail: `Площадка «${a.name}» (${a.socialNetwork}) не поддерживает формат ${fmt}.`,
          });
        }
      }
      if (!a.isActive) {
        typeIssues.push({
          level: "warning",
          kind: "disabled_in_list",
          entityKind: "postType",
          entityId: ptId,
          title: `Тип «${pt.name}»: выключенная площадка «${a.name}»`,
          detail: "Аккаунт остаётся в списке типа, но выключен.",
        });
      }
      return {
        id: String(a.id),
        name: a.name,
        socialNetwork: a.socialNetwork,
        category: a.category,
        audienceId: a.audienceId ?? null,
        audienceName: a.audienceId ? audienceById.get(String(a.audienceId))?.name ?? null : null,
        language: a.language ?? null,
        isActive: Boolean(a.isActive),
        formats: entryFormats,
      };
    }).filter((x): x is NonNullable<typeof x> => x !== null);

    for (const id of Object.keys(formats)) {
      if (!ids.includes(id)) {
        typeIssues.push({
          level: "warning",
          kind: "unused_format_setting",
          entityKind: "postType",
          entityId: ptId,
          title: `Тип «${pt.name}»: лишняя настройка формата`,
          detail: `Для «${accountById.get(id)?.name ?? id}» заданы форматы, хотя аккаунта нет в списке типа.`,
        });
      }
    }
    issues.push(...typeIssues);
    const linkedPlans = plans.filter((p) => p.postTypeId === ptId).map((p) => ({
      id: p.id, name: p.name, isActive: p.isActive, accountCount: p.accounts.length, accounts: p.accounts,
    }));
    return {
      id: ptId,
      name: pt.name,
      description: pt.prompt ?? null,
      isDefault: Boolean(pt.isDefault),
      enabledCount: accounts.filter((a) => a.isActive).length,
      totalCount: accounts.length,
      accounts,
      plans: linkedPlans,
      issues: typeIssues,
    };
  });

  const chunks = snap.chunks.map((ch) => {
    const bindings = bindingsOf(ch.bindings);
    const activeAccountsBound = bindings.accountIds.filter((id) => accountById.get(id)?.isActive);
    if (ch.isActive && ch.auto && bindings.accountIds.length > 0 && activeAccountsBound.length === 0) {
      issues.push({
        level: "warning",
        kind: "missing_chunk_target",
        entityKind: "chunk",
        entityId: String(ch.id),
        title: `Чанк «${ch.name}»: все привязанные площадки выключены`,
        detail: "Ни одна из указанных в привязке площадок сейчас не активна.",
      });
    }
    const planRefs = plans.filter((p) => p.chunkMatches.some((m) => m.id === String(ch.id))).map((p) => ({ id: p.id, name: p.name }));
    return {
      id: String(ch.id),
      name: ch.name,
      kind: ch.kind,
      required: Boolean(ch.required),
      auto: Boolean(ch.auto),
      isActive: Boolean(ch.isActive),
      restricted: hasAnyBinding(bindings),
      bindings,
      planRefs,
    };
  });

  const audiences = snap.audiences.map((aud) => {
    const audId = String(aud.id);
    const audAccounts = snap.accounts.filter((a) => String(a.audienceId ?? "") === audId);
    const audAccountIds = new Set(audAccounts.map((a) => String(a.id)));
    const linkedPostTypes = postTypes.filter((pt) => pt.accounts.some((a) => audAccountIds.has(a.id))).map((pt) => ({ id: pt.id, name: pt.name }));
    const linkedPlans = plans.filter((p) => p.accounts.some((a) => a.audienceId === audId)).map((p) => ({ id: p.id, name: p.name }));
    const linkedChunks = chunks.filter((c) => c.bindings.audienceIds.includes(audId)).map((c) => ({ id: c.id, name: c.name }));
    const openTasks = snap.openTasks.filter((t) => jsonArray(t.accountIds).some((id) => audAccountIds.has(id))).map((t) => ({ id: String(t.id), title: t.title, type: t.type }));
    const audVariants = snap.variants.filter((v) => v.accountId != null && audAccountIds.has(String(v.accountId)));
    return {
      id: audId,
      name: aud.name,
      language: aud.language ?? null,
      description: aud.description ?? null,
      accounts: audAccounts.map((a) => ({ id: String(a.id), name: a.name, socialNetwork: a.socialNetwork, category: a.category, isActive: Boolean(a.isActive) })),
      postTypes: linkedPostTypes,
      plans: linkedPlans,
      chunks: linkedChunks,
      openTasks,
      scheduledVariantCount: audVariants.filter((v) => v.status === "scheduled").length,
      historyVariantCount: audVariants.filter((v) => !ACTIVE_VARIANT_STATUSES.has(v.status)).length,
    };
  });

  const publications = snap.publications.slice(0, 40).map((pub) => {
    const pubId = String(pub.id);
    const plan = pub.planId ? planById.get(String(pub.planId)) ?? null : null;
    const formatPlan = jsonObject(pub.formatPlan);
    const postTypeId = typeof formatPlan.postTypeId === "string" ? formatPlan.postTypeId : (pub.rubricId ?? plan?.topicId ?? plan?.postTypeId ?? null);
    const postType = postTypeId ? postTypeById.get(String(postTypeId)) ?? null : null;
    const resolvedPlan = plan ? plans.find((p) => p.id === String(plan.id)) ?? null : null;
    const pubVariants = snap.variants.filter((v) => String(v.publicationId) === pubId).map((v) => {
      const a = v.accountId ? accountById.get(String(v.accountId)) ?? null : null;
      const planMatch = a && resolvedPlan?.accounts.find((x) => x.id === String(a.id));
      const rule = planMatch
        ? planMatch.reason
        : postType && a && topicAccountIds(postType).includes(String(a.id))
          ? `Из типа «${postType.name}»`
          : plan
            ? `Добавлен вручную (план «${plan.name}»)`
            : "Создан вручную";
      return {
        id: String(v.id),
        status: v.status,
        format: v.format,
        accountId: a ? String(a.id) : null,
        accountName: a?.name ?? null,
        socialNetwork: a?.socialNetwork ?? null,
        category: a?.category ?? null,
        audienceName: a?.audienceId ? audienceById.get(String(a.audienceId))?.name ?? null : null,
        language: a?.language ?? null,
        scope: ACTIVE_VARIANT_STATUSES.has(v.status) ? "current" : "history",
        rule,
      };
    });
    return {
      id: pubId,
      name: pub.name,
      planId: plan ? String(plan.id) : null,
      planName: plan?.name ?? null,
      postTypeId: postType ? String(postType.id) : null,
      postTypeName: postType?.name ?? null,
      createdAt: pub.createdAt ? new Date(pub.createdAt).toISOString() : null,
      variants: pubVariants,
    };
  });

  return {
    summary: {
      accountsTotal: snap.accounts.length,
      accountsActive: snap.accounts.filter((a) => a.isActive).length,
      accountsWithoutAudience: snap.accounts.filter((a) => a.isActive && !a.audienceId).length,
      audiencesTotal: snap.audiences.length,
      postTypesTotal: snap.postTypes.length,
      plansTotal: snap.plans.length,
      plansActive: snap.plans.filter((p) => p.isActive).length,
      chunksActive: snap.chunks.filter((c) => c.isActive).length,
      errors: issues.filter((i) => i.level === "error").length,
      warnings: issues.filter((i) => i.level === "warning").length,
    },
    audiences,
    postTypes,
    plans,
    chunks,
    publications,
    issues,
  };
}

export async function entityUsage(projectId: string, kind: "account" | "audience" | "postType" | "topic" | "chunk", entityId: string) {
  const snap = await loadSnapshot(projectId);
  const resolvedPlans = snap.plans.map((p) => resolvePlanFromSnapshot(p, snap));
  const warnings: string[] = [];
  const suggestions: string[] = [];

  if (kind === "account") {
    const account = snap.accounts.find((a) => String(a.id) === entityId);
    if (!account) throw new WorkflowError("NOT_FOUND", "Account not found");
    const plans = resolvedPlans.filter((p) =>
      p.accounts.some((a) => a.id === entityId) || p.disabledInList.some((a) => a.id === entityId) || p.prototypeAccountId === entityId,
    );
    const postTypes = snap.postTypes.filter((pt) => topicAccountIds(pt).includes(entityId));
    const chunks = snap.chunks.filter((ch) => bindingsOf(ch.bindings).accountIds.includes(entityId));
    const openTasks = snap.openTasks.filter((t) => jsonArray(t.accountIds).includes(entityId));
    const variants = snap.variants.filter((v) => String(v.accountId ?? "") === entityId);
    const scheduled = variants.filter((v) => v.status === "scheduled");
    const active = variants.filter((v) => ACTIVE_VARIANT_STATUSES.has(v.status));
    const history = variants.filter((v) => !ACTIVE_VARIANT_STATUSES.has(v.status));
    if (plans.some((p) => p.prototypeAccountId === entityId)) warnings.push("Аккаунт выбран основой в одном или нескольких планах.");
    if (chunks.some((c) => bindingsOf(c.bindings).accountIds.length === 1 && c.auto)) {
      warnings.push("У одного из чанков это единственная привязка по аккаунту — не удаляйте её автоматически.");
    }
    if (scheduled.length) warnings.push(`Есть запланированные выходы (${scheduled.length}): сначала подтвердите снятие или отмените.`);
    suggestions.push("Заменить ссылку в типах/планах", "Отключить вместо удаления (isActive=false)", "Отменить изменение");
    return {
      kind, id: entityId, name: account.name,
      futureRuns: {
        plans: plans.map((p) => ({ id: p.id, name: p.name, isPrototype: p.prototypeAccountId === entityId })),
        postTypes: postTypes.map((pt) => ({ id: String(pt.id), name: pt.name })),
        chunks: chunks.map((c) => ({ id: String(c.id), name: c.name })),
      },
      currentWork: {
        openTasks: openTasks.map((t) => ({ id: String(t.id), title: t.title, type: t.type, status: t.status })),
        scheduledVariants: scheduled.map((v) => ({ id: String(v.id), publicationId: String(v.publicationId), format: v.format })),
        activeVariantCount: active.length,
      },
      history: { variantCount: history.length },
      warnings,
      suggestions,
    };
  }

  if (kind === "audience") {
    const audience = snap.audiences.find((a) => String(a.id) === entityId);
    if (!audience) throw new WorkflowError("NOT_FOUND", "Audience not found");
    const accs = snap.accounts.filter((a) => String(a.audienceId ?? "") === entityId);
    const accIds = new Set(accs.map((a) => String(a.id)));
    const postTypes = snap.postTypes.filter((pt) => topicAccountIds(pt).some((id) => accIds.has(id)));
    const plans = resolvedPlans.filter((p) => p.accounts.some((a) => a.audienceId === entityId));
    const chunks = snap.chunks.filter((ch) => bindingsOf(ch.bindings).audienceIds.includes(entityId));
    const openTasks = snap.openTasks.filter((t) => jsonArray(t.accountIds).some((id) => accIds.has(id)));
    const variants = snap.variants.filter((v) => v.accountId != null && accIds.has(String(v.accountId)));
    if (accs.length) warnings.push(`При удалении ${accs.length} площадок останутся без аудитории и языка.`);
    if (chunks.some((c) => bindingsOf(c.bindings).audienceIds.length === 1 && c.auto)) {
      warnings.push("Есть чанк, ограниченный только этой аудиторией — привязка не должна удаляться автоматически.");
    }
    suggestions.push("Перенести площадки в другую аудиторию", "Сохранить архив", "Отменить изменение");
    return {
      kind, id: entityId, name: audience.name,
      futureRuns: {
        accounts: accs.map((a) => ({ id: String(a.id), name: a.name, socialNetwork: a.socialNetwork, isActive: Boolean(a.isActive) })),
        postTypes: postTypes.map((pt) => ({ id: String(pt.id), name: pt.name })),
        plans: plans.map((p) => ({ id: p.id, name: p.name })),
        chunks: chunks.map((c) => ({ id: String(c.id), name: c.name })),
      },
      currentWork: {
        openTasks: openTasks.map((t) => ({ id: String(t.id), title: t.title, type: t.type, status: t.status })),
        scheduledVariants: variants.filter((v) => v.status === "scheduled").map((v) => ({ id: String(v.id), publicationId: String(v.publicationId), format: v.format })),
        activeVariantCount: variants.filter((v) => ACTIVE_VARIANT_STATUSES.has(v.status)).length,
      },
      history: { variantCount: variants.filter((v) => !ACTIVE_VARIANT_STATUSES.has(v.status)).length },
      warnings,
      suggestions,
    };
  }

  if (kind === "postType" || kind === "topic") {
    const pt = snap.postTypes.find((x) => String(x.id) === entityId);
    if (!pt) throw new WorkflowError("NOT_FOUND", "Topic / post type not found");
    const plans = resolvedPlans.filter((p) => p.postTypeId === entityId || p.topicId === entityId);
    const chunks = snap.chunks.filter((ch) => {
      const b = bindingsOf(ch.bindings);
      return b.topicIds.includes(entityId) || b.postTypeIds.includes(entityId);
    });
    const planIds = new Set(plans.map((p) => p.id));
    const openTasks = snap.openTasks.filter((t) => planIds.has(String(t.planId ?? "")));
    const pubIds = new Set(snap.publications.filter((p) => planIds.has(String(p.planId ?? ""))).map((p) => String(p.id)));
    const variants = snap.variants.filter((v) => pubIds.has(String(v.publicationId)));
    suggestions.push("Сравнить изменение типа на всех планах", "Отвязать планы перед удалением", "Отменить изменение");
    return {
      kind, id: entityId, name: pt.name,
      futureRuns: {
        plans: plans.map((p) => ({ id: p.id, name: p.name, isActive: p.isActive })),
        chunks: chunks.map((c) => ({ id: String(c.id), name: c.name })),
      },
      currentWork: {
        openTasks: openTasks.map((t) => ({ id: String(t.id), title: t.title, type: t.type, status: t.status })),
        scheduledVariants: variants.filter((v) => v.status === "scheduled").map((v) => ({ id: String(v.id), publicationId: String(v.publicationId), format: v.format })),
        activeVariantCount: variants.filter((v) => ACTIVE_VARIANT_STATUSES.has(v.status)).length,
      },
      history: { variantCount: variants.filter((v) => !ACTIVE_VARIANT_STATUSES.has(v.status)).length },
      warnings,
      suggestions,
    };
  }

  const chunk = snap.chunks.find((c) => String(c.id) === entityId);
  if (!chunk) throw new WorkflowError("NOT_FOUND", "Chunk not found");
  const bindings = bindingsOf(chunk.bindings);
  const plans = resolvedPlans.filter((p) => p.chunkMatches.some((m) => m.id === entityId));
  const openTasks = snap.openTasks.filter((t) =>
    Array.isArray(jsonObject(t.payload).chunks) && jsonObject(t.payload).chunks instanceof Array
      ? (jsonObject(t.payload).chunks as Array<{ chunkId?: string }>).some((c) => c?.chunkId === entityId)
      : false,
  );
  if (chunk.auto && hasAnyBinding(bindings)) {
    warnings.push("Если убрать последнюю привязку, чанк станет общим для всего проекта. Вместо этого отключите чанк или подтвердите явно.");
  }
  suggestions.push("Отключить чанк (isActive=false)", "Заменить привязку вместо удаления", "Отменить изменение");
  return {
    kind, id: entityId, name: chunk.name,
    futureRuns: {
      plans: plans.map((p) => ({ id: p.id, name: p.name, isActive: p.isActive })),
      bindings,
    },
    currentWork: {
      openTasks: openTasks.map((t) => ({ id: String(t.id), title: t.title, type: t.type, status: t.status })),
      scheduledVariants: [],
      activeVariantCount: 0,
    },
    history: { variantCount: 0 },
    warnings,
    suggestions,
  };
}

export async function compareBindingsChange(projectId: string, input: BindingsChangeInput) {
  const snap = await loadSnapshot(projectId);
  const patch = input.patch ?? {};
  const accountsMap = new Map(snap.accounts.map((a) => [String(a.id), accountState(a)]));
  const warnings: string[] = [];

  let overridePostType: { id: string; accountIds: string[]; variantFormats: Record<string, VariantFormat[]> } | undefined;
  let overridePlan: {
    id: string;
    patch: {
      postTypeId?: string | null;
      accountIds?: string[];
      excludedAccountIds?: string[];
      prototypeAccountId?: string | null;
      variantFormats?: Record<string, string>;
      chunkIds?: string[];
    };
  } | undefined;

  if (input.kind === "account") {
    const target = snap.accounts.find((a) => String(a.id) === input.id);
    if (!target) throw new WorkflowError("NOT_FOUND", "Account not found");
    const audienceId = "audienceId" in patch ? (patch.audienceId ? String(patch.audienceId) : null) : (target.audienceId ?? null);
    const audience = audienceId ? snap.audiences.find((a) => String(a.id) === audienceId) : null;
    accountsMap.set(
      String(target.id),
      accountState(target, {
        audienceId,
        language: audienceId ? (audience?.language ?? null) : null,
        category: typeof patch.category === "string" ? patch.category : undefined,
        socialNetwork: typeof patch.socialNetwork === "string" ? patch.socialNetwork : undefined,
        isActive: typeof patch.isActive === "boolean" ? patch.isActive : undefined,
      }),
    );
    if (patch.isActive === false) warnings.push(`Отключение «${target.name}» остановит ожидающую отправку и уберёт его из будущих запусков.`);
  } else if (input.kind === "postType" || input.kind === "topic") {
    const pt = snap.postTypes.find((x) => String(x.id) === input.id);
    if (!pt) throw new WorkflowError("NOT_FOUND", "Topic / post type not found");
    overridePostType = {
      id: String(pt.id),
      accountIds: Array.isArray(patch.accountIds) ? patch.accountIds.filter(isId) : topicAccountIds(pt),
      variantFormats: patch.variantFormats ? variantFormatsMap(patch.variantFormats) : variantFormatsMap(pt.variantFormats),
    };
  } else if (input.kind === "plan") {
    const plan = snap.plans.find((p) => String(p.id) === input.id);
    if (!plan) throw new WorkflowError("NOT_FOUND", "Plan not found");
    overridePlan = {
      id: String(plan.id),
      patch: {
        ...("postTypeId" in patch ? { postTypeId: patch.postTypeId ? String(patch.postTypeId) : null } : {}),
        ...(Array.isArray(patch.accountIds) ? { accountIds: patch.accountIds.filter(isId) } : {}),
        ...(Array.isArray(patch.excludedAccountIds) ? { excludedAccountIds: patch.excludedAccountIds.filter(isId) } : {}),
        ...("prototypeAccountId" in patch ? { prototypeAccountId: patch.prototypeAccountId ? String(patch.prototypeAccountId) : null } : {}),
        ...(patch.variantFormats && typeof patch.variantFormats === "object" ? { variantFormats: patch.variantFormats as Record<string, string> } : {}),
        ...(Array.isArray(patch.chunkIds) ? { chunkIds: patch.chunkIds.filter(isId) } : {}),
      },
    };
  } else if (input.kind === "chunk") {
    const chunk = snap.chunks.find((c) => String(c.id) === input.id);
    if (!chunk) throw new WorkflowError("NOT_FOUND", "Chunk not found");
    const nextBindings = bindingsOf(patch.bindings ?? chunk.bindings) as ChunkBindings;
    if (chunk.auto && hasAnyBinding(bindingsOf(chunk.bindings)) && !hasAnyBinding(nextBindings)) {
      warnings.push("Удаление последней привязки сделает ограниченный чанк общим для всего проекта.");
    }
    return { kind: "chunk", id: input.id, plans: [], warnings, readOnly: true };
  }

  const plans = snap.plans.map((p) => {
    const before = resolvePlanFromSnapshot(p, snap);
    const after = resolvePlanFromSnapshot(p, snap, {
      accounts: accountsMap,
      postType: overridePostType,
      plan: overridePlan?.id === String(p.id) ? overridePlan.patch : undefined,
    });
    const beforeIds = new Map(before.accounts.map((a) => [a.id, a]));
    const afterIds = new Map(after.accounts.map((a) => [a.id, a]));
    const added = after.accounts.filter((a) => !beforeIds.has(a.id));
    const removed = before.accounts.filter((a) => !afterIds.has(a.id));
    const formatChanges = after.accounts
      .filter((a) => beforeIds.has(a.id) && beforeIds.get(a.id)!.formats.join(",") !== a.formats.join(","))
      .map((a) => ({ accountId: a.id, name: a.name, before: beforeIds.get(a.id)!.formats, after: a.formats }));
    const beforeChunks = new Set(before.chunkMatches.map((c) => c.id));
    const afterChunks = new Set(after.chunkMatches.map((c) => c.id));
    const addedChunks = after.chunkMatches.filter((c) => !beforeChunks.has(c.id));
    const removedChunks = before.chunkMatches.filter((c) => !afterChunks.has(c.id));
    const prototypeChanged = before.prototypeAccountId !== after.prototypeAccountId || before.prototypeOk !== after.prototypeOk;
    const changed =
      added.length > 0 ||
      removed.length > 0 ||
      formatChanges.length > 0 ||
      addedChunks.length > 0 ||
      removedChunks.length > 0 ||
      prototypeChanged;
    return {
      id: before.id,
      name: before.name,
      changed,
      beforeCount: before.accounts.length,
      afterCount: after.accounts.length,
      beforeAccounts: before.accounts,
      afterAccounts: after.accounts,
      added,
      removed,
      formatChanges,
      prototypeChange: prototypeChanged
        ? {
            before: before.prototypeAccountId,
            after: after.prototypeAccountId,
            afterOk: after.prototypeOk,
            reason: after.prototypeReason,
          }
        : null,
      chunkChanges: { added: addedChunks, removed: removedChunks },
      afterIssues: after.issues,
    };
  });

  const relevant = input.kind === "postType" || input.kind === "topic"
    ? plans.filter((p) => {
        const raw = snap.plans.find((x) => String(x.id) === p.id);
        return raw?.postTypeId === input.id || raw?.topicId === input.id || p.changed;
      })
    : plans.filter((p) => p.changed);

  return {
    kind: input.kind,
    id: input.id,
    plans: relevant,
    warnings,
    readOnly: true,
  };
}
