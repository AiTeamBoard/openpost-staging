import { NIL_ID } from "../../models/ids.js";
import { randomUUID } from "node:crypto";
import type { VariantFormat } from "../../models/enums.js";
import { normalizeFormat } from "../formats.js";
import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";
import { WorkflowError, type Actor, type PlatformPostResult } from "./contracts.js";
import { checkReviewTarget, queuedExternally } from "./destinations.js";
import { variantReadiness } from "../readiness.js";
import { jsonArray, jsonObject, idOf, idOrNull } from "./dto.js";
import { journal, move, runTx, sendMarkerOf, setSendMarker } from "./WorkflowServiceImpl.js";

/**
 * Workflow side of OpenPost's own sender (publishMode=openpost): the Publisher
 * (services/publisher) finds due variants, claims one, sends it outside any transaction and reports
 * back here. Every status change goes through `move` (VARIANT_TRANSITIONS + journal, same tx).
 *
 * Queue: variants of openpost accounts that are
 *  - `scheduled` with platformScheduledAt <= now (approve → scheduled by the system), or
 *  - `publishing` with no open publish task (retryPublish of a failed openpost variant: failed →
 *    scheduled is not a contract edge, so the retry uses failed → publishing).
 *
 * Double-send protection: the claim runs in one transaction that locks the variant row
 * (SELECT … FOR UPDATE on Postgres; SQLite transactions are serialised per process) and writes a
 * marker `automationFlags.openpostSend = { token, claimedAt, until }` with a conditional UPDATE
 * (`WHERE id AND status AND updated_at = <read>`): a second instance either waits for the lock and
 * then sees the marker, or its UPDATE matches no row. Only the holder of the token can finish the
 * send. The status does not change on claim (scheduled has no `publishing` edge); a journal entry
 * `publish_started` (system, data.sender = "openpost") records the claim.
 *
 * A marker older than `until` means a sender died mid-send: the post may or may not be out, so it is
 * never re-sent automatically — the variant goes to failed + needsHuman ("check the channel").
 * Humans can't revoke/cancel/reschedule/mark published while a marker is set (CONFLICT).
 */

const SYSTEM: Actor = { type: "system" };
/** How long a claim may take before it is considered dead. */
export const SEND_LEASE_MS = 10 * 60 * 1000;

export interface SendJob {
  variantId: string;
  token: string;
  network: string;
  accountId: string;
  credentials: Record<string, unknown>;
  revisionId: string;
  /** post | short | video | story | video_note */
  format: VariantFormat;
  text: string;
  title: string | null;
  /** storagePath relative to MEDIA_ROOT, in order. */
  media: Array<{ id: string; storagePath: string; mimeType: string; kind: string; name: string }>;
}

/** Variant ids due for OpenPost's sender at `now`, oldest due first. */
export async function dueForSender(now: Date, limit = 50): Promise<string[]> {
  const rows = await PostVariantModel.findAll({
    attributes: ["id"],
    where: { status: { [Op.in]: ["scheduled", "publishing"] }, platformScheduledAt: { [Op.lte]: now } },
    include: [{ model: AccountModel, as: "account", attributes: [], where: { publishMode: "openpost" }, required: true }],
    order: [["platformScheduledAt", "ASC"], ["id", "ASC"]],
    limit,
  });
  return rows.map((r) => idOf(r.id));
}

async function failLocked(t: Transaction, variant: PostVariantModel, reason: string, data: Record<string, unknown> = {}) {
  setSendMarker(variant, null);
  variant.errorReason = reason;
  variant.needsHuman = true;
  await move(t, variant, "failed", SYSTEM, "publish_failed", { comment: reason, data: { sender: "openpost", needsHuman: true, ...data } });
}

/**
 * Claims a due variant for sending (see the module comment). Returns null when it is not due any
 * more, another instance holds it, or it was failed here (stale claim, revision guard, no media).
 */
