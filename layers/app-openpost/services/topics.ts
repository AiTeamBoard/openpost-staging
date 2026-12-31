import { isId, parseId } from "../models/ids.js";
import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { ContentPlanModel } from "../models/ContentPlan.js";
import { CONTENT_FORMATS, type ContentFormat, type VariantFormat } from "../models/enums.js";
import { RubricModel } from "../models/Rubric.js";
import { formatFor, formatsOf, isVariantFormat } from "./formats.js";
import {
  loadProjectRoutingAccounts,
  normalizeAudienceRules,
  normalizeMediaPresets,
  normalizeNetworkFormats,
  normalizeSelectionMode,
  resolveAudienceSelection,
  validateAudienceRules,
  validateNetworkFormats,
  type AudienceRule,
  type AudienceSelectionResult,
  type MediaPreset,
  type SelectionMode,
} from "./audienceRouting.js";
import { WorkflowError } from "./workflow/contracts.js";

/**
 * Unified topics/rubrics («Темы» / «Рубрики», formerly split across `rubrics` and `post_types`).
 * Shared by GraphQL (UI), MCP (agent) and the scheduler/workflow. A content plan bound to a rubric
 * with platforms or routing rules follows later edits of that rubric (minus the plan's exclusions).
 * Legacy rubrics with empty `accountIds` and `selectionMode = "accounts"` let the plan use its own `accountIds`.
 */

const invalid = (message: string, details: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

function idList(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid(`${field} must be a list`, { field });
  return [
    ...new Set(
      value.map((v) => {
        const id = parseId(v);
        if (!id) throw invalid(`${field} must contain ids (uuid)`, { field });
        return id;
      }),
    ),
  ];
}

function text(value: unknown, field: string, max?: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`${field} must be a string`, { field });
  if (max && value.length > max) throw invalid(`${field} is longer than ${max} characters`, { field });
  return value;
}

function formatList(value: unknown): ContentFormat[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((f) => !CONTENT_FORMATS.includes(f as ContentFormat))) {
    throw invalid(`formats must be a list of: ${CONTENT_FORMATS.join(", ")}`, { field: "formats" });
  }
  return [...new Set(value as ContentFormat[])];
}

export function storedIds(value: unknown): string[] {
  const arr = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(arr) ? arr.filter(isId) : [];
}

