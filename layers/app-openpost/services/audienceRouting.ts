import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AudienceModel } from "../models/Audience.js";
import {
  ACCOUNT_CATEGORIES,
  SOCIAL_NETWORKS,
  VARIANT_FORMATS,
  type AccountCategory,
  type SocialNetwork,
  type VariantFormat,
} from "../models/enums.js";
import { isId, parseId } from "../models/ids.js";
import { formatsOf, isVariantFormat, normalizeFormat } from "./formats.js";
import { WorkflowError } from "./workflow/contracts.js";

/**
 * A2: Unified audience routing resolver for post types, content plans, one-off tasks and previews.
 *
 * Rules semantics:
 * - Multiple rule rows are UNIONed (OR across rows).
 * - Inside a single row, every non-empty filter (audienceIds, categories, networks) must match (AND).
 * - Inside a single filter, any matching value succeeds (OR).
 * - An empty rule list NEVER expands to the whole project.
 * - Plan rules narrow a post type's result. Exclusions and isActive=false always win.
 * - Duplicates are collapsed by account.id; outputs are counted by (accountId, format).
 * - If a network has multiple formats (e.g. YouTube short/video) and none is explicitly chosen via
 *   account override or networkFormats, the account goes into `needsDecision` ("Нужен формат").
 */

export type SelectionMode = "accounts" | "rules";
export type MediaPreset = "text" | "image" | "video";

export const SELECTION_MODES: readonly SelectionMode[] = ["accounts", "rules"];
export const MEDIA_PRESETS: readonly MediaPreset[] = ["text", "image", "video"];

export interface AudienceRule {
  audienceIds?: string[];
  categories?: AccountCategory[];
  networks?: SocialNetwork[];
}

export interface RoutingAccount {
  id: string;
  name: string;
  socialNetwork: string;
  category: string;
  audienceId: string | null;
  language: string | null;
  isActive: boolean;
  publishMode: string;
}

export interface RoutingConfig {
  mode: SelectionMode;
  accountIds?: string[];
  rules?: AudienceRule[];
  excludedAccountIds?: string[];
  networkFormats?: Record<string, VariantFormat[]>;
  variantFormats?: Record<string, VariantFormat[]>;
  prototypeAccountId?: string | null;
  mediaPresets?: MediaPreset[];
}

export interface ResolvedAccountEntry {
  accountId: string;
  name: string;
  socialNetwork: string;
  category: string;
  audienceId: string | null;
  audienceName: string | null;
  language: string | null;
  publishMode: string;
  formats: VariantFormat[];
  reason: string;
}

export interface AudienceSelectionResult {
  included: ResolvedAccountEntry[];
  excluded: ResolvedAccountEntry[];
  needsDecision: Array<ResolvedAccountEntry & { issue: string }>;
  manualOnly: boolean;
  outputCount: number;
  prototypeAccountId: string | null;
  prototypeOk: boolean;
  prototypeReason: string | null;
  warnings: string[];
}

const invalid = (message: string, details: Record<string, unknown> = {}) => new WorkflowError("VALIDATION", message, details);

export function normalizeSelectionMode(value: unknown): SelectionMode {
  return value === "rules" ? "rules" : "accounts";
}

export function normalizeAudienceRules(value: unknown): AudienceRule[] {
  const raw = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row))
    .map((row) => ({
      audienceIds: Array.isArray(row.audienceIds) ? [...new Set(row.audienceIds.filter(isId))] : [],
      categories: Array.isArray(row.categories)
        ? [...new Set(row.categories.filter((c): c is AccountCategory => ACCOUNT_CATEGORIES.includes(c as AccountCategory)))]
        : [],
      networks: Array.isArray(row.networks)
        ? [...new Set(row.networks.filter((n): n is SocialNetwork => SOCIAL_NETWORKS.includes(n as SocialNetwork)))]
        : [],
    }))
    .filter((r) => (r.audienceIds?.length ?? 0) + (r.categories?.length ?? 0) + (r.networks?.length ?? 0) > 0);
}

