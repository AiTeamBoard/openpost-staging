import type { IMcpTool } from "@nodeknit/app-mcp";
import { ChunkModel, ChunkVersionModel } from "../../models/Chunk.js";
import { CHUNK_KINDS, SOCIAL_NETWORKS, VARIANT_FORMATS } from "../../models/enums.js";
import { ProjectModel } from "../../models/Project.js";
import {
  CHUNK_RULES,
  addChunkVersion,
  chunkDTO,
  chunkIdsInput,
  chunkVersionDTO,
  createChunk,
  deleteChunk,
  pickChunks,
  resolvePins,
  setCurrentChunkVersion,
  updateChunk,
} from "../../services/chunks.js";
import { findTopic } from "../../services/topics.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { bool, defineTool, idSchema, int, idList, paging, pagingSchema, service, type Params, uuid, idItemSchema } from "../util.js";

/** Chunks («Чанки»): the project's ready pieces the agent gets with its tasks. services/chunks.ts. */

const GROUP = "openpost.chunks";
const GROUP_DESCRIPTION =
  "Chunks: ready-made pieces of a project — prompts, fixed texts, links, logos, stickers, music, intro/outro clips, " +
  "whole project templates (zip) — attached to tasks so every post comes out the same way. A chunk has a kind, " +
  "`required` (must be used) and, when `auto`, bindings (topics, post types, audiences, accounts, networks) that decide " +
  "which tasks get it; plans and tasks may also name chunks (chunkIds). Its content (text, usage, files) is versioned: " +
  "a generate task pins the current version, so later edits don't change it. Files are project media: upload with " +
  "openpost.content.media.uploadSlot (+ PUT), then pass mediaIds. In a task, the context's `chunks` + `chunkRules` say what to use.";

async function loadChunk(actor: Actor, id: string): Promise<ChunkModel> {
  const row = await ChunkModel.findByPk(id);
  if (!row) throw notFound("Chunk");
  await assertProject(actor, String(row.projectId));
  return row;
}

const idListSchema = (what: string) => ({ type: "array", items: idItemSchema, description: what });

const bindingsSchema = {
  type: "object",
  description:
    "Where an `auto` chunk applies. Every non-empty list must match; all empty = every task of the project. " +
    "topicIds / postTypeIds match the task; audienceIds / accountIds / networks / formats match its platforms (the chunk is then " +
    "for those platforms only). Replaces all bindings on update.",
  properties: {
    topicIds: idListSchema("Topics (openpost.topics), e.g. only announcements."),
    postTypeIds: idListSchema("Post types (openpost.postTypes)."),
    audienceIds: idListSchema("Audiences (openpost.audiences)."),
    accountIds: idListSchema("Accounts (platforms)."),
    networks: { type: "array", items: { type: "string", enum: [...SOCIAL_NETWORKS] }, description: "Networks, e.g. [\"vk\"]." },
    formats: {
      type: "array",
      items: { type: "string", enum: [...VARIANT_FORMATS] },
      description:
        "Variant formats: post, short (Reels / Shorts / Клипы), video, story, video_note (Telegram кружок). A platform whose format " +
        "isn't chosen yet still gets the chunk with `forFormats` — use it only in variants of those formats.",
    },
  },
  additionalProperties: false,
};

const metaSchema = {
  name: { type: "string", maxLength: 255, description: "e.g. `Логотип`, `Ссылки VK`, `Шаблон анонса (After Effects)`." },
  kind: {
    type: "string",
    enum: [...CHUNK_KINDS],
    description:
      "prompt — instructions; text — a fixed text to insert as is; link — links/contacts; logo, image, sticker — pictures; " +
      "audio — music/jingle/voice; video — intro/outro/insert clip; template — a project archive (zip) to start from; file — other.",
  },
  required: { type: "boolean", description: "true (default) = must be used; false = use when it fits." },
  auto: { type: "boolean", description: "true (default) = attached to every task its bindings match; false = only when a plan/task names it." },
  isActive: { type: "boolean", description: "false = archived: never attached." },
  bindings: bindingsSchema,
};

const contentSchema = {
  text: { type: ["string", "null"], description: "The content: a prompt, the exact text or links to insert, or what the files are." },
  usage: { type: ["string", "null"], description: "How and where to use it («логотип в правом нижнем углу, 10% ширины», «в конце ролика»)." },
  mediaIds: idListSchema("Files (project media ids, uploaded and ready), in order. Replaces the list."),
  note: { type: ["string", "null"], maxLength: 2000, description: "What changed (shown in the version history)." },
};

const rest = (p: Params) => {
  const { id: _id, projectId: _projectId, ...other } = p as Record<string, unknown>;
  return other;
};

