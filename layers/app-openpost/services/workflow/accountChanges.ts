import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { WorkflowError, notFound } from "./contracts.js";
import { destination } from "./destinations.js";
import { jsonArray, jsonObject } from "./dto.js";
import { journal, logStatus, move, returnGeneratingVariant, runTx, sendMarkerOf } from "./WorkflowServiceImpl.js";

const system = { type: "system" } as const;
const changed = "Изменился адресат. Проверьте аккаунт, текст и чанки, сохраните новую версию и согласуйте её.";
const disabled = "Площадка отключена. Перед отправкой подключите её и согласуйте вариант заново.";

/** For an older approval, trust the recorded scheduling event, not the current account mode. */
async function queuedExternally(t: Transaction, variant: PostVariantModel) {
  if (variant.status !== "scheduled") return false;
  const snapshot = jsonObject(jsonObject(variant.automationFlags).reviewTarget);
  if (snapshot.publishMode) return snapshot.publishMode !== "openpost";
  const last = await ReviewEventModel.findOne({
    where: { variantId: variant.id, action: "scheduled" }, attributes: ["data"],
    order: [["createdAt", "DESC"], ["id", "DESC"]], transaction: t,
  });
  return jsonObject(last?.data).sender !== "openpost";
}

/** Stop queued work now, even if the old settings are restored before the next worker poll. */
async function stopWork(t: Transaction, projectId: string, accountIds: string[], reason: string) {
  if (!accountIds.length) return;
  const affected = new Set(accountIds);
  const variants = await PostVariantModel.findAll({
    where: { accountId: { [Op.in]: accountIds }, status: { [Op.notIn]: ["published", "cancelled", "rejected"] } },
    order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE,
  });
  const byId = new Map(variants.map(v => [v.id, v]));
  const tasks = await AgentTaskModel.findAll({
    where: { projectId, status: { [Op.in]: ["pending", "claimed"] }, type: { [Op.in]: ["generate", "revise", "publish"] } },
    order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE,
  });
  const inFlight = new Set<string>();
  for (const task of tasks) {
    const payload = jsonObject(task.payload);
    if (!(task.variantId && byId.has(task.variantId)) && !jsonArray(task.accountIds).some(id => affected.has(id))
        && !byId.has(String(payload.prototypeVariantId)) && !byId.has(String(payload.adaptFromVariantId))) continue;
    if (task.type === "publish" && task.status === "claimed") {
      // The agent might already have posted. Allow reporting what really happened.
      if (task.variantId) inFlight.add(task.variantId);
      continue;
    }
    await task.update({ status: "cancelled", finishedAt: new Date(), lockedUntil: null, lastError: reason }, { transaction: t });
    await logStatus(t, task, system, "cancelled", reason);
    await returnGeneratingVariant(t, task, reason, true);
  }
  for (const variant of variants) {
    const external = await queuedExternally(t, variant);
    const uncertain = external || !!sendMarkerOf(variant) || inFlight.has(variant.id);
    const comment = uncertain
      ? "Настройки изменились после передачи поста. Проверьте выход или снятие в очереди самой площадки."
      : reason;
    variant.errorReason = comment;
    variant.needsHuman = true;
    if (!uncertain && (variant.status === "approved" || variant.status === "scheduled")) {
      variant.approvedRevisionId = null;
      variant.approvedAt = null;
      variant.approvedByUserId = null;
      variant.platformScheduledAt = null;
      await move(t, variant, "pending_review", system, "approval_revoked", { comment });
    } else if (!uncertain && variant.status === "publishing") {
      await move(t, variant, "failed", system, "publish_failed", { comment });
    } else {
      // A cancelled generation may already have moved the variant back to a draft.
      await variant.save({ fields: ["errorReason", "needsHuman"], transaction: t });
      await variant.reload({ transaction: t });
      await journal(t, { variantId: variant.id, actor: system, action: "commented", from: variant.status, to: variant.status, comment });
    }
  }
}

/** GraphQL and MCP share this transaction. Retain the original projection when returning an account. */
export async function updateAccountSettings(row: AccountModel, fields: Record<string, unknown>) {
  await runTx(async t => {
    const current = await AccountModel.findByPk(row.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!current || current.projectId !== row.projectId) throw notFound("Account");
    const before = destination(current);
    const credentials = jsonObject(current.credentials);
    const next = jsonObject(fields.credentials);
    const reconnect = fields.credentials != null &&
      (next.chatId !== credentials.chatId || next.businessConnectionId !== credentials.businessConnectionId);
    if (fields.credentials != null || (fields.publishMode != null && current.publishMode !== fields.publishMode)) {
      const count = await PostVariantModel.count({
        where: { accountId: row.id, status: { [Op.in]: ["scheduled", "publishing"] } }, transaction: t,
      });
      if (count) throw new WorkflowError("CONFLICT", "Сначала проверьте отправляемые и отложенные публикации.");
    }
    const wasActive = current.isActive;
    await current.update(fields, { transaction: t });
    const after = destination(current);
    const rerouted = (Object.keys(before) as (keyof typeof before)[]).some(key => before[key] !== after[key]);
    if (rerouted || (reconnect && current.publishMode === "openpost") || (wasActive && !current.isActive)) {
      await stopWork(t, current.projectId, [current.id], current.isActive ? changed : disabled);
    }
  });
  await row.reload();
}

export async function updateAudienceAccounts(t: Transaction, audienceId: string, fields: { language: string | null; audienceId?: null }) {
  const accounts = await AccountModel.findAll({
    where: { audienceId }, order: [["id", "ASC"]], transaction: t, lock: t.LOCK.UPDATE,
  });
  const ids = accounts.filter(a => fields.audienceId === null || a.language !== fields.language).map(a => a.id);
  if (!ids.length) return;
  await AccountModel.update(fields, { where: { id: { [Op.in]: ids } }, transaction: t });
  await stopWork(t, accounts[0].projectId, ids, changed);
}
