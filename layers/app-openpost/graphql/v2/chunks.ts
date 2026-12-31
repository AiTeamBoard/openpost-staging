import { ChunkModel, ChunkVersionModel } from "../../models/Chunk.js";
import {
  chunkDTO,
  chunkIdsInput,
  chunkVersionDTO,
  createChunk,
  deleteChunk,
  pickChunks,
  resolvePins,
  saveChunk,
  setCurrentChunkVersion,
  type ChunkDTO,
} from "../../services/chunks.js";
import { findTopic } from "../../services/topics.js";
import { WorkflowError, notFound, type UserActor } from "../../services/workflow/contracts.js";
import { authed, id, ids, optId, services, type Resolver } from "./context.js";
import type { PlanDTO } from "./mappers.js";

/** «Чанки» for the UI: list, edit (a content change = a new version), roll back, preview for a new task. */

async function loadChunk(actor: UserActor, chunkId: string): Promise<ChunkModel> {
  const row = await ChunkModel.findByPk(chunkId);
  if (!row) throw notFound("Chunk");
  try {
    await services().access.assertProject(actor, String(row.projectId));
  } catch (e) {
    if (e instanceof WorkflowError) throw notFound("Chunk");
    throw e;
  }
  return row;
}

const input = (args: Record<string, unknown>) => (args.input ?? {}) as Record<string, unknown>;

export const chunkQueries: Record<string, Resolver> = {
  chunks: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const where: Record<string, unknown> = { projectId };
    if (!args.includeInactive) where.isActive = true;
    const rows = await ChunkModel.findAll({ where, order: [["id", "ASC"]] });
    return Promise.all(rows.map((r) => chunkDTO(r)));
  }),

  chunk: authed(async (actor, args) => {
    try {
      return await chunkDTO(await loadChunk(actor, id(args.id)));
    } catch (e) {
      if (e instanceof WorkflowError && e.code === "NOT_FOUND") return null;
      throw e;
    }
  }),

  chunkPreview: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const postTypeId = optId(args.postTypeId, "postTypeId") ?? null;
    const topicId = optId(args.topicId, "topicId") ?? null;
    if (postTypeId != null) await findTopic(projectId, postTypeId, "postTypeId");
    const pins = await pickChunks(projectId, {
      topicId: topicId ?? postTypeId,
      postTypeId: postTypeId ?? topicId,
      accountIds: ids(args.accountIds, "accountIds") ?? [],
      explicitIds: (await chunkIdsInput(projectId, args.chunkIds ?? undefined)) ?? [],
    });
    return resolvePins(pins);
  }),
};

export const chunkMutations: Record<string, Resolver> = {
  createChunk: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    return chunkDTO(await createChunk(projectId, input(args), actor));
  }),

  updateChunk: authed(async (actor, args) => {
    const row = await loadChunk(actor, id(args.id));
    return chunkDTO(await saveChunk(row, input(args), actor));
  }),

  setChunkVersion: authed(async (actor, args) => {
    const row = await loadChunk(actor, id(args.id));
    await setCurrentChunkVersion(row, Number(args.version));
    return chunkDTO(row);
  }),

  deleteChunk: authed(async (actor, args) => {
    await deleteChunk(await loadChunk(actor, id(args.id)));
    return true;
  }),
};

export const chunkTypes: Record<string, Record<string, Resolver>> = {
  Chunk: {
    versions: authed(async (_actor, _args, c: ChunkDTO) => {
      const rows = await ChunkVersionModel.findAll({ where: { chunkId: c.id }, order: [["number", "DESC"]] });
      return Promise.all(rows.map(chunkVersionDTO));
    }),
  },
  ContentPlan: {
    chunks: authed(async (_actor, _args, p: PlanDTO) => {
      if (!p.chunkIds.length) return [];
      const rows = await ChunkModel.findAll({ where: { id: p.chunkIds, projectId: p.projectId }, order: [["id", "ASC"]] });
      return Promise.all(rows.map((r) => chunkDTO(r)));
    }),
  },
};
