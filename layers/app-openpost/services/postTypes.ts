import { isId, parseId } from "../models/ids.js";
import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import type { ContentPlanModel } from "../models/ContentPlan.js";
import { PostTypeModel } from "../models/PostType.js";
import { formatFor, formatsOf, isVariantFormat } from "./formats.js";
import type { VariantFormat } from "../models/enums.js";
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
 * Post types («Типы постов»): named platform sets of a project, shared by GraphQL (UI) and MCP
 * (agent). A content plan bound to a type publishes to the type's platforms minus the plan's
 * exclusions, so editing the type changes every plan that uses it.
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

export type PostTypeFields = Partial<{
  name: string;
  description: string | null;
  accountIds: string[];
  excludedAccountIds: string[];
  selectionMode: SelectionMode;
  audienceRules: AudienceRule[];
  networkFormats: Record<string, VariantFormat[]>;
  mediaPresets: MediaPreset[];
  isDefault: boolean;
}>;

/** Validates a create/update input; `undefined` fields are left as they are. */
export function postTypeFields(input: Record<string, unknown> = {}): PostTypeFields {
  const out: PostTypeFields = {};
  const name = text(input.name, "name", 255);
  if (name !== undefined) {
    if (!name?.trim()) throw invalid("name is required", { field: "name" });
    out.name = name.trim();
  }
  const description = text(input.description, "description");
  if (description !== undefined) out.description = description?.trim() || null;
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

export async function findPostType(projectId: string, postTypeId: string, field = "postTypeId"): Promise<PostTypeModel> {
  const row = await PostTypeModel.findOne({ where: { id: postTypeId, projectId } });
  if (!row) throw invalid(`Post type ${postTypeId} is not in this project`, { field });
  return row;
}

function storedIds(value: unknown): string[] {
  const arr = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(arr) ? arr.filter(isId) : [];
}

export const postTypeAccountIds = (row: PostTypeModel): string[] => storedIds(row.accountIds);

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
  const formats = Object.fromEntries(accounts.map((account) => {
    const id = String(account.id);
    const allowed = formatsOf(account.socialNetwork);
    const configured = [...new Set([primary[id], ...(type.variantFormats?.[id] ?? [])])]
      .filter((format): format is VariantFormat => format != null && allowed.includes(format));
    return [id, configured.length ? configured : [allowed[0]]];
  }));
  return { postTypeId: String(type.id), name: type.name, formats };
}

async function postTypeFormats(
  projectId: string,
  accountIds: string[],
  input: unknown,
): Promise<Record<string, VariantFormat[]>> {
  const field = "variantFormats";
  if (typeof input !== "object" || !input || Array.isArray(input)) throw invalid("variantFormats must be an object", { field });
  const accounts = await AccountModel.findAll({ where: { projectId, id: { [Op.in]: accountIds } }, attributes: ["id", "socialNetwork"] });
  const byId = new Map(accounts.map((account) => [String(account.id), account.socialNetwork]));
  const entries: Array<[string, VariantFormat[]]> = [];
  for (const [id, formats] of Object.entries(input)) {
    const network = byId.get(id);
    if (!network) throw invalid("The account must belong to the post type", { field, accountId: id });
    if (!Array.isArray(formats) || !formats.every(isVariantFormat)) throw invalid("Expected a list of formats for the account", { field, accountId: id });
    const valid = [...new Set(formats.map((format) => formatFor(network, format, field)))];
    if (valid.length) entries.push([id, valid]);
  }
  return Object.fromEntries(entries);
}

export async function createPostType(projectId: string, input: Record<string, unknown>): Promise<PostTypeModel> {
  const fields = postTypeFields(input);
  if (!fields.name) throw invalid("name is required", { field: "name" });
  await assertAccountsInProject(projectId, fields.accountIds);
  await assertAccountsInProject(projectId, fields.excludedAccountIds, "excludedAccountIds");
  const audienceRules = input.audienceRules !== undefined ? await validateAudienceRules(projectId, input.audienceRules) : [];
  const networkFormats = input.networkFormats !== undefined ? validateNetworkFormats(input.networkFormats) : {};
  const isFirst = (await PostTypeModel.count({ where: { projectId } })) === 0;
  const variantFormats = await postTypeFormats(projectId, fields.accountIds ?? [], input.variantFormats ?? {});
  const row = await PostTypeModel.create({
    accountIds: [], ...fields, audienceRules, networkFormats, variantFormats, isDefault: fields.isDefault ?? isFirst, projectId,
  } as never);
  if (row.isDefault) await clearOtherDefaults(row);
  return row;
}

