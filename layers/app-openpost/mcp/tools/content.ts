import { CONVERSIONS, REFRAMES, type Conversion, type Reframe } from "../../services/adapt.js";
import { adaptPublication, buildAdaptPlan } from "../../services/adaptPlan.js";
import { AccountModel } from "../../models/Account.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import type { IMcpTool } from "@nodeknit/app-mcp";
import { MEDIA_KINDS, VARIANT_FORMATS } from "../../models/enums.js";
import { FORMAT_GUIDE } from "../../services/formats.js";
import { variantReadiness } from "../../services/readiness.js";
import type { Actor, RevisionDTO, RevisionInput, VariantDTO } from "../../services/workflow/contracts.js";
import { bool, defineTool, idSchema, idList, invalid, oneOf, paging, pagingSchema, service, str, type Params, uuid, idItemSchema } from "../util.js";

/**
 * Content an agent produces: publications (one per idea) with a variant per platform, immutable
 * revisions of each variant, and media uploaded through upload slots (bytes over HTTP PUT, never JSON).
 */

const GROUP = "openpost.content";
const GROUP_DESCRIPTION =
  "Write posts. A publication is one idea; it has a variant per platform account; every edit of a variant is a new " +
  "revision. Upload images/videos with `media.uploadSlot` (bytes via HTTP PUT), then reference their ids in mediaIds. " +
  "Any new revision resets a human approval — only humans approve.";

// ---- shared param helpers (also used by tasks/publish) -------------------------------------

