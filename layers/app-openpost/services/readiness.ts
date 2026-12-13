import { Op } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { normalizePublishMode, type AccountPublishMode, type VariantFormat } from "../models/enums.js";
import { MediaFileModel } from "../models/MediaFile.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { VariantRevisionModel } from "../models/VariantRevision.js";
import { contentChecks, formatLabel, formatsOf, normalizeFormat, type ReadinessCheck } from "./formats.js";
import { senderFor } from "./publisher/Publisher.js";
import { avMetaOf } from "./video/processor.js";
import type { PlatformSender } from "./workflow/contracts.js";
import { jsonArray, jsonObject, idOf } from "./workflow/dto.js";

/**
 * «Можно ли это отправить»: the variant's content against its format (one vertical video for a short…)
 * and, for publishMode=openpost, whether OpenPost's sender can post this format with the stored
 * credentials right now (Telegram: bot rights in the channel/group, business connection for stories).
 * Callers check access to the variant first.
 */

/** Bot API: files uploaded by a bot are limited to 50 MB. */
export const TELEGRAM_BOT_UPLOAD_LIMIT = 50 * 1024 * 1024;

export interface ReadinessItem extends ReadinessCheck {
  /** content = the post itself; delivery = who/what sends it. */
  group: "content" | "delivery";
}

export interface ReadinessDTO {
  variantId: string;
  format: VariantFormat;
  formatLabel: string;
  publishMode: AccountPublishMode;
  /** No error-level check failed. */
  ok: boolean;
  /** Who sends it: «@bot → Канал», «Агент», «Человек вручную». */
  sender: string | null;
  checks: ReadinessItem[];
}

function credentialsOf(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) ?? {};
    } catch {
      return {};
    }
  }
  return jsonObject(raw);
}

export async function variantReadiness(variantId: string, opts: { senders?: PlatformSender[]; live?: boolean } = {}): Promise<ReadinessDTO> {
  const variant = await PostVariantModel.findByPk(variantId);
  if (!variant) throw new Error("Variant not found");
  const account = variant.accountId == null ? null : await AccountModel.findByPk(variant.accountId);
  const network = account?.socialNetwork ?? "other";
  const format = normalizeFormat(variant.format);
  const publishMode = normalizePublishMode(account?.publishMode);
  const label = formatLabel(network, format);
  const checks: ReadinessItem[] = [];

  if (!formatsOf(network).includes(format)) {
    checks.push({ group: "content", ok: false, level: "error", text: `У площадки нет формата «${label}»` });
  }

  const revision = variant.currentRevisionId == null ? null : await VariantRevisionModel.findByPk(variant.currentRevisionId);
  const mediaIds = jsonArray(revision?.mediaIds ?? variant.mediaIds).map(String);
  const files = mediaIds.length ? await MediaFileModel.findAll({ where: { id: { [Op.in]: mediaIds } } }) : [];
  const byId = new Map(files.map((f) => [idOf(f.id), f]));
  const media = mediaIds
    .map((id) => byId.get(id))
    .filter((f): f is MediaFileModel => !!f)
    .map((f) => {
      const av = avMetaOf(f.metadata);
      return {
        kind: f.kind,
        mimeType: f.mimeType,
        name: f.name,
        size: Number(f.size) || 0,
        width: av?.width ?? null,
        height: av?.height ?? null,
        durationSec: av?.durationSec ?? null,
      };
    });
  for (const c of contentChecks(network, format, { text: revision?.content ?? variant.content ?? "", title: revision?.title ?? null, media })) {
    checks.push({ group: "content", ...c });
  }

  // Platform rules that forbid an agent to send (research 2026-12-13): the post is prepared, a person sends it.
  if (publishMode === "agent" && (network === "hackernews" || network === "github")) {
    checks.push({
      group: "delivery",
      ok: false,
      level: "warning",
      text:
        network === "hackernews"
          ? "Hacker News запрещает автоматическую отправку и текст, написанный ИИ: переключите площадку на «человек», он отправит сам"
          : "У awesome-selfhosted вклад от языковых моделей запрещён: готовьте только чек-лист, запись и PR оформляет человек",
    });
  }

  let sender: string | null = null;
  if (publishMode === "human") {
    sender = "Человек вручную";
    checks.push({ group: "delivery", ok: true, level: "info", text: "Публикует человек: после выхода отметьте «Опубликовал вручную» со ссылкой" });
  } else if (publishMode === "agent") {
    sender = "Агент";
    checks.push({ group: "delivery", ok: true, level: "info", text: `Публикует агент: он выложит «${label}» сам после утверждения` });
  } else {
    const s = senderFor(network, opts.senders);
    if (!s) {
      checks.push({ group: "delivery", ok: false, level: "error", text: `OpenPost не умеет публиковать в ${network} сам: переключите на агента` });
    } else if (!(s.formats ?? ["post"]).includes(format)) {
      checks.push({ group: "delivery", ok: false, level: "error", text: `Бот OpenPost не умеет публиковать «${label}»: переключите площадку на агента` });
    } else if (!s.readiness || opts.live === false) {
      checks.push({ group: "delivery", ok: true, level: "info", text: "Отправит OpenPost" });
    } else {
      // Bot API uploads are capped at 50 MB; stories and video notes are re-encoded (small) before sending.
      if (network === "telegram" && format !== "story" && format !== "video_note") {
        for (const m of media.filter((x) => x.size > TELEGRAM_BOT_UPLOAD_LIMIT)) {
          checks.push({
            group: "delivery",
            ok: false,
            level: "error",
            text: `«${m.name}» — ${Math.round(m.size / 1024 / 1024)} МБ: бот отправляет файлы до 50 МБ. Сожмите видео или опубликуйте через агента`,
          });
        }
      }
      const r = await s.readiness(credentialsOf(account?.credentials), format);
      sender = r.label;
      for (const c of r.checks) checks.push({ group: "delivery", ...c });
    }
  }

  return {
    variantId: idOf(variant.id),
    format,
    formatLabel: label,
    publishMode,
    ok: !checks.some((c) => !c.ok && c.level === "error"),
    sender,
    checks,
  };
}
