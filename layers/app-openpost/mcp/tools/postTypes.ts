import type { IMcpTool } from "@nodeknit/app-mcp";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { PostTypeModel } from "../../models/PostType.js";
import { ProjectModel } from "../../models/Project.js";
import { createPostType, planAccountIds, postTypeDTO, updatePostType } from "../../services/postTypes.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { defineTool, idSchema, invalid, paging, pagingSchema, type Params, uuid, idItemSchema } from "../util.js";

/** Post types («Типы постов»): named platform sets of a project, e.g. «Анонс». */

const GROUP = "openpost.postTypes";
const GROUP_DESCRIPTION =
  "Post types of a project: a named set of platforms (accounts) and a description of the kind of post, e.g. «Анонс». " +
  "Tasks and plans may name one (TaskContext.postType): write every variant in its kind, in the language of the variant's account (its audience).";

async function loadPostType(actor: Actor, id: string): Promise<PostTypeModel> {
  const row = await PostTypeModel.findByPk(id);
  if (!row) throw notFound("Post type");
  await assertProject(actor, String(row.projectId));
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "e.g. `Анонс`, `Статья`." },
  description: { type: ["string", "null"], description: "What kind of post this is (tone, length, purpose)." },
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
    description: "List post types of one project, or of every project you can access.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's post types. Omit for all accessible projects." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const where = await projectScope(actor, uuid(p, "projectId"));
      const { rows, count } = await PostTypeModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: rows.map(postTypeDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.postTypes.create",
    group: GROUP,
    description: "Create a post type. The project's first post type becomes the default.",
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
      return postTypeDTO(await createPostType(projectId, input(p)));
    },
  }),

  defineTool({
    name: "openpost.postTypes.update",
    group: GROUP,
    description: "Update a post type. Only the fields given change. Plans bound to it follow the new platforms.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Post type"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPostType(actor, uuid(p, "id", { required: true }));
      if (!Object.keys(input(p)).length) throw invalid("Nothing to update: give at least one field");
      return postTypeDTO(await updatePostType(row, input(p)));
    },
  }),

  defineTool({
    name: "openpost.postTypes.delete",
    group: GROUP,
    description: "Delete a post type. Plans bound to it keep their current platforms.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Post type") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadPostType(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      for (const plan of await ContentPlanModel.findAll({ where: { postTypeId: id } })) {
        await plan.update({ accountIds: await planAccountIds(plan), postTypeId: null, excludedAccountIds: [] });
      }
      await row.destroy();
      return { deleted: true, id };
    },
  }),
];
