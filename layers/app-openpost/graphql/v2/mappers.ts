import { readCapabilities, readRunner, readExec } from "../../services/exec.js";
import { variantFormatsOf } from "../../services/formats.js";
import type { AccountModel } from "../../models/Account.js";
import type { AgentWorkerModel } from "../../models/AgentWorker.js";
import type { ContentPlanModel } from "../../models/ContentPlan.js";
import type { ProjectModel } from "../../models/Project.js";
import { statsScheduleOf } from "../../services/statsSchedule.js";
import type { RubricModel } from "../../models/Rubric.js";
import { normalizePublishMode } from "../../models/enums.js";
import { iso, jsonArray, idOrNull, numOrNull } from "../../services/workflow/dto.js";

/**
 * Model rows → plain GraphQL objects. Fields are picked explicitly, so secrets
 * (Account.credentials, AgentWorker.keyHash) can never leak through a spread.
 */

function stringList(value: unknown): string[] {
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

export function telegramChatIdsOf(settings: unknown): string[] {
  const notify = (settings as { notify?: { telegramChatIds?: unknown } } | null)?.notify;
  const ids = notify?.telegramChatIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}

export function projectDTO(row: ProjectModel) {
  return {
    id: String(row.id),
    name: row.name,
    description: row.description ?? null,
    agentPrompt: row.agentPrompt ?? null,
    timezone: row.timezone,
    notifyTelegramChatIds: telegramChatIdsOf(row.settings),
    statsSchedule: statsScheduleOf(row.settings),
    ownerId: numOrNull(row.ownerId),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
  };
}
export type ProjectDTO = ReturnType<typeof projectDTO>;

export function accountDTO(row: AccountModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    socialNetwork: row.socialNetwork,
    category: row.category,
    url: row.url ?? null,
    postingDescription: row.postingDescription ?? null,
    cadence: row.cadence ?? null,
    isActive: Boolean(row.isActive),
    publishMode: normalizePublishMode(row.publishMode),
    audienceId: idOrNull(row.audienceId),
    language: row.language ?? null,
    timezone: row.timezone ?? null,
    postTime: row.postTime ?? null,
    feedbackCheck: row.feedbackCheck || "off",
    feedbackNextAt: iso(row.feedbackNextAt),
    feedbackLastAt: iso(row.feedbackLastAt),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
  };
}
export type AccountDTO = ReturnType<typeof accountDTO>;

export function topicDTO(row: RubricModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    color: row.color ?? null,
    prompt: row.prompt ?? null,
    expectedOutput: row.expectedOutput ?? null,
    formats: stringList(row.formats),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
  };
}

export function planDTO(row: ContentPlanModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    name: row.name,
    isActive: Boolean(row.isActive),
    cron: row.cron,
    brief: row.brief,
    topicId: idOrNull(row.topicId),
    postTypeId: idOrNull(row.postTypeId),
    excludedAccountIds: jsonArray(row.excludedAccountIds),
    variantFormats: variantFormatsOf(row.variantFormats),
    prototypeAccountId: row.prototypeAccountId == null ? null : String(row.prototypeAccountId),
    accountIds: jsonArray(row.accountIds),
    chunkIds: jsonArray(row.chunkIds),
    formats: stringList(row.formats),
    ideas: Number(row.ideas ?? 1),
    picks: Number(row.picks ?? 1),
    askIdeas: Boolean(row.askIdeas),
    skills: stringList(row.skills),
    exec: readExec(row.exec),
    lastRunAt: iso(row.lastRunAt),
    nextRunAt: iso(row.nextRunAt),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
  };
}
export type PlanDTO = ReturnType<typeof planDTO>;

/** A worker seen within this window is "online". */
export const ONLINE_WINDOW_MS = 5 * 60 * 1000;

export function workerDTO(row: AgentWorkerModel, now = Date.now()) {
  const lastSeen = row.lastSeenAt ? new Date(row.lastSeenAt).getTime() : null;
  return {
    id: String(row.id),
    name: row.name,
    keyPrefix: row.keyPrefix,
    status: row.status,
    allowedProjectIds: jsonArray(row.allowedProjectIds),
    lastSeenAt: iso(row.lastSeenAt),
    connection: lastSeen === null ? "never" : now - lastSeen <= ONLINE_WINDOW_MS ? "online" : "offline",
    ownerId: numOrNull(row.ownerId),
    createdAt: iso(row.createdAt)!,
    /** null = a full key; consult = the conversation runner's key (reads, answers conversations). */
    scope: row.scope ?? null,
    actsForOwner: !row.scope && Boolean(row.actsForOwner),
    runner: readRunner(row.runner),
    capabilities: readCapabilities(row.capabilities),
  };
}
