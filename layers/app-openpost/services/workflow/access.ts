import { Op } from "sequelize";
import { ProjectModel } from "../../models/Project.js";
import { WorkflowError, notFound, type Actor, type ProjectAccess } from "./contracts.js";

/**
 * Project visibility:
 *  - user: admin → all; otherwise projects with ownerId = userId;
 *  - agent: projects of its owner (ownerId = actor.ownerId), ∩ allowedProjectIds when non-empty;
 *    a key without an owner sees nothing;
 *  - system: all.
 * An inaccessible project is reported as NOT_FOUND so its existence doesn't leak.
 */
export function createProjectAccess(): ProjectAccess {
  async function projectIdsFor(actor: Actor): Promise<number[] | null> {
    if (!actor || typeof actor !== "object") throw new WorkflowError("FORBIDDEN", "No actor");
    switch (actor.type) {
      case "system":
        return null;
      case "user": {
        if (actor.isAdmin) return null;
        const rows = await ProjectModel.findAll({ attributes: ["id"], where: { ownerId: actor.userId } });
        return rows.map((r) => Number(r.id));
      }
      case "agent": {
        if (actor.ownerId == null) return [];
        const where: Record<string | symbol, unknown> = { ownerId: actor.ownerId };
        const allowed = (actor.allowedProjectIds ?? []).map(Number);
        if (allowed.length > 0) where.id = { [Op.in]: allowed };
        const rows = await ProjectModel.findAll({ attributes: ["id"], where });
        return rows.map((r) => Number(r.id));
      }
      default:
        throw new WorkflowError("FORBIDDEN", "Unknown actor type");
    }
  }

  async function assertProject(actor: Actor, projectId: number): Promise<void> {
    const ids = await projectIdsFor(actor);
    const id = Number(projectId);
    if (ids === null) {
      if (!(await ProjectModel.findByPk(id, { attributes: ["id"] }))) throw notFound("Project");
      return;
    }
    if (!ids.includes(id)) throw notFound("Project");
  }

  return { projectIdsFor, assertProject };
}
