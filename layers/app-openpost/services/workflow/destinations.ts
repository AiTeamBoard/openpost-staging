import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import type { AgentTaskModel } from "../../models/AgentTask.js";
import { PublicationModel } from "../../models/Publication.js";
import type { PostVariantModel } from "../../models/PostVariant.js";
import { normalizePublishMode } from "../../models/enums.js";
import { normalizeFormat, variantFormatsOf } from "../formats.js";
import { WorkflowError } from "./contracts.js";
import { jsonArray, jsonObject } from "./dto.js";

/** Stable routing fields only. Never copy a bot token or the credentials object into a task or event. */
export function destination(account: AccountModel) {
  return {
    accountId: account.id,
    projectId: account.projectId,
    network: account.socialNetwork,
    url: account.url ?? null,
    audienceId: account.audienceId ?? null,
    language: account.language ?? null,
    category: account.category,
    publishMode: normalizePublishMode(account.publishMode),
  };
}

export function reviewTarget(account: AccountModel, variant: PostVariantModel) {
  const credentials = jsonObject(account.credentials);
  return {
    ...destination(account),
    format: normalizeFormat(variant.format),
    chatId: account.publishMode === "openpost" ? String(credentials.chatId ?? "") : null,
    businessConnectionId: account.publishMode === "openpost" ? String(credentials.businessConnectionId ?? "") : null,
  };
}

function compare(expected: unknown, actual: Record<string, unknown>) {
  // Existing jobs and approvals created before snapshots still get live project, activity and content checks.
  if (expected == null) return;
  const saved = jsonObject(expected);
  const changes = Object.keys(actual).filter((key) => saved[key] !== actual[key]);
  if (changes.length) {
    throw new WorkflowError("CONFLICT", "Изменились настройки площадки или формат. Проверьте адресата и материал заново.", {
      accountId: actual.accountId, changes,
    });
  }
}

export async function activeAccounts(t: Transaction, projectId: string, ids: string[]) {
  if (!ids.length) return [];
  const accounts = await AccountModel.findAll({
    where: { id: { [Op.in]: ids }, projectId, isActive: true },
    order: [["id", "ASC"]], transaction: t, lock: t.LOCK.SHARE,
  });
  if (accounts.length !== new Set(ids).size) {
    throw new WorkflowError("VALIDATION", "Площадка отключена, удалена или не принадлежит проекту.", { accountIds: ids });
  }
  return accounts;
}

export async function checkReviewTarget(t: Transaction, projectId: string, variant: PostVariantModel) {
  if (!variant.accountId) throw new WorkflowError("VALIDATION", "У варианта нет площадки.");
  const [account] = await activeAccounts(t, projectId, [variant.accountId]);
  compare(jsonObject(variant.automationFlags).reviewTarget, reviewTarget(account, variant));
  return account;
}

export async function checkTaskDestinations(t: Transaction, task: AgentTaskModel, resultAccountId?: string | null) {
  const ids = jsonArray(task.accountIds);
  if (resultAccountId !== undefined && (!resultAccountId || (ids.length && !ids.includes(resultAccountId)))) {
    throw new WorkflowError("VALIDATION", "Эта площадка не входит в задание.", { accountId: resultAccountId, accountIds: ids });
  }
  await checkSavedAccounts(t, task, ids);
}

/** A prototype keeps the deferred accounts, but they are checked only when requested. */
export async function checkSavedAccounts(t: Transaction, task: AgentTaskModel, ids: string[]) {
  const accounts = await activeAccounts(t, task.projectId, ids);
  checkLoadedAccounts(task, accounts, ids);
}

/** Context is assembled after the claim commits. Check the actual rows going into the response too. */
export function checkLoadedAccounts(task: AgentTaskModel, accounts: AccountModel[], ids: string[]) {
  if (accounts.length !== new Set(ids).size || accounts.some(a => !a.isActive || a.projectId !== task.projectId)) {
    throw new WorkflowError("VALIDATION", "Площадка отключена или недоступна.");
  }
  const saved = jsonObject(task.payload).destinations;
  for (const account of accounts) {
    if (saved != null) compare(jsonObject(saved)[account.id] ?? {}, destination(account));
  }
}

export async function checkTaskVariant(t: Transaction, task: AgentTaskModel, variant: PostVariantModel) {
  const publication = await PublicationModel.findOne({
    where: { id: variant.publicationId, projectId: task.projectId }, attributes: ["id"], transaction: t,
  });
  if (!publication || (task.publicationId && task.publicationId !== publication.id) || (task.variantId && task.variantId !== variant.id)) {
    throw new WorkflowError("VALIDATION", "Вариант не относится к заданию.");
  }
  await checkTaskDestinations(t, task, variant.accountId);
  const formats = variantFormatsOf(jsonObject(task.payload).variantFormats);
  const format = variant.accountId && formats[variant.accountId];
  if (format && format !== normalizeFormat(variant.format)) {
    throw new WorkflowError("CONFLICT", "Формат варианта изменился после постановки задания.");
  }
}
