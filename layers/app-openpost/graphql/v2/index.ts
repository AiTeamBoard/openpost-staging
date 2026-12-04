import { chunkMutations, chunkQueries, chunkTypes } from "./chunks.js";
import { configMutations, configQueries, configTypes } from "./config.js";
import { contentMutations, contentQueries, contentTypes } from "./content.js";
import type { Resolver } from "./context.js";
import { videoMutations, videoQueries, videoTypes } from "./video.js";

/**
 * OpenPost v2 GraphQL: a thin adapter over getServices() for the v2 UI (user session only).
 *
 * Wiring (layers/app-openpost/index.ts):
 *  - customTypes += OPENPOST_V2_GRAPHQL_TYPES (SDL with `extend type Query/Mutation`);
 *  - the resolvers go into app-graphql's customResolvers (next to buildGuardedMutations()),
 *    because customQueries/customMutations cannot declare arguments.
 */
export { OPENPOST_V2_GRAPHQL_TYPES, OPENPOST_V2_SDL } from "./schema.js";

export const OPENPOST_V2_QUERIES: Record<string, Resolver> = { ...configQueries, ...chunkQueries, ...contentQueries, ...videoQueries };
export const OPENPOST_V2_MUTATIONS: Record<string, Resolver> = { ...configMutations, ...chunkMutations, ...contentMutations, ...videoMutations };

/** One customResolvers entry: { Query, Mutation, <Type>: field resolvers }. */
export function buildV2Resolvers(): Record<string, Record<string, Resolver>> {
  return {
    Query: { ...OPENPOST_V2_QUERIES },
    Mutation: { ...OPENPOST_V2_MUTATIONS },
    ...configTypes,
    ...contentTypes,
    // field resolvers of the same type are merged, not replaced
    Variant: { ...contentTypes.Variant, ...videoTypes.Variant },
    Media: videoTypes.Media,
    Chunk: chunkTypes.Chunk,
    ContentPlan: { ...configTypes.ContentPlan, ...chunkTypes.ContentPlan },
  };
}

export const OPENPOST_V2_RESOLVERS = buildV2Resolvers();
