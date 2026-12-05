import type { IMcpTool } from "@nodeknit/app-mcp";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { ProjectModel } from "../../models/Project.js";
import { RubricModel } from "../../models/Rubric.js";
import { forbidden, notFound, type Actor } from "../../services/workflow/contracts.js";
import { assertProject, projectIdsFor } from "../access.js";
import { defineTool, defined, idSchema, invalid, iso, pagingSchema, paging, service, str, validTimezone, type Params, uuid } from "../util.js";
import { accountDTO } from "./accounts.js";
import { planDTO } from "./plans.js";
import { topicDTO } from "./topics.js";

const GROUP = "openpost.projects";
const GROUP_DESCRIPTION =
  "Projects: a brand/business with its platforms (accounts), topics and content plans. " +
  "The project's agentPrompt is your main brief: tone, audience, what not to do.";

export function projectDTO(row: ProjectModel) {
  return {
    id: String(row.id),
    name: row.name,
    description: row.description ?? null,
    agentPrompt: row.agentPrompt ?? null,
    timezone: row.timezone,
    ownerId: row.ownerId === null || row.ownerId === undefined ? null : Number(row.ownerId),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export async function loadProject(actor: Actor, id: string): Promise<ProjectModel> {
  await assertProject(actor, id);
  const row = await ProjectModel.findByPk(id);
  if (!row) throw notFound("Project");
  return row;
}

const fieldsSchema = {
  name: { type: "string", maxLength: 255, description: "Project name, e.g. the brand or business name." },
  description: { type: ["string", "null"], description: "What the project is about (for humans and agents)." },
  agentPrompt: {
    type: ["string", "null"],
    description: "Main brief for the agent: tone of voice, audience, banned topics, style rules. Applies to every task of the project.",
  },
  timezone: {
    type: "string",
    description: "IANA timezone, e.g. `Europe/Moscow`. Content plan crons are evaluated in it.",
    example: "Europe/Moscow",
  },
};

function fieldsOf(p: Params) {
  const timezone = str(p, "timezone", { max: 128 });
  if (timezone !== undefined && timezone !== null && !validTimezone(timezone)) {
    throw invalid(`timezone '${timezone}' is not a valid IANA timezone`);
  }
  return defined({
    name: str(p, "name", { max: 255 }) ?? undefined,
    description: str(p, "description", { nullable: true }),
    agentPrompt: str(p, "agentPrompt", { nullable: true }),
    timezone: timezone ?? undefined,
  });
}

export const projectsTools: IMcpTool[] = [
  defineTool({
    name: "openpost.projects.list",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description: "List the projects this key can access (id, name, description, agentPrompt, timezone).",
    inputSchema: { type: "object", properties: { ...pagingSchema }, additionalProperties: false },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const ids = await projectIdsFor(actor);
      const where = ids === null ? {} : { id: { [Op.in]: ids } };
      const { rows, count } = await ProjectModel.findAndCountAll({ where, order: [["id", "ASC"]], limit, offset });
      return { items: rows.map(projectDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.projects.get",
    group: GROUP,
    description:
      "Get one project with everything needed to work on it: its accounts (platforms), topics and content plans.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Project") },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const project = await loadProject(actor, uuid(p, "id", { required: true }));
      const where = { projectId: project.id };
      const [accounts, topics, plans] = await Promise.all([
        AccountModel.findAll({ where, attributes: { exclude: ["credentials"] }, order: [["id", "ASC"]] }),
        RubricModel.findAll({ where, order: [["id", "ASC"]] }),
        ContentPlanModel.findAll({ where, order: [["id", "ASC"]] }),
      ]);
      return {
        ...projectDTO(project),
        accounts: accounts.map(accountDTO),
        topics: topics.map(topicDTO),
        plans: plans.map(planDTO),
      };
    },
  }),

  defineTool({
    name: "openpost.projects.create",
    group: GROUP,
    description:
      "Create a project owned by your key's owner. Then add its accounts (openpost.accounts.create), topics and plans. " +
      "A key restricted to specific projects cannot create new ones.",
    inputSchema: {
      type: "object",
      properties: fieldsSchema,
      required: ["name"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      let ownerId: number | null = null;
      if (actor.type === "agent") {
        if (actor.ownerId === null) throw forbidden("This worker has no owner and cannot create projects");
        if (actor.allowedProjectIds.length) {
          throw forbidden("This key is restricted to specific projects and cannot create new ones");
        }
        ownerId = actor.ownerId;
      } else if (actor.type === "user") {
        ownerId = actor.userId;
      }
      const fields = fieldsOf(p);
      if (!fields.name) throw invalid("name is required");
      const row = await ProjectModel.create({ timezone: "UTC", settings: {}, ...fields, ownerId } as never);
      return projectDTO(row);
    },
  }),

  defineTool({
    name: "openpost.projects.update",
    group: GROUP,
    description: "Update a project's name, description, agentPrompt or timezone. Only the fields given change.",
    inputSchema: {
      type: "object",
      properties: { id: idSchema("Project"), ...fieldsSchema },
      required: ["id"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const project = await loadProject(actor, uuid(p, "id", { required: true }));
      const fields = fieldsOf(p);
      if (!Object.keys(fields).length) throw invalid("Nothing to update: give at least one field");
      const timezoneChanged = fields.timezone !== undefined && fields.timezone !== project.timezone;
      await project.update(fields);
      if (timezoneChanged) {
        // Plan crons run in the project's timezone: their next run moves with it.
        const plans = await ContentPlanModel.findAll({ where: { projectId: project.id }, attributes: ["id"] });
        const scheduler = service("scheduler");
        for (const plan of plans) await scheduler.reschedule(String(plan.id));
      }
      return projectDTO(project);
    },
  }),

  defineTool({
    name: "openpost.projects.delete",
    group: GROUP,
    description:
      "Delete a project and EVERYTHING in it: accounts, topics, plans, publications, tasks, media records. " +
      "Irreversible. Pass confirm: true.",
    inputSchema: {
      type: "object",
      properties: {
        id: idSchema("Project"),
        confirm: { type: "boolean", const: true, description: "Must be true: deletion is irreversible." },
      },
      required: ["id", "confirm"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      if (p.confirm !== true) throw invalid("Pass confirm: true to delete the project and everything in it");
      const project = await loadProject(actor, uuid(p, "id", { required: true }));
      const id = String(project.id);
      await project.destroy();
      return { deleted: true, id };
    },
  }),
];