/** ISO 8601 date param → Date; undefined when absent, null when null. */
export function dateParam(p: Params, key: string): Date | null | undefined {
  const value = p[key];
  if (value === undefined || value === null) return value as null | undefined;
  if (typeof value !== "string" || !value.trim()) throw invalid(`${key} must be an ISO 8601 date-time string`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw invalid(`${key} must be an ISO 8601 date-time string`);
  return date;
}

function contentParam(p: Params, key = "content"): string | undefined {
  const value = p[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalid(`${key} must be a string`);
  return value;
}

/** RevisionInput from flat params (`content`, `title`, `mediaIds`, `note`). */
function revisionOf(p: Params, prefix = ""): RevisionInput {
  const content = contentParam(p, "content");
  if (content === undefined) throw invalid(`${prefix}content is required`);
  return {
    content,
    title: str(p, "title", { nullable: true, max: 500 }) ?? null,
    mediaIds: idList(p, "mediaIds") ?? [],
    note: str(p, "note", { nullable: true }) ?? null,
    video: p.video,
    exec: p.exec,
  };
}

/** The variant's current revision (revisions only grow; the latest is the current one). */
async function currentRevisionOf(actor: Actor, variantId: string): Promise<RevisionDTO> {
  const revisions = await service("workflow").listRevisions(actor, variantId);
  const current = revisions[revisions.length - 1];
  if (!current) throw invalid("Variant has no revision yet");
  return current;
}

/** New revision (+ optional submit). Returns the revision and, when submitted, the variant. */
async function writeRevision(
  actor: Actor,
  variantId: string,
  input: RevisionInput,
  opts: { taskId?: string; submit?: boolean; comment?: string | null },
): Promise<{ revision: RevisionDTO; variant: VariantDTO | null }> {
  const workflow = service("workflow");
  const revision = await workflow.addRevision(actor, variantId, input, { taskId: opts.taskId, submitVideoBuild: opts.submit });
  const variant = opts.submit
    ? await workflow.submitForReview(actor, variantId, { taskId: opts.taskId, comment: opts.comment ?? undefined })
    : null;
  return { revision, variant };
}

// ---- schema fragments ------------------------------------------------------------------------

const revisionProps = {
  content: { type: "string", description: "Post text exactly as it should appear on the platform (platform's markup)." },
  title: { type: ["string", "null"], maxLength: 500, description: "Title, for platforms that have one (articles, Dzen, VC…)." },
  mediaIds: {
    type: "array",
    items: idItemSchema,
    description: "Media ids (from `openpost.content.media.uploadSlot` after the PUT) in display order.",
  },
  note: { type: ["string", "null"], description: "Your note to the reviewer: what you did / changed and why." },
  exec: {
    type: ["object", "null"],
    description:
      "What wrote this text: { harness, model, effort }. Omit with taskId — the exec you sent in `openpost.tasks.plan` is used.",
    properties: {
      harness: { type: ["string", "null"], maxLength: 40 },
      model: { type: ["string", "null"], maxLength: 200 },
      effort: { type: ["string", "null"], enum: ["low", "medium", "high", "xhigh", null] },
    },
    additionalProperties: false,
  },
  video: {
    type: ["object", "null"],
    description:
      "Video posts: edit data shown on the reviewer's timeline, times in seconds. `scenes` let the human say «scene 3», " +
      "`subtitles` are checked against the picture. Omit on a text-only edit to keep the previous ones.",
    properties: {
      scenes: {
        type: "array",
        items: {
          type: "object",
          properties: { start: { type: "number", minimum: 0 }, end: { type: "number", minimum: 0 }, label: { type: "string" } },
          required: ["start", "end", "label"],
          additionalProperties: false,
        },
      },
      subtitles: {
        type: "array",
        items: {
          type: "object",
          properties: { start: { type: "number", minimum: 0 }, end: { type: "number", minimum: 0 }, text: { type: "string" } },
          required: ["start", "end", "text"],
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
};

const formatSchema = {
  type: "string",
  enum: [...VARIANT_FORMATS],
  description: FORMAT_GUIDE + " The account's formats are in the task's `accounts[].formats`.",
};

const variantItemSchema = {
  type: "object",
  properties: {
    accountId: { ...idSchema("Account"), description: "Target account (platform) — one of the task's accounts." },
    format: formatSchema,
    scheduledAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "Desired publish time for this platform (ISO 8601). Omit to use the publication's.",
    },
    ...revisionProps,
  },
  required: ["accountId", "content"],
  additionalProperties: false,
};

const submitSchema = (dflt: boolean) => ({
  type: "boolean",
  default: dflt,
  description: dflt
    ? "true (default) → straight to the human review queue (pending_review); false → stays a draft."
    : "true → also submit the variant for human review (pending_review) right after saving.",
});

const taskIdProp = {
  ...idSchema("Task"),
  description: "The task you hold and are answering (from claim). Required while working on a revise task.",
};

export const contentTools: IMcpTool[] = [
  defineTool({
    name: "openpost.content.publications.create",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Answer a `generate` task: create a publication (one idea) with one variant per account, each starting at " +
      "revision #1. Write each variant for its platform (length, tone, markup per `accounts[].postingDescription`, " +
      "the topic's prompt and the project's agentPrompt). Upload media first (`media.uploadSlot` + PUT) and pass the " +
      "ids in `mediaIds`. With `submit` (default true) the variants go to the human review queue. `projectId` and " +
      "`topicId` default to the task's. Then call `openpost.tasks.complete` with the taskId. A human approves each " +
      "variant separately; you never approve.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { ...idSchema("Task"), description: "The generate task you hold (recommended: links the publication to it)." },
        projectId: { ...idSchema("Project"), description: "Project; defaults to the task's project." },
        name: { type: "string", maxLength: 255, description: "Internal name of the publication (the idea), e.g. `New winter menu`." },
        topicId: { ...idItemSchema, type: ["string", "null"], description: "Topic id; defaults to the task's topic." },
        scheduledAt: { type: ["string", "null"], format: "date-time", description: "Desired publish time for all variants (ISO 8601)." },
        variants: { type: "array", minItems: 1, items: variantItemSchema, description: "One entry per account (platform)." },
        submit: submitSchema(true),
      },
      required: ["name", "variants"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const workflow = service("workflow");
      const taskId = uuid(p, "taskId") ?? null;
      let projectId = uuid(p, "projectId");
      let topicId = uuid(p, "topicId", { nullable: true });
      if (taskId && (!projectId || topicId === undefined)) {
        const context = await workflow.getTask(actor, taskId);
        projectId ??= context.task.projectId;
        if (topicId === undefined) topicId = context.topic?.id ?? null;
      }
      if (!projectId) throw invalid("projectId is required (or pass taskId)");
      if (!Array.isArray(p.variants) || p.variants.length === 0) throw invalid("variants must be a non-empty array");
      const variants = p.variants.map((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) throw invalid(`variants[${index}] must be an object`);
        const v = item as Params;
        return {
          accountId: uuid(v, "accountId", { required: true }),
          format: oneOf(v, "format", VARIANT_FORMATS) ?? null,
          scheduledAt: dateParam(v, "scheduledAt") ?? null,
          revision: revisionOf(v, `variants[${index}].`),
        };
      });
      return workflow.createPublication(actor, {
        projectId,
        name: str(p, "name", { required: true, max: 255 }),
        topicId: topicId ?? null,
        scheduledAt: dateParam(p, "scheduledAt") ?? null,
        taskId,
        variants,
        submit: bool(p, "submit") ?? true,
      });
    },
  }),

  defineTool({
    name: "openpost.content.publications.get",
    group: GROUP,
    description:
      "A publication with all its variants: status of each (draft, generating, pending_review, changes_requested, " +
      "approved, rejected, publishing, published, failed, cancelled), current revision, open task, published link. " +
      "`rollup` is the overall state derived from the variants.",
    inputSchema: {
      type: "object",
      properties: { publicationId: idSchema("Publication") },
      required: ["publicationId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").getPublication(actor, uuid(p, "publicationId", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.content.publications.update",
    group: GROUP,
    description: "Update a publication's `name` and/or `topicId` (rubric; pass null to clear) without resetting variant approvals.",
    inputSchema: {
      type: "object",
      properties: {
        publicationId: idSchema("Publication"),
        name: { type: "string", minLength: 1, maxLength: 255 },
        topicId: { type: ["string", "null"], description: "Topic (rubric) UUID, or null to clear." },
      },
      required: ["publicationId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const patch: { name?: string; topicId?: string | null } = {};
      if (p.name !== undefined) patch.name = str(p, "name", { required: true, max: 255 });
      if (Object.prototype.hasOwnProperty.call(p, "topicId") && p.topicId !== undefined) {
        patch.topicId = p.topicId === null ? null : uuid(p, "topicId");
      }
      return service("workflow").updatePublication(actor, uuid(p, "publicationId", { required: true })!, patch);
    },
  }),

  defineTool({
    name: "openpost.content.publications.continue",
    group: GROUP,
    description:
      "After a human approved the prototype (publications.get → prototype.approved): create the `generate` task for some of " +
      "prototype.waitingAccountIds. Which platforms come next is the human's choice: call it only when they told you.",
    inputSchema: {
      type: "object",
      properties: { publicationId: idSchema("Publication"), accountIds: { type: "array", items: idItemSchema, minItems: 1 } },
      required: ["publicationId", "accountIds"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").continuePrototype(actor, uuid(p, "publicationId", { required: true })!, idList(p, "accountIds") ?? []);
    },
  }),

  defineTool({
    name: "openpost.content.variants.add",
    group: GROUP,
    description:
      "Add a variant for another account (platform) to an existing publication, starting at revision #1 " +
      "(e.g. a generate task with `publicationId` set). One live variant per account and format: CONFLICT if it exists — then use " +
      "`variants.upsert` on that variant instead.",
    inputSchema: {
      type: "object",
      properties: {
        publicationId: idSchema("Publication"),
        accountId: idSchema("Account"),
        format: formatSchema,
        ...revisionProps,
        submit: submitSchema(true),
      },
      required: ["publicationId", "accountId", "content"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").addVariant(
        actor,
        uuid(p, "publicationId", { required: true }),
        uuid(p, "accountId", { required: true }),
        revisionOf(p),
        { submit: bool(p, "submit") ?? true, format: oneOf(p, "format", VARIANT_FORMATS) ?? null },
      );
    },
  }),

  defineTool({
    name: "openpost.content.variants.setFormat",
    group: GROUP,
    description:
      "Change what a variant is on its platform (post / short / video / story / video_note), e.g. when the task " +
      "asks for a Short. A change creates a new revision. Re-read it before submitting and respect the assigned format. Only before approval (draft, generating, pending_review, changes_requested); else CONFLICT. " +
      FORMAT_GUIDE,
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant"), format: formatSchema },
      required: ["variantId", "format"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").setVariantFormat(actor, uuid(p, "variantId", { required: true }), oneOf(p, "format", VARIANT_FORMATS, { required: true })!);
    },
  }),

  defineTool({
    name: "openpost.content.variants.readiness",
    group: GROUP,
    description:
      "Check a variant before submitting: does the content fit its format (one vertical video for a short, one " +
      "photo/video for a story…) and, when OpenPost's bot sends it, may the bot post this format. Returns `ok` and " +
      "`checks` [{group: content|delivery, ok, level: error|warning|info, text}] in Russian. Fix the error-level ones.",
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant") },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      await service("workflow").listRevisions(actor, variantId); // access check
      return variantReadiness(variantId);
    },
  }),

  defineTool({
    name: "openpost.content.variants.upsert",
    group: GROUP,
    description:
      "Write a new revision of a variant (revisions are immutable; this never edits an old one). Use it for a `revise` " +
      "task: read `lastFeedback` from the task context, fix the post, call this with `taskId` and `submit: true` — " +
      "that sends it back to review and closes the revise task. For a video build task (`task.payload.videoBuild`), " +
      "attach the rendered video in `mediaIds` matching `frame` and `durationSec` and call with `taskId` and `submit: true`. " +
      "Omitted fields are copied from the current revision (`mediaIds: []` clears media). A new revision of an approved " +
      "variant resets the approval. Returns `revision` and, when submitted, the updated `variant`.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        taskId: taskIdProp,
        ...revisionProps,
        submit: submitSchema(false),
        comment: { type: "string", description: "With submit: a comment for the reviewer in the journal." },
      },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      const content = contentParam(p);
      const title = str(p, "title", { nullable: true, max: 500 });
      const mediaIds = idList(p, "mediaIds");
      if (content === undefined && title === undefined && mediaIds === undefined && p.video === undefined) {
        throw invalid("Nothing to change: give content, title, mediaIds or video");
      }
      const current = await currentRevisionOf(actor, variantId);
      return writeRevision(
        actor,
        variantId,
        {
          content: content ?? current.content,
          title: title === undefined ? current.title : title,
          mediaIds: mediaIds ?? current.mediaIds,
          note: str(p, "note", { nullable: true }) ?? null,
          video: p.video,
          exec: p.exec,
        },
        { taskId: uuid(p, "taskId") ?? undefined, submit: bool(p, "submit") ?? false, comment: str(p, "comment", { nullable: true }) },
      );
    },
  }),

  defineTool({
    name: "openpost.content.variants.history",
    group: GROUP,
    description:
      "History of a variant: all `revisions` (number, content, media, author, note) and the `events` journal " +
      "(submitted, approved, changes_requested with the reviewer's comment, published…), oldest first.",
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant") },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      const workflow = service("workflow");
      const [revisions, events] = await Promise.all([workflow.listRevisions(actor, variantId), workflow.listEvents(actor, variantId)]);
      return { variantId, revisions, events };
    },
  }),

  defineTool({
    name: "openpost.content.media.uploadSlot",
    group: GROUP,
    description:
      "Reserve an upload for one file (image/video/audio/pdf) and get `uploadUrl`. The file bytes are NOT sent in JSON or " +
      "through MCP: send them with an HTTP `PUT <OpenPost base URL><uploadUrl>` (e.g. `/api/agent/v1/uploads/<mediaId>` on " +
      "the same host as /mcp), with the same `Authorization: Bearer <your opw_ key>` header, `Content-Type` equal to " +
      "`mimeType`, and the raw bytes as the body. Example: `curl -X PUT -H \"Authorization: Bearer $KEY\" " +
      "-H \"Content-Type: image/png\" --data-binary @cover.png https://<host>/api/agent/v1/uploads/<mediaId>`. " +
      "Max `maxBytes`, valid until `expiresAt`, one PUT per slot. After the PUT answers 200, use `mediaId` in " +
      "`mediaIds` (publications.create / variants.upsert / media.attach) or as a publish screenshot. " +
      "Allowed: image/jpeg, image/png, image/webp, image/gif, image/svg+xml, video/mp4, video/webm, video/quicktime, application/pdf.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: idSchema("Project"),
        name: { type: "string", maxLength: 255, description: "File name, e.g. `cover.png`." },
        mimeType: { type: "string", description: "MIME type of the file, e.g. `image/png`; the PUT Content-Type must match." },
        size: { type: "integer", minimum: 0, description: "Size in bytes if known (rejected early when over the limit)." },
        generationPrompt: { type: ["string", "null"], description: "The prompt you generated the image/video with, if any." },
      },
      required: ["projectId", "name", "mimeType"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const size = p.size === undefined || p.size === null ? undefined : Number(p.size);
      if (size !== undefined && (!Number.isInteger(size) || size < 0)) throw invalid("size must be a non-negative integer");
      const slot = await service("media").createUploadSlot(actor, {
        projectId: uuid(p, "projectId", { required: true }),
        name: str(p, "name", { required: true, max: 255 }),
        mimeType: str(p, "mimeType", { required: true }),
        size,
        generationPrompt: str(p, "generationPrompt", { nullable: true }) ?? null,
      });
      return {
        ...slot,
        headers: { Authorization: "Bearer <your key>", "Content-Type": str(p, "mimeType", { required: true }) },
        next: `PUT the raw bytes to ${slot.uploadUrl} (same host as /mcp), then use mediaId ${slot.mediaId}.`,
      };
    },
  }),

  defineTool({
    name: "openpost.content.media.attach",
    group: GROUP,
    description:
      "Add media (already uploaded, same project) to a variant: writes a new revision with the current text and " +
      "mediaIds + the given ids appended (already attached ids are kept in place). Like any new revision, it resets " +
      "an approval. Returns `revision` (and `variant` when submit:true).",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        mediaIds: { type: "array", minItems: 1, items: idItemSchema, description: "Media ids to add, in order." },
        taskId: taskIdProp,
        note: revisionProps.note,
        submit: submitSchema(false),
      },
      required: ["variantId", "mediaIds"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      const ids = idList(p, "mediaIds");
      if (!ids?.length) throw invalid("mediaIds must list at least one id");
      const current = await currentRevisionOf(actor, variantId);
      return writeRevision(
        actor,
        variantId,
        {
          content: current.content,
          title: current.title,
          mediaIds: [...current.mediaIds, ...ids.filter((id) => !current.mediaIds.includes(id))],
          note: str(p, "note", { nullable: true }) ?? null,
        },
        { taskId: uuid(p, "taskId") ?? undefined, submit: bool(p, "submit") ?? false },
      );
    },
  }),

  defineTool({
    name: "openpost.content.media.detach",
    group: GROUP,
    description:
      "Remove media from a variant: writes a new revision with the current text and mediaIds minus the given ids " +
      "(the files stay in the library). VALIDATION if none of them is attached. Resets an approval like any new revision.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        mediaIds: { type: "array", minItems: 1, items: idItemSchema, description: "Media ids to remove." },
        taskId: taskIdProp,
        note: revisionProps.note,
        submit: submitSchema(false),
      },
      required: ["variantId", "mediaIds"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      const ids = idList(p, "mediaIds");
      if (!ids?.length) throw invalid("mediaIds must list at least one id");
      const current = await currentRevisionOf(actor, variantId);
      const mediaIds = current.mediaIds.filter((id) => !ids.includes(id));
      if (mediaIds.length === current.mediaIds.length) throw invalid("None of these media is attached to the variant");
      return writeRevision(
        actor,
        variantId,
        { content: current.content, title: current.title, mediaIds, note: str(p, "note", { nullable: true }) ?? null },
        { taskId: uuid(p, "taskId") ?? undefined, submit: bool(p, "submit") ?? false },
      );
    },
  }),

  defineTool({
    name: "openpost.content.media.get",
    group: GROUP,
    description:
      "One media file: name, kind, mimeType, size, status (`pending` until the PUT arrives, then `ready`), url. " +
      "Video / audio also get `av` once processed: durationSec, width, height, fps, hasAudio (see `openpost.video.probe`).",
    inputSchema: {
      type: "object",
      properties: { mediaId: idSchema("Media") },
      required: ["mediaId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("media").get(actor, uuid(p, "mediaId", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.content.media.list",
    group: GROUP,
    description: "The project's media library (ready files, newest first) — reuse existing images instead of uploading again.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: idSchema("Project"),
        kind: { type: "string", enum: [...MEDIA_KINDS], description: "image | video | audio | other." },
        ...pagingSchema,
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      return service("media").list(actor, {
        projectId: uuid(p, "projectId", { required: true }),
        kind: oneOf(p, "kind", MEDIA_KINDS),
        limit,
        offset,
      });
    },
  }),

  defineTool({
    name: "openpost.content.variants.adaptPreview",
    group: GROUP,
    description:
      "What `openpost.content.variants.adapt` would carry into a new platform: the base variant (the closest approved one by language and " +
      "format) and a list of items — closed edits and chunks from ALL the publication's other platforms and the project's auto chunks. " +
      "Each item: key (`chunk:<id>` | `edit:<id>`), title, detail, from (platforms), include (default), reason (why skipped, or a remark), " +
      "translate (written for another language: its text goes into the target's language). Return version as expectedPlanVersion on adapt. Nothing is created.",
    inputSchema: {
      type: "object",
      properties: {
        publicationId: idSchema("Publication"),
        accountId: idSchema("Account"),
        format: { type: "string", enum: [...VARIANT_FORMATS], description: "Format on the target platform (default: its first)." },
        variantId: { ...idSchema("Variant"), description: "Base variant (default: the closest approved)." },
      },
      required: ["publicationId", "accountId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const publicationId = uuid(p, "publicationId", { required: true });
      await service("workflow").getPublication(actor, publicationId);
      return buildAdaptPlan({ publicationId, accountId: uuid(p, "accountId", { required: true }), format: oneOf(p, "format", VARIANT_FORMATS) ?? null, sourceVariantId: uuid(p, "variantId") ?? null, approvedOnly: actor.type === "agent" });
    },
  }),

  defineTool({
    name: "openpost.content.variants.adapt",
    group: GROUP,
    description:
      "Add another platform to a publication and queue the rework: a new draft variant for `accountId` from the base variant's approved " +
      "version, and its `revise` task (translate into the account's language, reframe video and pictures, follow `note`). The task also " +
      "carries what the publication's other platforms already agreed: their closed edits (translated to the language) and chunks, " +
      "see openpost.content.variants.adaptPreview; turn items off with `exclude`, on with `include`. Also the way to launch a reformat. " +
      "For a reframe on a platform the publication already has, use openpost.tasks.create (type revise, variantId).",
    inputSchema: {
      type: "object",
      properties: {
        publicationId: { ...idSchema("Publication"), description: "Optional when `variantId` is given." },
        variantId: { ...idSchema("Variant"), description: "Base variant (default: the closest approved one)." },
        accountId: idSchema("Account"),
        format: { type: "string", enum: [...VARIANT_FORMATS], description: "Format on the target platform (default: its first)." },
        expectedPlanVersion: { type: "string", maxLength: 128, description: "Pass adaptPreview.version with its source.variantId. On conflict, preview again." },
        translate: { type: "boolean", description: "Adapt into the account's language. Default: true when it differs from the source's." },
        frame: { type: "string", enum: Object.keys(REFRAMES), description: "Remake video and pictures into this aspect ratio." },
        convert: { type: "string", enum: Object.keys(CONVERSIONS), description: "Change the media kind: video = make a video out of the pictures (e.g. for a short / clip), photo = pictures out of the video." },
        note: { type: "string", maxLength: 4000, description: "Extra wishes for the rework." },
        include: { type: "array", items: { type: "string" }, description: "Item keys from adaptPreview to turn on though skipped by default." },
        exclude: { type: "array", items: { type: "string" }, description: "Item keys from adaptPreview to leave out of the task." },
        assignedWorkerId: { ...idSchema("Worker"), description: "Only this worker may claim the task." },
      },
      required: ["accountId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const accountId = uuid(p, "accountId", { required: true });
      let publicationId = uuid(p, "publicationId");
      const variantId = uuid(p, "variantId");
      if (!publicationId) {
        if (!variantId) throw invalid("Give publicationId or variantId");
        const row = await PostVariantModel.findByPk(variantId, { attributes: ["publicationId"] });
        if (!row) throw invalid("Unknown variant");
        publicationId = String(row.publicationId);
      }
      const keys = (key: string): string[] => (Array.isArray(p[key]) ? (p[key] as unknown[]).filter((x): x is string => typeof x === "string") : []);
      try {
        const { variant, task } = await adaptPublication(service("workflow"), actor, {
          publicationId,
          accountId,
          format: oneOf(p, "format", VARIANT_FORMATS) ?? null,
          sourceVariantId: variantId ?? null,
          expectedPlanVersion: str(p, "expectedPlanVersion", { max: 128 }) ?? null,
          translate: bool(p, "translate") ?? null,
          frame: oneOf(p, "frame", Object.keys(REFRAMES) as Reframe[]) ?? null,
          convert: oneOf(p, "convert", Object.keys(CONVERSIONS) as Conversion[]) ?? null,
          note: str(p, "note") || null,
          include: keys("include"),
          exclude: keys("exclude"),
          assignedWorkerId: uuid(p, "assignedWorkerId") ?? null,
        });
        return { variant, task };
      } catch (error) {
        if (error instanceof Error && error.message === "NOTHING_TO_ADAPT") {
          throw invalid("Nothing to adapt: give translate, frame, convert, note or leave some edits/chunks on (a plain copy is openpost.content.variants.add)");
        }
        throw error;
      }
    },
  }),

  defineTool({
    name: "openpost.content.variants.setSchedule",
    group: GROUP,
    description:
      "Set when a variant goes out (null = the publication's time). Does not touch the approval. A post already queued on " +
      "the platform cannot be moved (only a human can take it back).",
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant"), scheduledAt: { type: ["string", "null"], format: "date-time" } },
      required: ["variantId", "scheduledAt"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      const raw = str(p, "scheduledAt", { nullable: true });
      if (raw === undefined) throw invalid("scheduledAt is required (null clears it)");
      const scheduledAt = raw === null ? null : new Date(raw);
      if (scheduledAt && Number.isNaN(scheduledAt.getTime())) throw invalid("scheduledAt must be an ISO 8601 date");
      return service("workflow").setVariantSchedule(actor, variantId, scheduledAt);
    },
  }),

  defineTool({
    name: "openpost.content.variants.cancel",
    group: GROUP,
    description:
      "Drop a variant (not a published one). Its open tasks are cancelled; a post already queued on the platform gets an " +
      "`unschedule` task. Cannot be undone.",
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant"), comment: { type: "string", description: "Why (journal)." } },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").cancelVariant(actor, uuid(p, "variantId", { required: true }), str(p, "comment") || undefined);
    },
  }),

  defineTool({
    name: "openpost.content.media.delete",
    group: GROUP,
    description: "Delete a media file from the library. CONFLICT when a post revision or a screenshot uses it.",
    inputSchema: {
      type: "object",
      properties: { mediaId: idSchema("Media") },
      required: ["mediaId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const mediaId = uuid(p, "mediaId", { required: true });
      await service("media").remove(actor, mediaId);
      return { deleted: true, id: mediaId };
    },
  }),
];

