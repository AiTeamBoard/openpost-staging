import type { IMcpTool } from "@nodeknit/app-mcp";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import { CONTENT_FORMATS } from "../../models/enums.js";
import { createTopic, deleteTopic, topicDTO, updateTopic } from "../../services/topics.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { defineTool, idItemSchema, idSchema, invalid, paging, pagingSchema, type Params, uuid } from "../util.js";

/** Unified Topics / Rubrics (RubricModel, «Темы» / «Рубрики» — replaces separate PostTypes). */

export { topicDTO };

const GROUP = "openpost.topics";
const GROUP_DESCRIPTION =
  "Unified topics/rubrics of a project (formerly split across topics and post types): each has a color, prompt/description, " +
  "expected output, target platforms (`accountIds`), ordered per-account formats (`variantFormats`), audience routing rules, " +
  "and default flag (`isDefault`). Follow the topic's prompt when a task names it.";

async function loadTopic(actor: Actor, id: string): Promise<RubricModel> {
  const row = await RubricModel.findByPk(id);
  if (!row) throw notFound("Topic");
  await assertProject(actor, String(row.projectId));
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "Topic/rubric name, e.g. `Анонс`, `Case study`." },
  color: { type: ["string", "null"], maxLength: 24, description: "UI color, e.g. `#3b82f6`." },
  prompt: { type: ["string", "null"], description: "Instructions for content of this topic (also accepts `description`)." },
  description: { type: ["string", "null"], description: "Compatibility alias for `prompt`." },
  expectedOutput: { type: ["string", "null"], description: "What a finished piece looks like (length, structure, call to action…)." },
  formats: {
    type: "array",
    items: { type: "string", enum: [...CONTENT_FORMATS] },
    description: "Legacy content formats (prefer `variantFormats`).",
  },
  accountIds: {
    type: "array",
    items: idItemSchema,
    description: "Default target accounts (platforms) of the same project. Replaces the whole list on update.",
  },
  excludedAccountIds: {
    type: "array",
    items: idItemSchema,
    description: "Accounts permanently excluded from this topic when using audience routing rules.",
  },
  selectionMode: {
    type: "string",
    enum: ["accounts", "rules"],
    description: "`accounts` (explicit list) or `rules` (dynamic audience routing).",
  },
  audienceRules: {
    type: "array",
    items: { type: "object" },
    description: "Audience routing rules (OR across rows, AND inside each row).",
  },
  networkFormats: {
    type: "object",
    additionalProperties: { type: "array", items: { type: "string" } },
    description: "Default formats per network for rule-matched accounts.",
  },
  variantFormats: {
    type: "object",
    additionalProperties: { type: "array", items: { type: "string" } },
    description: "Account ID to its ordered list of formats (e.g. post, short, video, story, video_note).",
  },
  mediaPresets: {
    type: "array",
    items: { type: "string" },
    description: "Deliverables requested for first review (`text`, `image`, `video`).",
  },
  isDefault: { type: "boolean", description: "Preselected in new posts and tasks; at most one per project." },
};

const input = (p: Params) => {
  const { id: _id, projectId: _projectId, ...rest } = p as Record<string, unknown>;
  return rest;
};

export const topicsTools: IMcpTool[] = [
  defineTool({
    name: "openpost.topics.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List topics/rubrics of one project, or of every project you can access.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's topics. Omit for all accessible projects." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const where = await projectScope(actor, uuid(p, "projectId"));
      const { rows, count } = await RubricModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: rows.map(topicDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.topics.create",
    group: GROUP,
    description: "Create a topic/rubric in a project.",
    inputSchema: {
      type: "object",
      properties: { projectId: idSchema("Project"), ...fieldsSchema },
      required: ["projectId", "name"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = uuid(p, "projectId", { required: true });
      await assertProject(actor, projectId);
      if (!(await ProjectModel.findByPk(projectId, { attributes: ["id"] }))) throw notFound("Project");
      return topicDTO(await createTopic(projectId, input(p)));
    },
  }),

  defineTool({
    name: "openpost.topics.update",
    group: GROUP,
    description: "Update a topic/rubric. Only the fields given change; arrays replace the whole list. Plans inheriting its platforms follow edits.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Topic"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadTopic(actor, uuid(p, "id", { required: true }));
      if (!Object.keys(input(p)).length) throw invalid("Nothing to update: give at least one field");
      return topicDTO(await updateTopic(row, input(p)));
    },
  }),

  defineTool({
    name: "openpost.topics.delete",
    group: GROUP,
    description: "Delete a topic/rubric. Plans inheriting its platforms keep their resolved accounts.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Topic") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadTopic(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      await deleteTopic(row);
      return { deleted: true, id };
    },
  }),
];
