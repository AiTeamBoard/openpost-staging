import { Op } from "sequelize";
import { ProjectModel } from "../../models/Project.js";
import { WorkflowError, notFound, type Actor, type ProjectAccess } from "./contracts.js";

/**
 * Project visibility:
 *  - user: admin → all; otherwise projects with ownerId = userId;
 *  - delegate user (an agent acting for the owner): as that agent — owned ∩ its allowedProjectIds, never «all»;
 *  - agent: projects of its owner (ownerId = actor.ownerId), ∩ allowedProjectIds when non-empty;
 *    a key without an owner sees nothing;
 *  - system: all.
 * An inaccessible project is reported as NOT_FOUND so its existence doesn't leak.
 */
export function createProjectAccess(): ProjectAccess {
  /** The owner's projects, narrowed to `limit` when it is not empty. */
  async function owned(ownerId: number, limit: string[] | undefined): Promise<string[]> {
    const where: Record<string | symbol, unknown> = { ownerId };
    const allowed = (limit ?? []).map(String);
    if (allowed.length > 0) where.id = { [Op.in]: allowed };
    const rows = await ProjectModel.findAll({ attributes: ["id"], where });
    return rows.map((r) => String(r.id));
  }

  async function projectIdsFor(actor: Actor): Promise<string[] | null> {
    if (!actor || typeof actor !== "object") throw new WorkflowError("FORBIDDEN", "No actor");
    switch (actor.type) {
      case "system":
        return null;
      case "user": {
        if (actor.delegate) return owned(actor.userId, actor.delegate.allowedProjectIds);
        if (actor.isAdmin) return null;
        const rows = await ProjectModel.findAll({ attributes: ["id"], where: { ownerId: actor.userId } });
        return rows.map((r) => String(r.id));
      }
      case "agent":
        return actor.ownerId == null ? [] : owned(actor.ownerId, actor.allowedProjectIds);
      default:
        throw new WorkflowError("FORBIDDEN", "Unknown actor type");
    }
  }

  async function assertProject(actor: Actor, projectId: string): Promise<void> {
    const ids = await projectIdsFor(actor);
    const id = String(projectId);
    if (ids === null) {
      if (!(await ProjectModel.findByPk(id, { attributes: ["id"] }))) throw notFound("Project");
      return;
    }
    if (!ids.includes(id)) throw notFound("Project");
  }

  return { projectIdsFor, assertProject };
}
