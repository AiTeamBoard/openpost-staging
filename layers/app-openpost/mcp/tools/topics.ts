import type { IMcpTool } from "@nodeknit/app-mcp";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import { CONTENT_FORMATS } from "../../models/enums.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import {
  defineTool,
  defined,
  enumList,
  idSchema,
  int,
  invalid,
  iso,
  paging,
  pagingSchema,
  str,
  stringArray,
  type Params,
} from "../util.js";

/** Topics (RubricModel, "Темы"): announcement, case study, promo… each with its own prompt. */

const GROUP = "openpost.topics";
const GROUP_DESCRIPTION =
  "Topics of a project (announcement, case study, promo…): each has a prompt, the expected output and content formats. " +
  "Follow the topic's prompt when a task names it.";

export function topicDTO(row: RubricModel) {
  return {
    id: Number(row.id),
    projectId: Number(row.projectId),
    name: row.name,
    color: row.color ?? null,
    prompt: row.prompt ?? null,
    expectedOutput: row.expectedOutput ?? null,
    formats: stringArray(row.formats),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function loadTopic(actor: Actor, id: number): Promise<RubricModel> {
  const row = await RubricModel.findByPk(id);
  if (!row) throw notFound("Topic");
  await assertProject(actor, Number(row.projectId));
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "Topic name, e.g. `Announcement`, `Case study`." },
  color: { type: ["string", "null"], maxLength: 24, description: "UI color, e.g. `#3b82f6`." },
  prompt: { type: ["string", "null"], description: "Instructions for content of this topic." },
  expectedOutput: { type: ["string", "null"], description: "What a finished piece looks like (length, structure, call to action…)." },
  formats: {
    type: "array",
    items: { type: "string", enum: [...CONTENT_FORMATS] },
    description: "Content formats this topic produces.",
  },
};

function fieldsOf(p: Params) {
  return defined({
    name: str(p, "name", { max: 255 }) ?? undefined,
    color: str(p, "color", { nullable: true, max: 24 }),
    prompt: str(p, "prompt", { nullable: true }),
    expectedOutput: str(p, "expectedOutput", { nullable: true }),
    formats: enumList(p, "formats", CONTENT_FORMATS),
  });
}

export const topicsTools: IMcpTool[] = [
  defineTool({
    name: "openpost.topics.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List topics of one project, or of every project you can access.",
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
      const where = await projectScope(actor, int(p, "projectId"));
      const { rows, count } = await RubricModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: rows.map(topicDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.topics.create",
    group: GROUP,
    description: "Create a topic in a project.",
    inputSchema: {
      type: "object",
      properties: { projectId: idSchema("Project"), ...fieldsSchema },
      required: ["projectId", "name"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = int(p, "projectId", { required: true });
      await assertProject(actor, projectId);
      if (!(await ProjectModel.findByPk(projectId, { attributes: ["id"] }))) throw notFound("Project");
      const fields = fieldsOf(p);
      if (!fields.name) throw invalid("name is required");
      const row = await RubricModel.create({ formats: [], ...fields, projectId } as never);
      return topicDTO(row);
    },
  }),

  defineTool({
    name: "openpost.topics.update",
    group: GROUP,
    description: "Update a topic. Only the fields given change; `formats` replaces the whole list.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Topic"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadTopic(actor, int(p, "id", { required: true }));
      const fields = fieldsOf(p);
      if (!Object.keys(fields).length) throw invalid("Nothing to update: give at least one field");
      await row.update(fields);
      return topicDTO(row);
    },
  }),

  defineTool({
    name: "openpost.topics.delete",
    group: GROUP,
    description: "Delete a topic. Plans and publications that used it keep existing without a topic.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Topic") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadTopic(actor, int(p, "id", { required: true }));
      const id = Number(row.id);
      await row.destroy();
      return { deleted: true, id };
    },
  }),
];
