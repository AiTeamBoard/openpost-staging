import { Op, type Transaction } from "sequelize";
import { MediaFileModel } from "../../models/MediaFile.js";
import type { VariantFormat } from "../../models/enums.js";
import { avMetaOf } from "../video/processor.js";
import { WorkflowError, type RevisionInput } from "./contracts.js";
import { jsonObject } from "./dto.js";

const validation = (message: string) => new WorkflowError("VALIDATION", message);

const FRAMES = ["16:9", "9:16", "1:1", "4:5"];
const VIDEO_FORMATS: VariantFormat[] = ["post", "short", "video", "story", "video_note"];

export interface VideoBuild {
  requestId: string;
  sourceVariantId: string;
  sourceRevisionId: string;
  targetRevisionId: string;
  format: VariantFormat;
  frame: string;
  durationSec: number | null;
  separate: boolean;
  draft: RevisionInput;
}

export function videoBuildOf(payload: unknown): VideoBuild | null {
  const value = jsonObject(jsonObject(payload).videoBuild);
  return typeof value.requestId === "string" ? value as unknown as VideoBuild : null;
}

export function validateBuildOptions(format: VariantFormat, frame: string, durationSec: number | null) {
  if (!VIDEO_FORMATS.includes(format) || !FRAMES.includes(frame)) throw validation("Выберите видеоформат и допустимый кадр.");
  const fixed = format === "video_note" ? "1:1" : format === "short" || format === "story" ? "9:16" : null;
  if (fixed && frame !== fixed) throw validation(`Для этого формата нужен кадр ${fixed}.`);
  if (durationSec !== null && (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 24 * 3600)) {
    throw validation("Укажите длительность в секундах от 0 до 86400.");
  }
}

export async function validateBuildFile(t: Transaction, projectId: string, mediaIds: string[], build: VideoBuild) {
  const videos = await MediaFileModel.findAll({
    where: { id: { [Op.in]: mediaIds }, projectId, kind: "video" }, transaction: t,
  });
  if (videos.length !== 1 || videos[0].status !== "ready" || !videos[0].storagePath) {
    throw validation("Результат сборки должен содержать один готовый видеофайл.");
  }
  const video = avMetaOf(videos[0].metadata);
  const [width, height] = build.frame.split(":").map(Number);
  if (!video || video.hasVideo === false || !video.width || !video.height || Math.abs(video.width / video.height / (width / height) - 1) > 0.02) {
    throw validation(`Дождитесь проверки видео или загрузите файл с кадром ${build.frame}.`);
  }
  if (build.durationSec !== null && (!video.durationSec || Math.abs(video.durationSec - build.durationSec) > 0.5)) {
    throw validation(`Длительность видео должна составлять ${build.durationSec} сек.`);
  }
}
