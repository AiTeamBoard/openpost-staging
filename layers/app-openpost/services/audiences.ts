import { parseId } from "../models/ids.js";
import { AccountModel } from "../models/Account.js";
import { AudienceModel } from "../models/Audience.js";
import { languageInput } from "./accountSettings.js";
import { runTx } from "./workflow/WorkflowServiceImpl.js";
import { updateAudienceAccounts } from "./workflow/accountChanges.js";
import { WorkflowError, notFound } from "./workflow/contracts.js";

/**
 * Audiences («Аудитории»): who a group of the project's platforms speaks to, with its language.
 * Shared by GraphQL (UI) and MCP (agent). The only writer of `accounts.language`: an account's
 * language is always its audience's (null without one).
 */

const invalid = (message: string, details: Record<string, unknown>) => new WorkflowError("VALIDATION", message, details);

export type AudienceFields = Partial<{ name: string; description: string | null; language: string | null }>;

function text(value: unknown, field: string, max?: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`${field} must be a string`, { field });
  if (max && value.length > max) throw invalid(`${field} is longer than ${max} characters`, { field });
  return value;
}

/** Validates a create/update input; `undefined` fields are left as they are. */
export function audienceFields(input: Record<string, unknown> = {}): AudienceFields {
  const out: AudienceFields = {};
  const name = text(input.name, "name", 255);
  if (name !== undefined) {
    if (!name?.trim()) throw invalid("name is required", { field: "name" });
    out.name = name.trim();
  }
  const description = text(input.description, "description");
  if (description !== undefined) out.description = description?.trim() || null;
  const language = languageInput(input.language);
  if (language !== undefined) out.language = language;
  return out;
}

export async function createAudience(projectId: string, input: Record<string, unknown>): Promise<AudienceModel> {
  const fields = audienceFields(input);
  if (!fields.name) throw invalid("name is required", { field: "name" });
  return AudienceModel.create({ ...fields, projectId } as never);
}

/** A language change reaches every account of the audience. */
export async function updateAudience(row: AudienceModel, input: Record<string, unknown>): Promise<AudienceModel> {
  const fields = audienceFields(input);
  await runTx(async t => {
    const current = await AudienceModel.findByPk(row.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!current) throw notFound("Audience");
    await current.update(fields, { transaction: t });
    if (fields.language !== undefined) await updateAudienceAccounts(t, current.id, { language: current.language ?? null });
  });
  return row.reload();
}

/** Its accounts are left without an audience (and without a language). */
export async function deleteAudience(row: AudienceModel): Promise<void> {
  await runTx(async t => {
    await AudienceModel.findByPk(row.id, { transaction: t, lock: t.LOCK.UPDATE });
    await updateAudienceAccounts(t, row.id, { audienceId: null, language: null });
    await row.destroy({ transaction: t });
  });
}

/**
 * `audienceId` of an account input → the account fields it sets (`audienceId` + the audience's
 * `language`). undefined = not given; null = no audience. The audience must be in the project.
 */
export async function accountAudienceInput(
  projectId: string,
  value: unknown,
): Promise<{ audienceId: string | null; language: string | null } | undefined> {
  if (value === undefined) return undefined;
  if (value === null || value === "") return { audienceId: null, language: null };
  const id = parseId(value);
  if (!id) throw invalid("audienceId must be an id (uuid)", { field: "audienceId" });
  const audience = await AudienceModel.findOne({ where: { id, projectId } });
  if (!audience) throw notFound("Audience");
  return { audienceId: id, language: audience.language ?? null };
}

/** The language is the audience's: a direct value is refused so the two never disagree. */
export function rejectAccountLanguage(input: Record<string, unknown>): void {
  if (input.language !== undefined) {
    throw invalid("An account's language comes from its audience: set audienceId (or the audience's language) instead", {
      field: "language",
    });
  }
}

export function audienceDTO(row: AudienceModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    description: row.description ?? null,
    language: row.language ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
export type AudienceDTO = ReturnType<typeof audienceDTO>;

/** What the agent gets per account in a task context. */
export function audienceSnapshot(row: AudienceModel | null | undefined) {
  return row ? { id: String(row.id), name: row.name, description: row.description ?? null } : null;
}
