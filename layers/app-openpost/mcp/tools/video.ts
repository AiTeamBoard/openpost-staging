import type { IMcpTool } from "@nodeknit/app-mcp";
import { VIDEO_NOTE_STATUSES, type VariantFormat } from "../../models/enums.js";
import { avMetaOf } from "../../services/video/processor.js";
import { fieldGuide, normalizeFormat, safeFieldOf } from "../../services/formats.js";
import { AccountModel } from "../../models/Account.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import type { Actor } from "../../services/workflow/contracts.js";
import { defineTool, enumList, idSchema, invalid, oneOf, service, str, type Params, uuid } from "../util.js";

/**
 * Video review, the agent's side: read the human's timecoded notes (with frames and insert files),
 * answer each one after making the new revision, look at frames of a video, get its parameters.
 * Notes are placed and reopened only by a human (GraphQL).
 */

const GROUP = "openpost.video";
const GROUP_DESCRIPTION =
  "Video and picture (cover) review. On a video a human leaves timecoded notes: `comment` (what to change at " +
  "startSec–endSec) or inserts — `text`, `image`, `audio` with position/style in `props` (x, y = centre of the box in % " +
  "of the frame, w = width in %, fontSize in % of the frame height). On a picture (`mediaKind: image`, no time) the " +
  "notes are marks: `comment` at a spot (x, y) or on an area (x, y = centre, w × h in %) — «draw a cup here»; " +
  "`comment` with fullFrame — about the whole picture / background; `text` — write this text here in this style; " +
  "`image` — put this file here. «Changes requested» hands you the open notes in the revise task (`videoNotes` in the " +
  "task context). Make the new video / picture yourself, upload it, write the new revision, then answer EVERY note " +
  "with `openpost.video.notes.resolve` (done, or declined with the reason), then submit.";

function seconds(p: Params, key: string): number | null | undefined {
  const value = p[key];
  if (value === undefined || value === null) return value as null | undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw invalid(`${key} must be seconds ≥ 0`);
  return value;
}

