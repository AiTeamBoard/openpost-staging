import { NIL_ID } from "../../models/ids.js";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { jsonArray } from "../../services/workflow/dto.js";
import { VIDEO_NOTE_KINDS } from "../../models/enums.js";
import type { MediaDTO, VariantDTO } from "../../services/workflow/contracts.js";
import type { VideoNoteInput } from "../../services/video/notes.js";
import { avMetaOf } from "../../services/video/processor.js";
import { authed, id, invalid, oneOf, optId, services, str, type Resolver } from "./context.js";

/** GraphQL v2 for the video review screen: notes on a video variant, media av info and waveform. */

const notes = () => services().videoNotes;

function seconds(value: unknown, field: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw invalid(`${field} must be seconds ≥ 0`, { field });
  return n;
}

function noteInput(raw: unknown): VideoNoteInput {
  const input = (raw ?? {}) as Record<string, unknown>;
  const props = input.props;
  if (props != null && (typeof props !== "object" || Array.isArray(props))) throw invalid("props must be an object", { field: "props" });
  return {
    kind: oneOf(input.kind, VIDEO_NOTE_KINDS, "kind"),
    startSec: seconds(input.startSec, "startSec") ?? undefined,
    endSec: seconds(input.endSec, "endSec"),
    text: str(input.text, "text", { nullable: true, max: 4000 }),
    assetMediaId: optId(input.assetMediaId, "assetMediaId"),
    mediaId: optId(input.mediaId, "mediaId"),
    props: props === undefined ? undefined : ((props as Record<string, unknown> | null) ?? {}),
    shared: typeof input.shared === "boolean" ? input.shared : undefined,
  };
}

export const videoQueries: Record<string, Resolver> = {
  videoNotes: authed((actor, args) => notes().list(actor, id(args.variantId, "variantId"))),
  unsentEdits: authed((actor, args) => notes().unsent(actor, id(args.projectId, "projectId"))),
};

export const videoMutations: Record<string, Resolver> = {
  addVideoNote: authed((actor, args) => notes().add(actor, id(args.variantId, "variantId"), noteInput(args.input))),
  updateVideoNote: authed((actor, args) => notes().update(actor, id(args.id), noteInput(args.input))),
  deleteVideoNote: authed(async (actor, args) => {
    await notes().remove(actor, id(args.id));
    return true;
  }),
  discardEdits: authed((actor, args) => {
    const variantIds = Array.isArray(args.variantIds) ? (args.variantIds as unknown[]).map((v) => id(v, "variantId")) : [];
    if (!variantIds.length) throw invalid("variantIds is required", { field: "variantIds" });
    return notes().discardUnsent(actor, variantIds);
  }),
  resolveVideoNote: authed((actor, args) =>
    notes().resolve(actor, id(args.id), {
      status: oneOf(args.status, ["done", "declined"] as const, "status")!,
      reply: str(args.reply, "reply", { nullable: true, max: 4000 }) ?? null,
    }),
  ),
  reopenVideoNote: authed((actor, args) => notes().reopen(actor, id(args.id), str(args.comment, "comment", { nullable: true, max: 4000 }) ?? null)),
  replyVideoNote: authed((actor, args) => {
    const text = str(args.text, "text", { max: 4000 })?.trim();
    if (!text) throw invalid("text is required", { field: "text" });
    return notes().reply(actor, id(args.id), text);
  }),
};

/** Other live variants of the publication that use the same video / picture (shared edits reach them). */
async function peersBy(v: VariantDTO, kind: "video" | "image") {
  // The variant itself was access-checked by the field's parent query.
  const ids = new Set(
    (await MediaFileModel.findAll({ attributes: ["id"], where: { id: { [Op.in]: v.mediaIds.length ? v.mediaIds : [NIL_ID] }, kind } })).map((m) => String(m.id)),
  );
  if (!ids.size) return [];
  const others = await PostVariantModel.findAll({
    where: { publicationId: v.publicationId, id: { [Op.ne]: v.id }, status: { [Op.notIn]: ["cancelled", "rejected"] } },
    order: [["id", "ASC"]],
  });
  const peers = others.filter((o) => jsonArray(o.mediaIds).some((m) => ids.has(m)));
  const accounts = await AccountModel.findAll({
    attributes: ["id", "name", "socialNetwork"],
    where: { id: { [Op.in]: peers.map((p) => p.accountId).filter((x) => x != null) as string[] } },
  });
  return peers.map((p) => {
    const a = accounts.find((x) => String(x.id) === String(p.accountId));
    return { variantId: String(p.id), accountId: p.accountId == null ? null : String(p.accountId), accountName: a?.name ?? `Вариант #${p.id}`, socialNetwork: a?.socialNetwork ?? null };
  });
}

export const videoTypes: Record<string, Record<string, Resolver>> = {
  Variant: {
    videoNotes: authed((actor, _args, v: VariantDTO) => notes().list(actor, v.id)),
    videoPeers: authed((_actor, _args, v: VariantDTO) => peersBy(v, "video")),
    imagePeers: authed((_actor, _args, v: VariantDTO) => peersBy(v, "image")),
  },
  Media: {
    av: (m: MediaDTO) =>
      m.av ? { ...m.av, storyboard: m.av.storyboard ? { ...m.av.storyboard, url: `/media/${m.id}/storyboard` } : null } : null,
    waveform: authed(async (_actor, _args, m: MediaDTO) => {
      if (m.kind !== "video" && m.kind !== "audio") return null;
      const row = await MediaFileModel.findByPk(m.id, { attributes: ["id", "metadata"] });
      return avMetaOf(row?.metadata)?.waveform ?? null;
    }),
  },
};
