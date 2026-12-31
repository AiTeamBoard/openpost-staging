import { BINDINGS_SDL, bindingsQueries } from "./bindings.js";
import { ROUTING_SDL, routingMutations, routingQueries } from "./routing.js";
import { chunkMutations, chunkQueries, chunkTypes } from "./chunks.js";
import { configMutations, configQueries, configTypes } from "./config.js";
import { contentMutations, contentQueries, contentTypes } from "./content.js";
import { CONSULT_SDL, consultMutations, consultQueries } from "./consult.js";
import type { Resolver } from "./context.js";
import { noteMutations, noteQueries, NOTES_SDL } from "./notes.js";
import { statsAccountTypes, statsMutations, statsQueries, statsVariantTypes, STATS_SDL } from "./stats.js";
import { OPENPOST_V2_GRAPHQL_TYPES as CORE_TYPES } from "./schema.js";
import { videoMutations, videoQueries, videoTypes } from "./video.js";

/**
 * OpenPost v2 GraphQL: a thin adapter over getServices() for the v2 UI (user session only).
 *
 * Wiring (layers/app-openpost/index.ts):
 *  - customTypes += OPENPOST_V2_GRAPHQL_TYPES (SDL with `extend type Query/Mutation`);
 *  - the resolvers go into app-graphql's customResolvers (next to buildGuardedMutations()),
 *    because customQueries/customMutations cannot declare arguments.
 */
export { OPENPOST_V2_SDL } from "./schema.js";
export const OPENPOST_V2_GRAPHQL_TYPES: string[] = [...CORE_TYPES, NOTES_SDL, CONSULT_SDL, STATS_SDL, BINDINGS_SDL, ROUTING_SDL];

export const OPENPOST_V2_QUERIES: Record<string, Resolver> = { ...configQueries, ...chunkQueries, ...contentQueries, ...videoQueries, ...noteQueries, ...consultQueries, ...statsQueries, ...bindingsQueries, ...routingQueries };
export const OPENPOST_V2_MUTATIONS: Record<string, Resolver> = { ...configMutations, ...chunkMutations, ...contentMutations, ...videoMutations, ...noteMutations, ...consultMutations, ...statsMutations, ...routingMutations };

/** One customResolvers entry: { Query, Mutation, <Type>: field resolvers }. */
export function buildV2Resolvers(): Record<string, Record<string, Resolver>> {
  return {
    Query: { ...OPENPOST_V2_QUERIES },
    Mutation: { ...OPENPOST_V2_MUTATIONS },
    ...configTypes,
    ...contentTypes,
    // field resolvers of the same type are merged, not replaced
    Account: { ...configTypes.Account, ...statsAccountTypes },
    Variant: { ...contentTypes.Variant, ...videoTypes.Variant, ...statsVariantTypes },
    Media: videoTypes.Media,
    Chunk: chunkTypes.Chunk,
    ContentPlan: { ...configTypes.ContentPlan, ...chunkTypes.ContentPlan },
  };
}

export const OPENPOST_V2_RESOLVERS = buildV2Resolvers();