export async function updatePostType(row: PostTypeModel, input: Record<string, unknown>): Promise<PostTypeModel> {
  const projectId = String(row.projectId);
  const fields = postTypeFields(input);
  await assertAccountsInProject(projectId, fields.accountIds);
  await assertAccountsInProject(projectId, fields.excludedAccountIds, "excludedAccountIds");
  const accountIds = fields.accountIds ?? postTypeAccountIds(row);
  const audienceRules = input.audienceRules !== undefined ? await validateAudienceRules(projectId, input.audienceRules) : undefined;
  const networkFormats = input.networkFormats !== undefined ? validateNetworkFormats(input.networkFormats) : undefined;
  const variantFormats = input.variantFormats != null
    ? await postTypeFormats(projectId, accountIds, input.variantFormats)
    : Object.fromEntries(Object.entries(row.variantFormats ?? {}).filter(([id]) => accountIds.includes(id)));
  await row.update({
    ...fields,
    ...(audienceRules !== undefined ? { audienceRules } : {}),
    ...(networkFormats !== undefined ? { networkFormats } : {}),
    variantFormats,
  });
  if (fields.isDefault) await clearOtherDefaults(row);
  return row;
}

async function clearOtherDefaults(row: PostTypeModel): Promise<void> {
  await PostTypeModel.update({ isDefault: false }, { where: { projectId: row.projectId, id: { [Op.ne]: row.id }, isDefault: true } });
}

/** Unified A2 resolver for a plan (handles both legacy explicit lists and dynamic audience rules). */
export async function resolvePlanSelection(
  plan: Pick<ContentPlanModel, "projectId" | "postTypeId" | "accountIds" | "excludedAccountIds" | "prototypeAccountId" | "variantFormats"> &
    Partial<Pick<ContentPlanModel, "selectionMode" | "audienceRules" | "networkFormats" | "mediaPresets">>,
): Promise<AudienceSelectionResult> {
  const { accounts, audienceNames } = await loadProjectRoutingAccounts(String(plan.projectId));
  const type = plan.postTypeId
    ? await PostTypeModel.findOne({ where: { id: plan.postTypeId, projectId: plan.projectId } })
    : null;
  const planPrimary: Record<string, VariantFormat[]> = {};
  for (const [id, fmt] of Object.entries(plan.variantFormats ?? {})) {
    if (isVariantFormat(fmt)) planPrimary[id] = [fmt];
  }
  return resolveAudienceSelection({
    accounts,
    audienceNames,
    baseType: type
      ? {
          mode: normalizeSelectionMode(type.selectionMode),
          accountIds: postTypeAccountIds(type),
          rules: normalizeAudienceRules(type.audienceRules),
          excludedAccountIds: storedIds(type.excludedAccountIds),
          networkFormats: normalizeNetworkFormats(type.networkFormats),
          variantFormats: type.variantFormats ?? {},
          mediaPresets: normalizeMediaPresets(type.mediaPresets),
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

/** The plan's target account ids, in order: from its post type when bound, else its own list / rules. */
export async function planAccountIds(
  plan: Pick<ContentPlanModel, "projectId" | "postTypeId" | "accountIds" | "excludedAccountIds"> &
    Partial<Pick<ContentPlanModel, "selectionMode" | "audienceRules" | "networkFormats" | "mediaPresets" | "prototypeAccountId" | "variantFormats">>,
): Promise<string[]> {
  const planMode = normalizeSelectionMode(plan.selectionMode);
  const type = plan.postTypeId != null
    ? await PostTypeModel.findOne({ where: { id: plan.postTypeId, projectId: plan.projectId } })
    : null;
  const typeMode = type ? normalizeSelectionMode(type.selectionMode) : "accounts";
  if (planMode === "rules" || typeMode === "rules") {
    const resolved = await resolvePlanSelection({ ...plan, prototypeAccountId: plan.prototypeAccountId ?? null, variantFormats: plan.variantFormats ?? {} });
    return resolved.included.map((a) => a.accountId);
  }
  if (!type) return storedIds(plan.accountIds);
  const excluded = new Set([...storedIds(type.excludedAccountIds), ...storedIds(plan.excludedAccountIds)]);
  return postTypeAccountIds(type).filter((id) => !excluded.has(id));
}

/** What the agent gets in a task payload. */
export function postTypeSnapshot(row: PostTypeModel) {
  return { id: String(row.id), name: row.name, description: row.description ?? null };
}

export function postTypeDTO(row: PostTypeModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    description: row.description ?? null,
    accountIds: postTypeAccountIds(row),
    excludedAccountIds: storedIds(row.excludedAccountIds),
    selectionMode: normalizeSelectionMode(row.selectionMode),
    audienceRules: normalizeAudienceRules(row.audienceRules),
    networkFormats: normalizeNetworkFormats(row.networkFormats),
    variantFormats: row.variantFormats ?? {},
    mediaPresets: normalizeMediaPresets(row.mediaPresets),
    isDefault: Boolean(row.isDefault),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export type PostTypeDTO = ReturnType<typeof postTypeDTO>;
