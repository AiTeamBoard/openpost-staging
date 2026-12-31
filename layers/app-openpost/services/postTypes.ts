import type { RubricModel } from "../models/Rubric.js";
import {
  assertAccountsInProject,
  createTopic,
  deleteTopic,
  findTopic,
  planAccountIds,
  postFormatPlan,
  postTypeSnapshot,
  postTypeViewDTO,
  resolvePlanSelection,
  topicAccountIds,
  topicFields,
  updateTopic,
  type PostFormatPlan,
  type PostTypeViewDTO,
  type TopicFields,
} from "./topics.js";

/**
 * Compatibility alias over `services/topics.ts` (unified `rubrics` table).
 * Kept for existing callers, GraphQL `postTypes`, MCP `openpost.postTypes.*`, and `openpost-app`
 * until the mobile app migrates off `postTypes` and `v29` drops the legacy table.
 */

export { assertAccountsInProject, planAccountIds, postFormatPlan, postTypeSnapshot, resolvePlanSelection };
export type { PostFormatPlan };
export type PostTypeDTO = PostTypeViewDTO;
export type PostTypeFields = TopicFields;

export const postTypeFields = topicFields;
export const findPostType = (projectId: string, postTypeId: string, field = "postTypeId") => findTopic(projectId, postTypeId, field);
export const postTypeAccountIds = topicAccountIds;
export const createPostType = (projectId: string, input: Record<string, unknown>) =>
  createTopic(projectId, input, { defaultIfFirst: true });
export const updatePostType = (row: RubricModel, input: Record<string, unknown>) => updateTopic(row, input);
export const deletePostType = (row: RubricModel) => deleteTopic(row);
export const postTypeDTO = postTypeViewDTO;