function storedStrings(value: unknown): string[] {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function storedVariantFormats(value: unknown): Record<string, VariantFormat[]> {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return {};
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return v as Record<string, VariantFormat[]>;
}

export type TopicFields = Partial<{
  name: string;
  color: string | null;
  prompt: string | null;
  expectedOutput: string | null;
  formats: ContentFormat[];
  accountIds: string[];
  excludedAccountIds: string[];
  selectionMode: SelectionMode;
  audienceRules: AudienceRule[];
  networkFormats: Record<string, VariantFormat[]>;
  mediaPresets: MediaPreset[];
  isDefault: boolean;
}>;

/** Validates a create/update input; `undefined` fields are left untouched. Accepts `description` as alias for `prompt`. */
export function topicFields(input: Record<string, unknown> = {}): TopicFields {
  const out: TopicFields = {};
  const name = text(input.name, "name", 255);
  if (name !== undefined) {
    if (!name?.trim()) throw invalid("name is required", { field: "name" });
    out.name = name.trim();
  }
  const color = text(input.color, "color", 24);
  if (color !== undefined) out.color = color?.trim() || null;

  const hasPrompt = Object.prototype.hasOwnProperty.call(input, "prompt") && input.prompt !== undefined;
  const rawPrompt = hasPrompt ? text(input.prompt, "prompt") : text(input.description, "description");
  if (rawPrompt !== undefined) out.prompt = rawPrompt?.trim() || null;

  const expectedOutput = text(input.expectedOutput, "expectedOutput");
  if (expectedOutput !== undefined) out.expectedOutput = expectedOutput?.trim() || null;

  const formats = formatList(input.formats);
  if (formats !== undefined) out.formats = formats;

  const accountIds = idList(input.accountIds, "accountIds");
  if (accountIds !== undefined) out.accountIds = accountIds;

  const excludedAccountIds = idList(input.excludedAccountIds, "excludedAccountIds");
  if (excludedAccountIds !== undefined) out.excludedAccountIds = excludedAccountIds;

  if (input.selectionMode !== undefined && input.selectionMode !== null) {
    out.selectionMode = normalizeSelectionMode(input.selectionMode);
  }
  if (input.mediaPresets !== undefined && input.mediaPresets !== null) {
    out.mediaPresets = normalizeMediaPresets(input.mediaPresets);
  }
  if (input.isDefault !== undefined && input.isDefault !== null) {
    if (typeof input.isDefault !== "boolean") throw invalid("isDefault must be a boolean", { field: "isDefault" });
    out.isDefault = input.isDefault;
  }
  return out;
}

export async function assertAccountsInProject(projectId: string, accountIds: string[] | undefined, field = "accountIds"): Promise<void> {
  if (!accountIds?.length) return;
  const rows = await AccountModel.findAll({ where: { id: { [Op.in]: accountIds }, projectId }, attributes: ["id"] });
  const found = new Set(rows.map((r) => String(r.id)));
  const foreign = accountIds.filter((a) => !found.has(a));
  if (foreign.length) throw invalid(`Accounts not in this project: ${foreign.join(", ")}`, { field, accountIds: foreign });
}

export async function findTopic(projectId: string, topicId: string, field = "topicId"): Promise<RubricModel> {
  const row = await RubricModel.findOne({ where: { id: topicId, projectId } });
  if (!row) throw invalid(`Topic ${topicId} is not in this project`, { field });
  return row;
}

export const topicAccountIds = (row: Pick<RubricModel, "accountIds">): string[] => storedIds(row.accountIds);

export interface PostFormatPlan {
  postTypeId: string;
  name: string;
  /** First format is the one to make with the initial generation task. */
  formats: Record<string, VariantFormat[]>;
}

export function postFormatPlan(
  type: { id: string; name: string; variantFormats?: Record<string, VariantFormat[]> },
  accounts: Array<Pick<AccountModel, "id" | "socialNetwork">>,
  primary: Record<string, VariantFormat | null | undefined>,
): PostFormatPlan {
  const formats = Object.fromEntries(
    accounts.map((account) => {
      const id = String(account.id);
      const allowed = formatsOf(account.socialNetwork);
      const configured = [...new Set([primary[id], ...(type.variantFormats?.[id] ?? [])])].filter(
        (format): format is VariantFormat => format != null && allowed.includes(format),
      );
      return [id, configured.length ? configured : [allowed[0]]];
    }),
  );
  return { postTypeId: String(type.id), name: type.name, formats };
}

async function validateTopicVariantFormats(
  projectId: string,
  accountIds: string[],
  input: unknown,
): Promise<Record<string, VariantFormat[]>> {
  const field = "variantFormats";
  if (typeof input !== "object" || !input || Array.isArray(input)) throw invalid("variantFormats must be an object", { field });
  const accounts = accountIds.length
    ? await AccountModel.findAll({ where: { projectId, id: { [Op.in]: accountIds } }, attributes: ["id", "socialNetwork"] })
    : [];
  const byId = new Map(accounts.map((account) => [String(account.id), account.socialNetwork]));
  const entries: Array<[string, VariantFormat[]]> = [];
  for (const [id, formats] of Object.entries(input)) {
    const network = byId.get(id);
    if (!network) throw invalid("The account must belong to the topic", { field, accountId: id });
    if (!Array.isArray(formats) || !formats.every(isVariantFormat)) {
      throw invalid("Expected a list of formats for the account", { field, accountId: id });
    }
    const valid = [...new Set(formats.map((format) => formatFor(network, format, field)))];
    if (valid.length) entries.push([id, valid]);
  }
  return Object.fromEntries(entries);
}

async function clearOtherDefaults(row: RubricModel): Promise<void> {
  await RubricModel.update({ isDefault: false }, { where: { projectId: row.projectId, id: { [Op.ne]: row.id }, isDefault: true } });
}

export async function createTopic(
  projectId: string,
  input: Record<string, unknown>,
  opts: { defaultIfFirst?: boolean } = {},
): Promise<RubricModel> {
  const fields = topicFields(input);
  if (!fields.name) throw invalid("name is required", { field: "name" });
  await assertAccountsInProject(projectId, fields.accountIds);
  await assertAccountsInProject(projectId, fields.excludedAccountIds, "excludedAccountIds");
  const audienceRules = input.audienceRules !== undefined ? await validateAudienceRules(projectId, input.audienceRules) : [];
  const networkFormats = input.networkFormats !== undefined ? validateNetworkFormats(input.networkFormats) : {};
  const isFirst = opts.defaultIfFirst ? (await RubricModel.count({ where: { projectId } })) === 0 : false;
  const variantFormats = input.variantFormats !== undefined && input.variantFormats !== null
    ? await validateTopicVariantFormats(projectId, fields.accountIds ?? [], input.variantFormats)
    : {};
  const row = await RubricModel.create({
    formats: [],
    accountIds: [],
    ...fields,
    audienceRules,
    networkFormats,
    variantFormats,
    isDefault: fields.isDefault ?? isFirst,
    projectId,
  } as never);
  if (row.isDefault) await clearOtherDefaults(row);
  return row;
}

export async function updateTopic(row: RubricModel, input: Record<string, unknown>): Promise<RubricModel> {
  const projectId = String(row.projectId);
  const fields = topicFields(input);
  await assertAccountsInProject(projectId, fields.accountIds);
  await assertAccountsInProject(projectId, fields.excludedAccountIds, "excludedAccountIds");
  const accountIds = fields.accountIds ?? topicAccountIds(row);
  const audienceRules = input.audienceRules !== undefined ? await validateAudienceRules(projectId, input.audienceRules) : undefined;
  const networkFormats = input.networkFormats !== undefined ? validateNetworkFormats(input.networkFormats) : undefined;
  const currentVF = storedVariantFormats(row.variantFormats);
  const variantFormats = input.variantFormats != null
    ? await validateTopicVariantFormats(projectId, accountIds, input.variantFormats)
    : Object.fromEntries(Object.entries(currentVF).filter(([id]) => accountIds.includes(id)));
  await row.update({
    ...fields,
    ...(audienceRules !== undefined ? { audienceRules } : {}),
    ...(networkFormats !== undefined ? { networkFormats } : {}),
    variantFormats,
  });
  if (fields.isDefault) await clearOtherDefaults(row);
  return row;
}

/**
 * Deletes a rubric/topic. Plans linked to it keep publishing to their resolved platforms
 * (when they relied on the rubric's account list or rules).
 */
export async function deleteTopic(row: RubricModel): Promise<void> {
  const id = String(row.id);
  const plans = await ContentPlanModel.findAll({
    where: {
      projectId: row.projectId,
      [Op.or]: [{ topicId: id }, { postTypeId: id }],
    },
  });
  const topicAccounts = topicAccountIds(row);
  const topicUsesRules = normalizeSelectionMode(row.selectionMode) === "rules";
  for (const plan of plans) {
    const patch: Record<string, unknown> = {};
    if (String(plan.topicId ?? "") === id) patch.topicId = null;
    if (String(plan.postTypeId ?? "") === id) patch.postTypeId = null;
    if (topicUsesRules || topicAccounts.length > 0 || String(plan.postTypeId ?? "") === id) {
      patch.accountIds = await planAccountIds(plan);
      patch.excludedAccountIds = [];
    }
    if (Object.keys(patch).length) await plan.update(patch);
  }
  await row.destroy();
}

export type PlanTargetRef = Pick<
  ContentPlanModel,
  "projectId" | "topicId" | "postTypeId" | "accountIds" | "excludedAccountIds"
> &
  Partial<Pick<ContentPlanModel, "selectionMode" | "audienceRules" | "networkFormats" | "mediaPresets" | "prototypeAccountId" | "variantFormats">>;

async function loadPlanTopic(plan: Pick<PlanTargetRef, "projectId" | "topicId" | "postTypeId">): Promise<RubricModel | null> {
  const effectiveId = plan.topicId ?? plan.postTypeId ?? null;
  if (!effectiveId) return null;
  return RubricModel.findOne({ where: { id: effectiveId, projectId: plan.projectId } });
}

/** Whether a rubric defines targets that plans inherit (instead of falling back to the plan's own `accountIds`). */
export function topicDefinesTargets(topic: RubricModel | null, legacyPostTypeId?: string | null): boolean {
  if (!topic) return false;
  return (
    normalizeSelectionMode(topic.selectionMode) === "rules" ||
    topicAccountIds(topic).length > 0 ||
    (legacyPostTypeId != null && String(legacyPostTypeId) === String(topic.id))
  );
}

/** Unified A2 resolver for a plan (handles both explicit lists and dynamic audience rules). */
export async function resolvePlanSelection(
  plan: PlanTargetRef,
): Promise<AudienceSelectionResult> {
  const { accounts, audienceNames } = await loadProjectRoutingAccounts(String(plan.projectId));
  const topic = await loadPlanTopic(plan);
  const inherits = topicDefinesTargets(topic, plan.postTypeId) && (normalizeSelectionMode(plan.selectionMode) === "rules" || normalizeSelectionMode(topic?.selectionMode) === "rules" || topicAccountIds(topic!).length > 0 || storedIds(plan.accountIds).length === 0);
  const planPrimary: Record<string, VariantFormat[]> = {};
  for (const [id, fmt] of Object.entries(plan.variantFormats ?? {})) {
    if (isVariantFormat(fmt)) planPrimary[id] = [fmt];
  }
  return resolveAudienceSelection({
    accounts,
    audienceNames,
    baseType: inherits && topic
      ? {
          mode: normalizeSelectionMode(topic.selectionMode),
          accountIds: topicAccountIds(topic),
          rules: normalizeAudienceRules(topic.audienceRules),
          excludedAccountIds: storedIds(topic.excludedAccountIds),
          networkFormats: normalizeNetworkFormats(topic.networkFormats),
          variantFormats: storedVariantFormats(topic.variantFormats),
          mediaPresets: normalizeMediaPresets(topic.mediaPresets),
        }
      : null,
    plan: {
      mode: normalizeSelectionMode(plan.selectionMode),
      accountIds: storedIds(plan.accountIds),
      rules: normalizeAudienceRules(plan.audienceRules),
      excludedAccountIds: storedIds(plan.excludedAccountIds),
      networkFormats: normalizeNetworkFormats(plan.networkFormats),
      variantFormats: planPrimary,
      prototypeAccountId: plan.prototypeAccountId ? String(plan.prototypeAccountId) : null,
      mediaPresets: normalizeMediaPresets(plan.mediaPresets),
    },
  });
}

/** The plan's target account ids, in order: from its rubric when that rubric defines targets/rules, else its own list / rules. */
export async function planAccountIds(plan: PlanTargetRef): Promise<string[]> {
  const planMode = normalizeSelectionMode(plan.selectionMode);
  const topic = await loadPlanTopic(plan);
  const topicMode = topic ? normalizeSelectionMode(topic.selectionMode) : "accounts";
  if (planMode === "rules" || topicMode === "rules") {
    const resolved = await resolvePlanSelection({
      ...plan,
      prototypeAccountId: plan.prototypeAccountId ?? null,
      variantFormats: plan.variantFormats ?? {},
    });
    return resolved.included.map((a) => a.accountId);
  }
  if (!topic || !topicDefinesTargets(topic, plan.postTypeId)) {
    return storedIds(plan.accountIds);
  }
  const typeAccounts = topicAccountIds(topic);
  if (!typeAccounts.length && storedIds(plan.accountIds).length > 0) {
    return storedIds(plan.accountIds);
  }
  const excluded = new Set([...storedIds(topic.excludedAccountIds), ...storedIds(plan.excludedAccountIds)]);
  return typeAccounts.filter((id) => !excluded.has(id));
}

/** Snapshot passed in `agent_tasks.payload.topic` (and compatibility `payload.postType`). */
export function topicSnapshot(row: RubricModel) {
  return {
    id: String(row.id),
    name: row.name,
    description: row.prompt ?? null,
    prompt: row.prompt ?? null,
    expectedOutput: row.expectedOutput ?? null,
    formats: storedStrings(row.formats),
  };
}

/** Legacy snapshot shape for `agent_tasks.payload.postType`. */
export function postTypeSnapshot(row: RubricModel) {
  return { id: String(row.id), name: row.name, description: row.prompt ?? null };
}

export function topicDTO(row: RubricModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    color: row.color ?? null,
    prompt: row.prompt ?? null,
    description: row.prompt ?? null,
    expectedOutput: row.expectedOutput ?? null,
    formats: storedStrings(row.formats),
    accountIds: topicAccountIds(row),
    excludedAccountIds: storedIds(row.excludedAccountIds),
    selectionMode: normalizeSelectionMode(row.selectionMode),
    audienceRules: normalizeAudienceRules(row.audienceRules),
    networkFormats: normalizeNetworkFormats(row.networkFormats),
    variantFormats: storedVariantFormats(row.variantFormats),
    mediaPresets: normalizeMediaPresets(row.mediaPresets),
    isDefault: Boolean(row.isDefault),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export type TopicDTO = ReturnType<typeof topicDTO>;

/** Backwards-compatible `PostType` view over a unified `RubricModel`. */
export function postTypeViewDTO(row: RubricModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    description: row.prompt ?? null,
    accountIds: topicAccountIds(row),
    excludedAccountIds: storedIds(row.excludedAccountIds),
    selectionMode: normalizeSelectionMode(row.selectionMode),
    audienceRules: normalizeAudienceRules(row.audienceRules),
    networkFormats: normalizeNetworkFormats(row.networkFormats),
    variantFormats: storedVariantFormats(row.variantFormats),
    mediaPresets: normalizeMediaPresets(row.mediaPresets),
    isDefault: Boolean(row.isDefault),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export type PostTypeViewDTO = ReturnType<typeof postTypeViewDTO>;
