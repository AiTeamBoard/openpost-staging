import { createHash } from "node:crypto";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import type { AgentTaskModel } from "../../models/AgentTask.js";
import { PublicationModel } from "../../models/Publication.js";
import { PostVariantModel } from "../../models/PostVariant.js";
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

/** For an older approval, trust the recorded scheduling event, not the current account mode. */
export async function queuedExternally(t: Transaction, variant: PostVariantModel, originalTarget: unknown = jsonObject(variant.automationFlags).reviewTarget) {
  if (variant.status !== "scheduled") return false;
  const snapshot = jsonObject(originalTarget);
  if (snapshot.publishMode) return snapshot.publishMode !== "openpost";
  const last = await ReviewEventModel.findOne({
    where: { variantId: variant.id, action: "scheduled" }, attributes: ["data"],
    order: [["createdAt", "DESC"], ["id", "DESC"]], transaction: t,
  });
  return jsonObject(last?.data).sender !== "openpost";
}

export function reviewTargetVersion(account: AccountModel, variant: PostVariantModel) {
  return createHash("sha256").update(JSON.stringify([variant.id, variant.currentRevisionId, reviewTarget(account, variant)])).digest("hex");
}

function differences(expected: unknown, actual: Record<string, unknown>) {
  const saved = jsonObject(expected);
  return Object.keys(actual).filter((key) => saved[key] !== actual[key]);
}

export function needsTargetReview(account: AccountModel, variant: PostVariantModel) {
  return differences(jsonObject(variant.automationFlags).reviewTarget, reviewTarget(account, variant)).length > 0;
}

function compare(expected: unknown, actual: Record<string, unknown>) {
  if (expected == null) {
    throw new WorkflowError("CONFLICT", "Прежний адресат не зафиксирован. Проверьте площадку и материал, сохраните новую версию.");
  }
  const changes = differences(expected, actual);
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
    if (["generate", "revise", "publish"].includes(task.type)) compare(jsonObject(saved)[account.id], destination(account));
  }
}

/** An agent may save more than one revision before submitting. Only its own result may advance the target. */
export async function checkAdaptation(t: Transaction, task: AgentTaskModel, variant: PostVariantModel) {
  const p = jsonObject(task.payload);
  if (!p.adaptFromVariantId) return;
  const source = await PostVariantModel.findOne({
    where: { id: String(p.adaptFromVariantId), publicationId: variant.publicationId }, transaction: t, lock: t.LOCK.SHARE,
  });
  if (!source || !p.adaptFromRevisionId || source.currentRevisionId !== p.adaptFromRevisionId
      || ["cancelled", "rejected"].includes(source.status)
      || (p.adaptFromApproved !== false && (source.approvedRevisionId !== p.adaptFromRevisionId
          || !["approved", "publishing", "scheduled", "published"].includes(source.status)))) {
    throw new WorkflowError("CONFLICT", "Основа адаптации изменилась или её согласование отозвано. Проверьте материал заново.");
  }
  await checkReviewTarget(t, task.projectId, source);
  if (!p.adaptTargetRevisionId || (p.adaptResultRevisionId ?? p.adaptTargetRevisionId) !== variant.currentRevisionId) {
    throw new WorkflowError("CONFLICT", "Черновик изменился после заказа адаптации. Обновите карточку.");
  }
}

export async function checkTaskVariant(t: Transaction, task: AgentTaskModel, variant: PostVariantModel) {
  const publication = await PublicationModel.findOne({
    where: { id: variant.publicationId, projectId: task.projectId }, attributes: ["id"], transaction: t,
  });
  if (!publication || (task.publicationId && task.publicationId !== publication.id) || (task.variantId && task.variantId !== variant.id)) {
    throw new WorkflowError("VALIDATION", "Вариант не относится к заданию.");
  }
  if (jsonObject(variant.automationFlags).requiresAssignment && task.type !== "publish"
      && (task.variantId !== variant.id || !["revise", "generate"].includes(task.type))) {
    throw new WorkflowError("CONFLICT", "Для правки адаптации нужно задание на этот вариант.");
  }
  await checkTaskDestinations(t, task, variant.accountId);
  await checkAdaptation(t, task, variant);
  const formats = variantFormatsOf(jsonObject(task.payload).variantFormats);
  const format = variant.accountId && formats[variant.accountId];
  if (format && format !== normalizeFormat(variant.format)) {
    throw new WorkflowError("CONFLICT", "Формат варианта изменился после постановки задания.");
  }
}