export function normalizeNetworkFormats(value: unknown): Record<string, VariantFormat[]> {
  const raw = typeof value === "string" ? JSON.parse(value) : value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, VariantFormat[]> = {};
  for (const [network, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!SOCIAL_NETWORKS.includes(network as SocialNetwork) || !Array.isArray(list)) continue;
    const allowed = formatsOf(network);
    const valid = [...new Set(list.filter((f): f is VariantFormat => isVariantFormat(f) && allowed.includes(f)))];
    if (valid.length) out[network] = valid;
  }
  return out;
}

export function normalizeMediaPresets(value: unknown): MediaPreset[] {
  const raw = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x): x is MediaPreset => MEDIA_PRESETS.includes(x as MediaPreset)))];
}

export async function validateAudienceRules(projectId: string, value: unknown): Promise<AudienceRule[]> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid("audienceRules must be a list", { field: "audienceRules" });
  const rules: AudienceRule[] = [];
  const audienceIds = new Set<string>();
  for (const [idx, raw] of value.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid(`audienceRules[${idx}] must be an object`, { field: "audienceRules" });
    const row = raw as Record<string, unknown>;
    const auds = Array.isArray(row.audienceIds)
      ? row.audienceIds.map((v) => {
          const parsed = parseId(v);
          if (!parsed) throw invalid("audienceIds must contain valid UUIDs", { field: "audienceRules" });
          audienceIds.add(parsed);
          return parsed;
        })
      : [];
    const cats = Array.isArray(row.categories)
      ? row.categories.map((v) => {
          if (!ACCOUNT_CATEGORIES.includes(v as AccountCategory)) throw invalid(`Unknown category: ${String(v)}`, { field: "audienceRules" });
          return v as AccountCategory;
        })
      : [];
    const nets = Array.isArray(row.networks)
      ? row.networks.map((v) => {
          if (!SOCIAL_NETWORKS.includes(v as SocialNetwork)) throw invalid(`Unknown network: ${String(v)}`, { field: "audienceRules" });
          return v as SocialNetwork;
        })
      : [];
    if (!auds.length && !cats.length && !nets.length) continue;
    rules.push({ audienceIds: [...new Set(auds)], categories: [...new Set(cats)], networks: [...new Set(nets)] });
  }
  if (audienceIds.size) {
    const found = await AudienceModel.count({ where: { id: { [Op.in]: [...audienceIds] }, projectId } });
    if (found !== audienceIds.size) throw invalid("Some audiences do not belong to this project", { field: "audienceRules" });
  }
  return rules;
}

export function validateNetworkFormats(value: unknown): Record<string, VariantFormat[]> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw invalid("networkFormats must be an object", { field: "networkFormats" });
  const out: Record<string, VariantFormat[]> = {};
  for (const [network, list] of Object.entries(value as Record<string, unknown>)) {
    if (!SOCIAL_NETWORKS.includes(network as SocialNetwork)) throw invalid(`Unknown network: ${network}`, { field: "networkFormats" });
    if (!Array.isArray(list)) throw invalid(`networkFormats.${network} must be a list`, { field: "networkFormats" });
    const allowed = formatsOf(network);
    for (const fmt of list) {
      if (!VARIANT_FORMATS.includes(fmt as VariantFormat) || !allowed.includes(fmt as VariantFormat)) {
        throw invalid(`${network} does not support format ${String(fmt)}`, { field: "networkFormats", network, format: fmt });
      }
    }
    const valid = [...new Set(list as VariantFormat[])];
    if (valid.length) out[network] = valid;
  }
  return out;
}

function ruleMatches(rule: AudienceRule, account: RoutingAccount): boolean {
  const hasAud = (rule.audienceIds?.length ?? 0) > 0;
  const hasCat = (rule.categories?.length ?? 0) > 0;
  const hasNet = (rule.networks?.length ?? 0) > 0;
  if (!hasAud && !hasCat && !hasNet) return false;
  if (hasAud && (!account.audienceId || !rule.audienceIds!.includes(account.audienceId))) return false;
  if (hasCat && !rule.categories!.includes(account.category as AccountCategory)) return false;
  if (hasNet && !rule.networks!.includes(account.socialNetwork as SocialNetwork)) return false;
  return true;
}

