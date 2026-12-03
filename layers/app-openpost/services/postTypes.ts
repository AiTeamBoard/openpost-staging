import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import type { ContentPlanModel } from "../models/ContentPlan.js";
import { PostTypeModel } from "../models/PostType.js";
import { languageInput } from "./accountSettings.js";
import { WorkflowError } from "./workflow/contracts.js";

/**
 * Post types («Типы постов»): named platform sets of a project, shared by GraphQL (UI) and MCP
 * (agent). A content plan bound to a type publishes to the type's platforms minus the plan's
 * exclusions, so editing the type changes every plan that uses it.
 */

const invalid = (message: string, details: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

function idList(value: unknown, field: string): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid(`${field} must be a list`, { field });
  return [
    ...new Set(
      value.map((v) => {
        const n = Number(v);
        if (!Number.isSafeInteger(n) || n <= 0) throw invalid(`${field} must contain positive integers`, { field });
        return n;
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
  language: string | null;
  accountIds: number[];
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
  const language = languageInput(input.language);
  if (language !== undefined) out.language = language;
  const accountIds = idList(input.accountIds, "accountIds");
  if (accountIds !== undefined) out.accountIds = accountIds;
  if (input.isDefault !== undefined && input.isDefault !== null) {
    if (typeof input.isDefault !== "boolean") throw invalid("isDefault must be a boolean", { field: "isDefault" });
    out.isDefault = input.isDefault;
  }
  return out;
}

export async function assertAccountsInProject(projectId: number, accountIds: number[] | undefined, field = "accountIds"): Promise<void> {
  if (!accountIds?.length) return;
  const rows = await AccountModel.findAll({ where: { id: { [Op.in]: accountIds }, projectId }, attributes: ["id"] });
  const found = new Set(rows.map((r) => Number(r.id)));
  const foreign = accountIds.filter((a) => !found.has(a));
  if (foreign.length) throw invalid(`Accounts not in this project: ${foreign.join(", ")}`, { field, accountIds: foreign });
}

export async function findPostType(projectId: number, postTypeId: number, field = "postTypeId"): Promise<PostTypeModel> {
  const row = await PostTypeModel.findOne({ where: { id: postTypeId, projectId } });
  if (!row) throw invalid(`Post type ${postTypeId} is not in this project`, { field });
  return row;
}

function numbers(value: unknown): number[] {
  const arr = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  return Array.isArray(arr) ? arr.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : [];
}

export const postTypeAccountIds = (row: PostTypeModel): number[] => numbers(row.accountIds);

export async function createPostType(projectId: number, input: Record<string, unknown>): Promise<PostTypeModel> {
  const fields = postTypeFields(input);
  if (!fields.name) throw invalid("name is required", { field: "name" });
  await assertAccountsInProject(projectId, fields.accountIds);
  const isFirst = (await PostTypeModel.count({ where: { projectId } })) === 0;
  const row = await PostTypeModel.create({ accountIds: [], ...fields, isDefault: fields.isDefault ?? isFirst, projectId } as never);
  if (row.isDefault) await clearOtherDefaults(row);
  return row;
}

export async function updatePostType(row: PostTypeModel, input: Record<string, unknown>): Promise<PostTypeModel> {
  const fields = postTypeFields(input);
  await assertAccountsInProject(Number(row.projectId), fields.accountIds);
  await row.update(fields);
  if (fields.isDefault) await clearOtherDefaults(row);
  return row;
}

async function clearOtherDefaults(row: PostTypeModel): Promise<void> {
  await PostTypeModel.update({ isDefault: false }, { where: { projectId: row.projectId, id: { [Op.ne]: row.id }, isDefault: true } });
}

/** The plan's target account ids, in order: from its post type when bound, else its own list. */
export async function planAccountIds(
  plan: Pick<ContentPlanModel, "projectId" | "postTypeId" | "accountIds" | "excludedAccountIds">,
): Promise<number[]> {
  if (plan.postTypeId == null) return numbers(plan.accountIds);
  const type = await PostTypeModel.findOne({ where: { id: plan.postTypeId, projectId: plan.projectId } });
  if (!type) return numbers(plan.accountIds);
  const excluded = new Set(numbers(plan.excludedAccountIds));
  return postTypeAccountIds(type).filter((id) => !excluded.has(id));
}

/** What the agent gets in a task payload. */
export function postTypeSnapshot(row: PostTypeModel) {
  return { id: Number(row.id), name: row.name, description: row.description ?? null, language: row.language ?? null };
}

export function postTypeDTO(row: PostTypeModel) {
  return {
    id: Number(row.id),
    projectId: Number(row.projectId),
    name: row.name,
    description: row.description ?? null,
    language: row.language ?? null,
    accountIds: postTypeAccountIds(row),
    isDefault: Boolean(row.isDefault),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export type PostTypeDTO = ReturnType<typeof postTypeDTO>;