export const chunksTools: IMcpTool[] = [
  defineTool({
    name: "openpost.chunks.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List chunks of one project (or of every accessible project), each with its current version's content and files.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's chunks. Omit for all accessible projects." },
        includeInactive: { type: "boolean", description: "Also archived chunks. Default false." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const where: Record<string, unknown> = { ...(await projectScope(actor, uuid(p, "projectId"))) };
      if (!bool(p, "includeInactive")) where.isActive = true;
      const { rows, count } = await ChunkModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: await Promise.all(rows.map((r) => chunkDTO(r))), total: count };
    },
  }),

  defineTool({
    name: "openpost.chunks.get",
    group: GROUP,
    description: "One chunk with its current version and the version history. `version` returns that version's content instead.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Chunk"), version: { type: "integer", minimum: 1, description: "Version number to read." } },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadChunk(actor, uuid(p, "id", { required: true }));
      const dto = await chunkDTO(row, { versions: true });
      const number = int(p, "version");
      if (number == null) return dto;
      const version = await ChunkVersionModel.findOne({ where: { chunkId: row.id, number } });
      if (!version) throw notFound("Chunk version");
      return { ...dto, version: await chunkVersionDTO(version) };
    },
  }),

  defineTool({
    name: "openpost.chunks.create",
    group: GROUP,
    description: "Create a chunk with version 1. It needs a text or at least one file (upload files first, pass mediaIds).",
    inputSchema: {
      type: "object",
      properties: { projectId: idSchema("Project"), ...metaSchema, ...contentSchema },
      required: ["projectId", "name"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = uuid(p, "projectId", { required: true });
      await assertProject(actor, projectId);
      if (!(await ProjectModel.findByPk(projectId, { attributes: ["id"] }))) throw notFound("Project");
      return chunkDTO(await createChunk(projectId, rest(p), actor), { versions: true });
    },
  }),

  defineTool({
    name: "openpost.chunks.update",
    group: GROUP,
    description:
      "Change what a chunk is and where it applies (name, kind, required, auto, isActive, bindings). " +
      "The content is changed only by openpost.chunks.addVersion.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Chunk"), ...metaSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadChunk(actor, uuid(p, "id", { required: true }));
      return chunkDTO(await updateChunk(row, rest(p)), { versions: true });
    },
  }),

  defineTool({
    name: "openpost.chunks.addVersion",
    group: GROUP,
    description:
      "New version of a chunk's content (e.g. an improved template). Fields not given are copied from the current version. " +
      "It becomes current: new tasks get it, tasks already created keep their version. Do it when a human asked for it.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Chunk"), ...contentSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadChunk(actor, uuid(p, "id", { required: true }));
      await addChunkVersion(row, rest(p), actor);
      return chunkDTO(row, { versions: true });
    },
  }),

  defineTool({
    name: "openpost.chunks.setCurrentVersion",
    group: GROUP,
    description: "Make an existing version current again (roll back or forward). New tasks get it.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Chunk"), version: { type: "integer", minimum: 1, description: "Version number." } },
      required: ["id", "version"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadChunk(actor, uuid(p, "id", { required: true }));
      await setCurrentChunkVersion(row, int(p, "version", { required: true }));
      return chunkDTO(row, { versions: true });
    },
  }),

  defineTool({
    name: "openpost.chunks.delete",
    group: GROUP,
    description: "Delete a chunk and its versions (its files stay in the media library). To stop using it, prefer update {isActive:false}.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Chunk") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadChunk(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      await deleteChunk(row);
      return { deleted: true, id };
    },
  }),

  defineTool({
    name: "openpost.chunks.forTask",
    group: GROUP,
    description:
      "The chunks pinned to a task, with content, files and the rules of use (the same as the context's `chunks` / `chunkRules`).",
    inputSchema: {
      type: "object",
      properties: { taskId: idSchema("Task") },
      required: ["taskId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const context = await service("workflow").getTask(actor, uuid(p, "taskId", { required: true }));
      return { taskId: context.task.id, chunks: context.chunks, chunkRules: context.chunkRules };
    },
  }),

  defineTool({
    name: "openpost.chunks.preview",
    group: GROUP,
    description: "Which chunks a new task with these settings would get (current versions). Nothing is created.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: idSchema("Project"),
        accountIds: idListSchema("The task's accounts."),
        topicId: idSchema("Topic"),
        postTypeId: idSchema("Post type"),
        chunkIds: idListSchema("Chunks named explicitly."),
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = uuid(p, "projectId", { required: true });
      await assertProject(actor, projectId);
      const postTypeId = uuid(p, "postTypeId") ?? null;
      const topicId = uuid(p, "topicId") ?? null;
      if (postTypeId != null) await findTopic(projectId, postTypeId, "postTypeId");
      const pins = await pickChunks(projectId, {
        topicId: topicId ?? postTypeId,
        postTypeId: postTypeId ?? topicId,
        accountIds: idList(p, "accountIds") ?? [],
        explicitIds: (await chunkIdsInput(projectId, p.chunkIds)) ?? [],
      });
      const chunks = await resolvePins(pins);
      return { chunks, chunkRules: chunks.length ? CHUNK_RULES : null };
    },
  }),
];