export const videoTools: IMcpTool[] = [
  defineTool({
    name: "openpost.video.notes.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Review notes on a variant's video or pictures, by time. Each: id, mediaKind (video | image), mediaId, kind " +
      "(comment | text | image | audio | chunk — `chunk` {id, name, kind}: use that chunk of the task's `chunks` here, `text` = what to do with it), startSec, endSec (null = a point; pictures: always 0 / null), text, props " +
      "(pictures: x/y spot, + w/h area, or fullFrame = the whole picture / background), `asset` (the insert's file: url, mimeType, av.durationSec), status (open | done | declined), " +
      "thread (the conversation), `frameUrl` / `endFrameUrl` (JPEG of the video at the note, or the picture itself — " +
      "GET with your key to see what the human means), revisionNumber (which version it was placed on), `shared` + `audience`: the platforms " +
      "(variants) the edit applies to — a shared edit is for every variant with this video: fix the video once, put it " +
      "into all of them, answer the edit once. Default: open notes only.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        status: {
          type: "array",
          items: { type: "string", enum: [...VIDEO_NOTE_STATUSES] },
          description: "Statuses to return; default [\"open\"]. Pass all three for the full history.",
        },
      },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const status = enumList(p, "status", VIDEO_NOTE_STATUSES) ?? ["open"];
      return { notes: await service("videoNotes").list(actor, uuid(p, "variantId", { required: true }), { status }) };
    },
  }),

  defineTool({
    name: "openpost.video.notes.resolve",
    group: GROUP,
    description:
      "Answer one note after writing the new revision (`content.variants.upsert` with the new video, before submit): " +
      "`done` (reply optional: what you did) or `declined` (reply required: why not — e.g. «the source clip is only 2 s»). " +
      "If your edit moved this moment, give `newStartSec` / `newEndSec` in the new video so the reviewer jumps to the " +
      "right place. `revisionId` defaults to the variant's current revision. Only while you hold the variant's task.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: idSchema("Note"),
        status: { type: "string", enum: ["done", "declined"] },
        reply: { type: "string", description: "Your answer to the reviewer (required for declined)." },
        revisionId: { ...idSchema("Revision"), description: "The new revision that addresses the note (default: current)." },
        newStartSec: { type: "number", minimum: 0, description: "Where the moment starts in the new video, seconds." },
        newEndSec: { type: "number", minimum: 0, description: "Where it ends in the new video, seconds." },
      },
      required: ["noteId", "status"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("videoNotes").resolve(actor, uuid(p, "noteId", { required: true }), {
        status: oneOf(p, "status", ["done", "declined"] as const, { required: true })!,
        reply: str(p, "reply", { nullable: true }) ?? null,
        revisionId: uuid(p, "revisionId") ?? null,
        newStartSec: seconds(p, "newStartSec") ?? null,
        newEndSec: seconds(p, "newEndSec") ?? null,
      });
    },
  }),

  defineTool({
    name: "openpost.video.notes.reply",
    group: GROUP,
    description: "A question or remark in a note's thread without closing it (e.g. «which logo — top left or the watermark?»).",
    inputSchema: {
      type: "object",
      properties: { noteId: idSchema("Note"), text: { type: "string" } },
      required: ["noteId", "text"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("videoNotes").reply(actor, uuid(p, "noteId", { required: true }), str(p, "text", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.video.frame",
    group: GROUP,
    description:
      "URL of a JPEG frame of a video at `t` seconds (GET it with your `Authorization` header). Use it to check your " +
      "edit or to see the context of a note. `width` 160 / 320 / 640 / 1280 (nearest is used). " +
      "`view: \"feed\"` + `variantId`: the frame as the platform's feed shows it — Telegram's vertical video cut to the " +
      "centre square, a «кружок» cut to its circle. Look at it before submitting: the headline and the main picture must " +
      "look finished there (captions may stay outside).",
    inputSchema: {
      type: "object",
      properties: {
        mediaId: idSchema("Media (video)"),
        t: { type: "number", minimum: 0, description: "Time, seconds." },
        width: { type: "integer", enum: [160, 320, 640, 1280], default: 640 },
        view: { type: "string", enum: ["full", "feed"], default: "full", description: "feed needs variantId (its platform and format decide the crop)." },
        variantId: { ...idSchema("Variant"), description: "For view=feed: the variant the video is for." },
      },
      required: ["mediaId", "t"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const media = await service("media").get(actor, uuid(p, "mediaId", { required: true }));
      if (media.kind !== "video") throw invalid("mediaId must be a video");
      const t = seconds(p, "t");
      if (t == null) throw invalid("t is required");
      const width = typeof p.width === "number" ? p.width : 640;
      const view = oneOf(p, "view", ["full", "feed"] as const) ?? "full";
      let crop = "";
      let note: string | undefined;
      if (view === "feed") {
        const variantId = uuid(p, "variantId");
        if (!variantId) throw invalid("view=feed needs variantId");
        const { network, format } = await platformOfVariant(actor, variantId);
        const field = network ? safeFieldOf(network, format) : null;
        if (field) crop = `&crop=${field.shape}`;
        else note = `${network ?? "This platform"} does not crop the ${format} format: the frame is shown whole.`;
      }
      return { mediaId: media.id, t, view, url: `/media/${media.id}/frame?t=${t.toFixed(2)}&w=${width}${crop}`, method: "GET", ...(note ? { note } : {}) };
    },
  }),

  defineTool({
    name: "openpost.video.probe",
    group: GROUP,
    description:
      "Parameters of a video / audio file found by ffmpeg: durationSec, width, height, fps, hasAudio, codecs, " +
      "the storyboard layout, and for the variant's platform when `variantId` is given: `checks` (duration limit, 9:16) and " +
      "`safeField` — the part of the frame the platform shows (Telegram: the centre square; a «кружок»: its circle) in % and " +
      "in pixels of THIS video, with a `guide` on what goes inside and what may stay outside. " +
      "`status: running` → processing is still going, ask again in a few seconds.",
    inputSchema: {
      type: "object",
      properties: {
        mediaId: idSchema("Media"),
        variantId: { ...idSchema("Variant"), description: "Check against this variant's platform limits." },
      },
      required: ["mediaId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const media = await service("media").get(actor, uuid(p, "mediaId", { required: true }));
      if (media.kind !== "video" && media.kind !== "audio") throw invalid("mediaId must be a video or audio file");
      const row = await MediaFileModel.findByPk(media.id, { attributes: ["id", "metadata"] });
      const av = avMetaOf(row?.metadata);
      const { waveform: _w, ...rest } = av ?? ({} as Record<string, unknown>);
      let checks: Array<{ ok: boolean; message: string }> = [];
      let safeField: (ReturnType<typeof safeFieldOf> & { guide: string }) | null = null;
      const variantId = uuid(p, "variantId");
      if (variantId && av?.status === "done") {
        const { network, format } = await platformOfVariant(actor, variantId);
        checks = platformChecks(network, av.durationSec ?? 0, av.width ?? null, av.height ?? null);
        const field = network ? safeFieldOf(network, format, { width: av.width, height: av.height }) : null;
        if (network && field) safeField = { ...field, guide: fieldGuide(network, field) };
      }
      return { mediaId: media.id, kind: media.kind, mimeType: media.mimeType, size: media.size, av: av ? rest : null, checks, safeField };
    },
  }),
];

/** The platform and format of a variant (access-checked through its publication). */
async function platformOfVariant(actor: Actor, variantId: string): Promise<{ network: string | null; format: VariantFormat }> {
  const row = await PostVariantModel.findByPk(variantId, { attributes: ["id", "publicationId", "format"] });
  if (!row) throw invalid("variantId: no such variant");
  const format = normalizeFormat(row.format);
  const publication = await service("workflow").getPublication(actor, String(row.publicationId));
  const accountId = publication.variants.find((v) => v.id === variantId)?.accountId;
  if (accountId == null) return { network: null, format };
  const account = await AccountModel.findByPk(accountId, { attributes: ["id", "socialNetwork"] });
  return { network: account?.socialNetwork ?? null, format };
}

/** Rough limits of vertical-video platforms; the UI shows the same (web: v2/g2/video/platform.ts). */
export const VIDEO_LIMITS: Record<string, { maxSec: number; vertical: boolean; label: string }> = {
  youtube: { maxSec: 180, vertical: true, label: "YouTube Shorts" },
  tiktok: { maxSec: 600, vertical: true, label: "TikTok" },
  instagram: { maxSec: 15 * 60, vertical: true, label: "Reels" },
  facebook: { maxSec: 90, vertical: true, label: "Facebook Reels" },
  vk: { maxSec: 180, vertical: true, label: "VK Клипы" },
  rutube: { maxSec: 180, vertical: true, label: "Rutube Shorts" },
  pinterest: { maxSec: 300, vertical: true, label: "Pinterest" },
  telegram: { maxSec: 60, vertical: false, label: "Telegram (кружок до 60 с)" },
};

export function platformChecks(network: string | null, durationSec: number, width: number | null, height: number | null) {
  const limit = network ? VIDEO_LIMITS[network] : undefined;
  if (!limit) return [];
  const checks: Array<{ ok: boolean; message: string }> = [];
  if (network !== "telegram") {
    checks.push({
      ok: durationSec <= limit.maxSec,
      message: `${limit.label}: длительность ${Math.round(durationSec)} с (максимум ${limit.maxSec} с)`,
    });
  }
  if (limit.vertical && width && height) {
    const ratio = width / height;
    checks.push({ ok: Math.abs(ratio - 9 / 16) < 0.02, message: `${limit.label}: соотношение ${width}×${height} (нужно 9:16)` });
  }
  return checks;
}
