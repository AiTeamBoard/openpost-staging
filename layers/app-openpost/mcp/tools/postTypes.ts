import type { IMcpTool } from "@nodeknit/app-mcp";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import { createTopic, deleteTopic, postTypeViewDTO, updateTopic } from "../../services/topics.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { defineTool, idItemSchema, idSchema, invalid, paging, pagingSchema, type Params, uuid } from "../util.js";

/** Deprecated compatibility aliases over unified `rubrics` (`services/topics.ts`). Prefer `openpost.topics.*`. */

const GROUP = "openpost.postTypes";
const GROUP_DESCRIPTION =
  "Deprecated alias for `openpost.topics`: post types are unified with topics/rubrics in a single table. " +
  "Kept for backwards compatibility with older agents and `openpost-app`.";

async function loadPostType(actor: Actor, id: string): Promise<RubricModel> {
  const row = await RubricModel.findByPk(id);
  if (!row) throw notFound("Post type");
  await assertProject(actor, String(row.projectId));
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "e.g. `Анонс`, `Статья`." },
  description: { type: ["string", "null"], description: "What kind of post this is (stored as topic.prompt)." },
  accountIds: {
    type: "array",
    items: idItemSchema,
    description: "Accounts (platforms) of the same project. Replaces the whole list on update.",
  },
  variantFormats: {
    type: "object",
    additionalProperties: { type: "array", items: { type: "string" } },
    description: "Account ID to its ordered list of formats (e.g. post, short, story).",
  },
  isDefault: { type: "boolean", description: "Preselected in new posts and tasks; one per project." },
};

const input = (p: Params) => {
  const { id: _id, projectId: _projectId, ...rest } = p as Record<string, unknown>;
  return rest;
};

export const postTypesTools: IMcpTool[] = [
  defineTool({
    name: "openpost.postTypes.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "Deprecated alias for openpost.topics.list. Lists unified topics/rubrics in PostType format.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's items. Omit for all accessible projects." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const where = await projectScope(actor, uuid(p, "projectId"));
      const { rows, count } = await RubricModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: rows.map(postTypeViewDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.postTypes.create",
    group: GROUP,
    description: "Deprecated alias for openpost.topics.create. The project's first item becomes the default.",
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
      return postTypeViewDTO(await createTopic(projectId, input(p), { defaultIfFirst: true }));
    },
  }),

  defineTool({
    name: "openpost.postTypes.update",
    group: GROUP,
    description: "Deprecated alias for openpost.topics.update. Plans bound to it follow the new platforms.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Post type"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPostType(actor, uuid(p, "id", { required: true }));
      if (!Object.keys(input(p)).length) throw invalid("Nothing to update: give at least one field");
      return postTypeViewDTO(await updateTopic(row, input(p)));
    },
  }),

  defineTool({
    name: "openpost.postTypes.delete",
    group: GROUP,
    description: "Deprecated alias for openpost.topics.delete. Plans bound to it keep their resolved platforms.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Post type") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPostType(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      await deleteTopic(row);
      return { deleted: true, id };
    },
  }),
];
