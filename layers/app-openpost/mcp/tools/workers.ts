import type { IMcpTool } from "@nodeknit/app-mcp";
import { Op, type WhereOptions } from "sequelize";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ProjectModel } from "../../models/Project.js";
import { toIdArray } from "../../services/workerKeys.js";
import { workerKeysService } from "../../services/actorFromRequest.js";
import { forbidden } from "../../services/workflow/contracts.js";
import { projectIdsFor } from "../access.js";
import { defineTool, int, idList, invalid, iso, paging, pagingSchema, str, idItemSchema } from "../util.js";

/**
 * Worker identities. Never returns `keyHash`; a plaintext key only once, from issueKey.
 * Pausing, revoking and rotating keys are human actions (GraphQL/UI).
 */

const GROUP = "openpost.workers";
const GROUP_DESCRIPTION = "Worker keys: who am I, which projects I reach, other workers of my owner, issuing a key for a helper agent.";

function workerDTO(row: AgentWorkerModel) {
  return {
    id: String(row.id),
    name: row.name,
    ownerId: row.ownerId === null || row.ownerId === undefined ? null : Number(row.ownerId),
    keyPrefix: row.keyPrefix,
    status: row.status,
    allowedProjectIds: toIdArray(row.allowedProjectIds),
    lastSeenAt: iso(row.lastSeenAt),
    createdAt: iso(row.createdAt),
  };
}

export const workersTools: IMcpTool[] = [
  defineTool({
    name: "openpost.workers.me",
    group: GROUP,
    workerOnly: true,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Who am I: the worker behind this key (or the admin key) and the projects it can access. Call this first. " +
      "Approval of posts is human-only and not available over MCP.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler(_p, actor) {
      const ids = await projectIdsFor(actor);
      const projects = await ProjectModel.findAll({
        where: ids === null ? {} : { id: { [Op.in]: ids } },
        attributes: ["id", "name", "timezone"],
        order: [["id", "ASC"]],
      });
      const projectList = projects.map((row) => ({ id: String(row.id), name: row.name, timezone: row.timezone }));
      if (actor.type !== "agent") {
        return { actor: { type: actor.type }, worker: null, allProjects: ids === null, projects: projectList };
      }
      const row = await AgentWorkerModel.findByPk(actor.workerId);
      return {
        actor: { type: "agent", workerId: actor.workerId, ownerId: actor.ownerId, allowedProjectIds: actor.allowedProjectIds },
        worker: row ? workerDTO(row) : null,
        allProjects: ids === null,
        projects: projectList,
      };
    },
  }),

  defineTool({
    name: "openpost.workers.list",
    group: GROUP,
    description: "List the workers (keys) of your owner: name, key prefix, status, allowed projects, last seen. Keys themselves are never shown.",
    inputSchema: {
      type: "object",
      properties: {
        ownerId: { type: "integer", minimum: 1, description: "Admin key only: workers of this owner." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const ownerId = int(p, "ownerId");
      let where: WhereOptions = {};
      if (actor.type === "agent") {
        if (ownerId !== undefined && ownerId !== actor.ownerId) throw forbidden("ownerId is for the admin key only");
        where = actor.ownerId === null ? { id: actor.workerId } : { ownerId: actor.ownerId };
      } else if (actor.type === "user") {
        where = actor.isAdmin && ownerId ? { ownerId } : actor.isAdmin ? {} : { ownerId: actor.userId };
      } else if (ownerId) {
        where = { ownerId };
      }
      const { rows, count } = await AgentWorkerModel.findAndCountAll({
        where,
        attributes: { exclude: ["keyHash"] },
        order: [["id", "ASC"]],
        limit,
        offset,
      });
      return { items: rows.map(workerDTO), total: count };
    },
  }),

  defineTool({
    name: "openpost.workers.issueKey",
    group: GROUP,
    workerOnly: true,
    description:
      "Issue a new worker key (e.g. for a helper agent) for your owner. The key is returned ONCE — store it. " +
      "allowedProjectIds must be a subset of your own; if you are restricted and omit it, the new key gets your projects.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 255, description: "Worker name, e.g. `Image helper`." },
        allowedProjectIds: {
          type: "array",
          items: idItemSchema,
          description: "Projects the new key may access. Empty or omitted = all of the owner's projects (only if you are unrestricted).",
        },
        ownerId: { type: "integer", minimum: 1, description: "Admin key only (required there): the user who owns the new key." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const name = str(p, "name", { required: true, max: 255 });
      const allowedProjectIds = idList(p, "allowedProjectIds") ?? [];
      const ownerId = int(p, "ownerId");
      const keys = workerKeysService();

      let issued: { workerId: string; key: string };
      if (actor.type === "system") {
        if (!ownerId) throw invalid("ownerId is required with the admin key");
        // On behalf of that owner: allowedProjectIds must be the owner's projects.
        issued = await keys.issue({ type: "user", userId: ownerId, isAdmin: false }, { name, allowedProjectIds });
      } else {
        if (ownerId !== undefined && !(actor.type === "agent" && ownerId === actor.ownerId)) {
          throw forbidden("ownerId is for the admin key only");
        }
        issued = await keys.issue(actor, { name, allowedProjectIds });
      }
      const row = await AgentWorkerModel.findByPk(issued.workerId, { attributes: { exclude: ["keyHash"] } });
      return {
        key: issued.key,
        worker: row ? workerDTO(row) : { id: issued.workerId },
        note: "The key is shown only now. Send it as `Authorization: Bearer <key>`; never put it in a URL.",
      };
    },
  }),
];
