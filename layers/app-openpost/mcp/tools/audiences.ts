import type { IMcpTool } from "@nodeknit/app-mcp";
import { AccountModel } from "../../models/Account.js";
import { AudienceModel } from "../../models/Audience.js";
import { ProjectModel } from "../../models/Project.js";
import { audienceDTO, createAudience, deleteAudience, updateAudience } from "../../services/audiences.js";
import { notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectScope } from "../access.js";
import { defineTool, idSchema, invalid, paging, pagingSchema, type Params, uuid } from "../util.js";

/** Audiences («Аудитории»): who the project's platforms speak to, e.g. «Англоговорящие рестораторы». */

const GROUP = "openpost.audiences";
const GROUP_DESCRIPTION =
  "Audiences of a project: who a group of platforms speaks to (e.g. «Англоговорящие рестораторы», «Интеграторы») " +
  "and in which language. An account belongs to one audience (accounts.audienceId) and posts in its language; " +
  "the task context gives each account its audience — write for those people.";

async function loadAudience(actor: Actor, id: string): Promise<AudienceModel> {
  const row = await AudienceModel.findByPk(id);
  if (!row) throw notFound("Audience");
  await assertProject(actor, String(row.projectId));
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "e.g. `Англоговорящие рестораторы`, `Интеграторы`." },
  description: { type: ["string", "null"], description: "Who they are, what matters to them, how to talk to them." },
  language: { type: ["string", "null"], description: "Language code: ru, en, es, pt-br… Changing it changes every account of the audience." },
};

const input = (p: Params) => {
  const { id: _id, projectId: _projectId, ...rest } = p as Record<string, unknown>;
  return rest;
};

async function withAccounts(row: AudienceModel) {
  const accounts = await AccountModel.findAll({ where: { audienceId: row.id }, attributes: ["id"], order: [["id", "ASC"]] });
  return { ...audienceDTO(row), accountIds: accounts.map((a) => String(a.id)) };
}

export const audiencesTools: IMcpTool[] = [
  defineTool({
    name: "openpost.audiences.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List audiences of one project, or of every project you can access, with their account ids.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project's audiences. Omit for all accessible projects." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const where = await projectScope(actor, uuid(p, "projectId"));
      const { rows, count } = await AudienceModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: await Promise.all(rows.map(withAccounts)), total: count };
    },
  }),

  defineTool({
    name: "openpost.audiences.create",
    group: GROUP,
    description: "Create an audience. Attach accounts to it with openpost.accounts.update {audienceId}.",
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
      return withAccounts(await createAudience(projectId, input(p)));
    },
  }),

  defineTool({
    name: "openpost.audiences.update",
    group: GROUP,
    description: "Update an audience. Only the fields given change; a new language applies to all its accounts.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Audience"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadAudience(actor, uuid(p, "id", { required: true }));
      if (!Object.keys(input(p)).length) throw invalid("Nothing to update: give at least one field");
      return withAccounts(await updateAudience(row, input(p)));
    },
  }),

  defineTool({
    name: "openpost.audiences.delete",
    group: GROUP,
    description: "Delete an audience. Its accounts stay, without an audience and without a language.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Audience") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const row = await loadAudience(actor, uuid(p, "id", { required: true }));
      const id = String(row.id);
      await deleteAudience(row);
      return { deleted: true, id };
    },
  }),
];