function matchRules(rules: AudienceRule[], account: RoutingAccount): { matched: boolean; reason: string } {
  if (!rules.length) return { matched: false, reason: "Правила отбора пусты" };
  for (let i = 0; i < rules.length; i++) {
    if (ruleMatches(rules[i], account)) {
      const r = rules[i];
      const parts = [
        r.audienceIds?.length ? `аудитория` : null,
        r.categories?.length ? `категория ${r.categories.join("/")}` : null,
        r.networks?.length ? `сеть ${r.networks.join("/")}` : null,
      ].filter(Boolean);
      return { matched: true, reason: `Правило #${i + 1}: ${parts.join(" + ")}` };
    }
  }
  return { matched: false, reason: "Не подходит под правила отбора" };
}

/** Pure resolver used identically across preview, cron, manual start, quick task, GraphQL and MCP. */
export function resolveAudienceSelection(params: {
  accounts: RoutingAccount[];
  audienceNames?: Map<string, string>;
  baseType?: RoutingConfig | null;
  plan?: RoutingConfig | null;
}): AudienceSelectionResult {
  const audienceNames = params.audienceNames ?? new Map<string, string>();
  const { baseType, plan } = params;
  const warnings: string[] = [];

  const mergedExclusions = new Set<string>([
    ...(baseType?.excludedAccountIds ?? []),
    ...(plan?.excludedAccountIds ?? []),
  ]);
  const networkFormats: Record<string, VariantFormat[]> = {
    ...(baseType?.networkFormats ?? {}),
    ...(plan?.networkFormats ?? {}),
  };
  const variantFormats: Record<string, VariantFormat[]> = {
    ...(baseType?.variantFormats ?? {}),
    ...(plan?.variantFormats ?? {}),
  };
  const mediaPresets = plan?.mediaPresets?.length ? plan.mediaPresets : (baseType?.mediaPresets ?? []);

  const included: ResolvedAccountEntry[] = [];
  const excluded: ResolvedAccountEntry[] = [];
  const needsDecision: Array<ResolvedAccountEntry & { issue: string }> = [];
  const seen = new Set<string>();

  for (const a of params.accounts) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);

    const allowed = formatsOf(a.socialNetwork);
    const individual = (variantFormats[a.id] ?? []).map((f) => normalizeFormat(f)).filter((f) => allowed.includes(f));
    const byNetwork = (networkFormats[a.socialNetwork] ?? []).filter((f) => allowed.includes(f));
    const chosenFormats = [...new Set(individual.length ? individual : byNetwork)];

    const baseEntry: ResolvedAccountEntry = {
      accountId: a.id,
      name: a.name,
      socialNetwork: a.socialNetwork,
      category: a.category,
      audienceId: a.audienceId,
      audienceName: a.audienceId ? (audienceNames.get(a.audienceId) ?? null) : null,
      language: a.language,
      publishMode: a.publishMode,
      formats: chosenFormats.length ? chosenFormats : [allowed[0]],
      reason: "",
    };

    // Determine whether account enters from baseType (if present) and/or plan.
    let eligible = false;
    let reason = "";
    if (baseType) {
      if (baseType.mode === "rules") {
        const res = matchRules(baseType.rules ?? [], a);
        eligible = res.matched;
        reason = eligible ? `Тип (${res.reason})` : `Тип: ${res.reason}`;
      } else {
        eligible = (baseType.accountIds ?? []).includes(a.id);
        reason = eligible ? "Из списка типа" : "Не указан в типе";
      }
      if (!eligible) {
        excluded.push({ ...baseEntry, reason });
        continue;
      }
      // Plan may narrow the type's result (never widen without explicit separate choice).
      if (plan?.mode === "rules") {
        const narrow = matchRules(plan.rules ?? [], a);
        if (!narrow.matched) {
          excluded.push({ ...baseEntry, reason: `Сужено планом: ${narrow.reason}` });
          continue;
        }
        reason = `${reason} · ${narrow.reason}`;
      }
    } else if (plan) {
      if (plan.mode === "rules") {
        const res = matchRules(plan.rules ?? [], a);
        eligible = res.matched;
        reason = res.reason;
      } else {
        eligible = (plan.accountIds ?? []).includes(a.id);
        reason = eligible ? "Личный список плана" : "Не указан в плане";
      }
      if (!eligible) {
        excluded.push({ ...baseEntry, reason });
        continue;
      }
    } else {
      excluded.push({ ...baseEntry, reason: "Нет правил отбора" });
      continue;
    }

    if (mergedExclusions.has(a.id)) {
      excluded.push({ ...baseEntry, reason: baseType?.excludedAccountIds?.includes(a.id) ? "Постоянное исключение типа" : "Исключён в плане" });
      continue;
    }
    if (!a.isActive) {
      excluded.push({ ...baseEntry, reason: "Площадка отключена" });
      continue;
    }

    // Check format ambiguity for rule-based selections on multi-format video networks (e.g. YouTube).
    const isRuleMode = baseType?.mode === "rules" || plan?.mode === "rules";
    if (isRuleMode && !chosenFormats.length && a.socialNetwork === "youtube") {
      needsDecision.push({
        ...baseEntry,
        formats: [],
        reason,
        issue: "Нужен формат: выберите Shorts или Видео для YouTube.",
      });
      continue;
    }
    if (mediaPresets.length && !mediaPresets.includes("video") && chosenFormats.some((f) => f === "short" || f === "video" || f === "video_note")) {
      needsDecision.push({
        ...baseEntry,
        reason,
        issue: "Формат требует видео, но в настройке «К первой проверке» видео не выбрано.",
      });
      continue;
    }

    included.push({ ...baseEntry, reason });
  }

  if (included.length === 0 && needsDecision.length === 0) {
    warnings.push("Отбор пуст: ни одна активная площадка не подошла. Запуск не должен создавать задания.");
  }

  const prototypeAccountId = plan?.prototypeAccountId ?? baseType?.prototypeAccountId ?? null;
  let prototypeOk = true;
  let prototypeReason: string | null = null;
  if (prototypeAccountId) {
    if (!included.some((e) => e.accountId === prototypeAccountId)) {
      prototypeOk = false;
      const inEx = excluded.find((e) => e.accountId === prototypeAccountId);
      prototypeReason = inEx ? `Основа «${inEx.name}» недоступна: ${inEx.reason}` : "Выбранная основа отсутствует в отборе";
      warnings.push(prototypeReason);
    }
  }

  const manualOnly = included.length > 0 && included.every((e) => e.publishMode === "human");
  const outputCount = included.reduce((sum, e) => sum + e.formats.length, 0);
  return { included, excluded, needsDecision, manualOnly, outputCount, prototypeAccountId, prototypeOk, prototypeReason, warnings };
}