export async function claimForSend(variantId: string, now: Date, leaseMs = SEND_LEASE_MS): Promise<SendJob | null> {
  return runTx(async (t) => {
    const variant = await PostVariantModel.findByPk(variantId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!variant || (variant.status !== "scheduled" && variant.status !== "publishing")) return null;
    if (!variant.platformScheduledAt || new Date(variant.platformScheduledAt).getTime() > now.getTime()) return null;
    const account = variant.accountId == null ? null : await AccountModel.findByPk(variant.accountId, { transaction: t, lock: t.LOCK.SHARE });
    if (!account || account.publishMode !== "openpost") return null;
    if (variant.status === "publishing") {
      const agentTask = await AgentTaskModel.count({
        where: { variantId: variant.id, type: "publish", status: { [Op.in]: ["pending", "claimed"] } },
        transaction: t,
      });
      if (agentTask > 0) return null; // an agent publish task from before the mode switch owns it
    }

    const marker = sendMarkerOf(variant);
    if (marker) {
      if (new Date(marker.until).getTime() > now.getTime()) return null; // being sent by another instance
      await failLocked(t, variant, "Отправка прервалась (сервер перезапустился во время публикации). Проверьте канал: пост мог выйти.", {
        staleClaim: marker,
      });
      return null;
    }

    // A mode change must never transfer an existing external schedule to the local sender.
    if (await queuedExternally(t, variant)) return null;

    // Guard: exactly what the human approved.
    if (variant.approvedRevisionId == null || idOrNull(variant.approvedRevisionId) !== idOrNull(variant.currentRevisionId)) {
      await failLocked(t, variant, "Утверждённая ревизия не совпадает с текущей — нужно утвердить пост заново.");
      return null;
    }
    const revision = await VariantRevisionModel.findOne({ where: { id: variant.approvedRevisionId, variantId: variant.id }, transaction: t });
    if (!revision) {
      await failLocked(t, variant, "Утверждённая ревизия не найдена.");
      return null;
    }
    const publication = await PublicationModel.findByPk(variant.publicationId, { transaction: t });
    if (!publication) {
      await failLocked(t, variant, "Публикация не найдена.");
      return null;
    }
    try {
      await checkReviewTarget(t, publication.projectId, variant);
    } catch (e) {
      if (!(e instanceof WorkflowError)) throw e;
      if (variant.status === "scheduled" && !jsonObject(variant.automationFlags).reviewTarget) {
        variant.needsHuman = true;
        variant.errorReason = e.message;
        variant.approvedRevisionId = null;
        variant.approvedAt = null;
        variant.approvedByUserId = null;
        variant.platformScheduledAt = null;
        await move(t, variant, "pending_review", SYSTEM, "approval_revoked", { comment: e.message });
      } else {
        await failLocked(t, variant, e.message);
      }
      return null;
    }
    const mediaIds = jsonArray(revision.mediaIds);
    const files = mediaIds.length
      ? await MediaFileModel.findAll({
          where: { id: { [Op.in]: mediaIds }, projectId: publication?.projectId ?? NIL_ID, status: "ready" },
          transaction: t,
        })
      : [];
    const byId = new Map(files.map((f) => [idOf(f.id), f]));
    const missing = mediaIds.filter((id) => !byId.get(id)?.storagePath);
    if (missing.length) {
      await failLocked(t, variant, `Медиафайлы не найдены: ${missing.join(", ")}`, { mediaIds: missing });
      return null;
    }

    const ready = await variantReadiness(variantId, { transaction: t, live: false });
    if (!ready.ok) {
      await failLocked(t, variant, ready.checks.filter(c => !c.ok && c.level === "error").map(c => c.text).join(" "));
      return null;
    }

    const token = randomUUID();
    const seenUpdatedAt = variant.updatedAt;
    const flags = { ...jsonObject(variant.automationFlags) };
    flags.openpostSend = { token, claimedAt: now.toISOString(), until: new Date(now.getTime() + leaseMs).toISOString() };
    // Conditional UPDATE (belt and braces with the row lock): only if nobody changed the row since we read it.
    const bumped = new Date(Math.max(Date.now(), new Date(seenUpdatedAt).getTime() + 1));
    const [affected] = await PostVariantModel.update(
      { automationFlags: flags, updatedAt: bumped },
      { where: { id: variant.id, status: variant.status, updatedAt: seenUpdatedAt }, transaction: t, silent: true },
    );
    if (affected !== 1) return null;
    await variant.reload({ transaction: t });
    // The claim in the journal (status unchanged).
    await journal(t, {
      variantId: idOf(variant.id),
      action: "publish_started",
      from: variant.status,
      to: variant.status,
      actor: SYSTEM,
      revisionId: idOrNull(variant.currentRevisionId),
      data: { sender: "openpost", token, network: account.socialNetwork },
    });

    return {
      variantId: idOf(variant.id),
      token,
      network: account.socialNetwork,
      accountId: idOf(account.id),
      credentials: jsonObject(account.credentials),
      revisionId: idOf(revision.id),
      format: normalizeFormat(variant.format),
      text: revision.content ?? "",
      title: revision.title ?? null,
      media: mediaIds.map((id) => {
        const f = byId.get(id)!;
        return { id, storagePath: f.storagePath!, mimeType: f.mimeType, kind: f.kind, name: f.name };
      }),
    };
  });
}

/** The send went out: → published (system), with the link and platform ids in the journal. */
export async function completeSend(job: Pick<SendJob, "variantId" | "token">, result: PlatformPostResult): Promise<boolean> {
  return runTx(async (t) => {
    const variant = await PostVariantModel.findByPk(job.variantId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!variant || sendMarkerOf(variant)?.token !== job.token) return false;
    setSendMarker(variant, null);
    variant.externalUrl = result.externalUrl ?? null;
    variant.publishedAt = result.publishedAt ?? new Date();
    variant.errorReason = null;
    variant.needsHuman = false;
    await move(t, variant, "published", SYSTEM, "published", {
      data: { sender: "openpost", externalUrl: result.externalUrl ?? null, platformIds: result.platformIds ?? [] },
    });
    return true;
  });
}

/** The send failed: → failed (system) with needsHuman. */
export async function failSend(job: Pick<SendJob, "variantId" | "token">, reason: string): Promise<boolean> {
  return runTx(async (t) => {
    const variant = await PostVariantModel.findByPk(job.variantId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!variant || sendMarkerOf(variant)?.token !== job.token) return false;
    await failLocked(t, variant, reason.slice(0, 2000));
    return true;
  });
}