export function selectionDiff(previousAccountIds: string[], currentIncluded: ResolvedAccountEntry[]) {
  const prev = new Set(previousAccountIds);
  const curr = new Set(currentIncluded.map((e) => e.accountId));
  return {
    added: currentIncluded.filter((e) => !prev.has(e.accountId)).map((e) => ({ accountId: e.accountId, name: e.name, socialNetwork: e.socialNetwork, reason: e.reason })),
    removed: previousAccountIds.filter((id) => !curr.has(id)),
    unchangedCount: currentIncluded.filter((e) => prev.has(e.accountId)).length,
  };
}

export async function loadProjectRoutingAccounts(projectId: string): Promise<{ accounts: RoutingAccount[]; audienceNames: Map<string, string> }> {
  const [accounts, audiences] = await Promise.all([
    AccountModel.findAll({ where: { projectId }, order: [["name", "ASC"], ["id", "ASC"]] }),
    AudienceModel.findAll({ where: { projectId }, attributes: ["id", "name"] }),
  ]);
  return {
    accounts: accounts.map((a) => ({
      id: String(a.id),
      name: a.name,
      socialNetwork: a.socialNetwork,
      category: a.category,
      audienceId: a.audienceId ? String(a.audienceId) : null,
      language: a.language ?? null,
      isActive: Boolean(a.isActive),
      publishMode: a.publishMode,
    })),
    audienceNames: new Map(audiences.map((a) => [String(a.id), a.name])),
  };
}
