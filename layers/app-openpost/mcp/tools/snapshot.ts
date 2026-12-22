import type { IMcpTool } from "@nodeknit/app-mcp";
import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentTaskQuestionModel } from "../../models/AgentTaskQuestion.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { OauthGrantModel } from "../../models/OauthGrant.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectNoteModel } from "../../models/ProjectNote.js";
import { PublicationModel } from "../../models/Publication.js";
import { VARIANT_STATUSES } from "../../models/enums.js";
import { defineTool, idSchema, iso, uuid } from "../util.js";
import { loadProject, projectDTO } from "./projects.js";

/** One call that says what is going on in a project: for ChatGPT and agents that are asked «what's up». */

/** A worker seen this recently counts as online. */
export const ONLINE_MS = 10 * 60_000;
const LIST = 10;
const UPCOMING_STATUSES = ["approved", "scheduled", "publishing", "pending_review", "changes_requested", "generating", "draft"];

export const snapshotTools: IMcpTool[] = [
  defineTool({
    name: "openpost.projects.snapshot",
    group: "openpost.projects",
    description:
      "What is going on in a project, in one call: its platforms, posts by status, what comes next (scheduled), what waits " +
      "for review, recent publish failures, open and failed tasks, agents' open questions to the human, which agents are " +
      "online, and the latest notes. Start here when asked about the project's state; drill down with the other tools.",
    inputSchema: { type: "object", properties: { id: idSchema("Project") }, required: ["id"], additionalProperties: false },
    async handler(p, actor) {
      const project = await loadProject(actor, uuid(p, "id", { required: true }));
      const projectId = project.id;
      const now = new Date();
      const ofProject = { model: PublicationModel, as: "publication", where: { projectId }, attributes: ["id", "name"], required: true };
      const accountName = { model: AccountModel, as: "account", attributes: ["id", "name", "socialNetwork"], required: false };

      const [accounts, statusRows, upcoming, review, failures, taskRows, failedTasks, questions, grants, notes] = await Promise.all([
        AccountModel.findAll({ where: { projectId }, attributes: ["id", "name", "socialNetwork", "isActive", "publishMode"], order: [["id", "ASC"]] }),
        PostVariantModel.findAll({ attributes: ["status"], include: [{ ...ofProject, attributes: [] }], raw: true }),
        PostVariantModel.findAll({
          where: { status: { [Op.in]: UPCOMING_STATUSES }, scheduledAt: { [Op.gte]: now } },
          include: [ofProject, accountName],
          order: [["scheduledAt", "ASC"]],
          limit: LIST,
        }),
        PostVariantModel.findAll({ where: { status: "pending_review" }, include: [ofProject, accountName], order: [["updatedAt", "ASC"]], limit: LIST }),
        PostVariantModel.findAll({ where: { status: "failed" }, include: [ofProject, accountName], order: [["updatedAt", "DESC"]], limit: 5 }),
        AgentTaskModel.findAll({ where: { projectId, status: { [Op.in]: ["pending", "claimed"] } }, order: [["runAt", "ASC"]], limit: LIST }),
        AgentTaskModel.findAll({ where: { projectId, status: "failed" }, order: [["updatedAt", "DESC"]], limit: 5 }),
        AgentTaskQuestionModel.findAll({ where: { projectId, status: "open" }, order: [["createdAt", "ASC"]], limit: LIST }),
        OauthGrantModel.findAll({ where: { workerId: { [Op.ne]: null } }, attributes: ["workerId"], raw: true }),
        ProjectNoteModel.findAll({ where: { projectId }, order: [["updatedAt", "DESC"]] }),
      ]);

      const byStatus: Record<string, number> = Object.fromEntries(VARIANT_STATUSES.map((status) => [status, 0]));
      for (const row of statusRows as unknown as Array<{ status: string }>) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;

      // Agents that reach the project: the owner's workers (all projects, or this one), not the ChatGPT connections.
      const connections = new Set(grants.map((grant) => String(grant.workerId)));
      const workers = project.ownerId == null
        ? []
        : (await AgentWorkerModel.findAll({ where: { ownerId: project.ownerId, status: "active" }, attributes: ["id", "name", "allowedProjectIds", "lastSeenAt"] }))
            .filter((worker) => !connections.has(String(worker.id)))
            .filter((worker) => !worker.allowedProjectIds?.length || worker.allowedProjectIds.map(String).includes(String(projectId)));

      const variant = (row: PostVariantModel) => ({
        variantId: String(row.id),
        publicationId: String(row.publicationId),
        publication: row.publication?.name ?? null,
        account: row.account ? { id: String(row.account.id), name: row.account.name, network: row.account.socialNetwork } : null,
        status: row.status,
        format: row.format,
        scheduledAt: iso(row.scheduledAt),
      });
      const task = (row: AgentTaskModel) => ({
        id: String(row.id),
        type: row.type,
        status: row.status,
        title: row.title,
        runAt: iso(row.runAt),
        ...(row.lastError ? { lastError: row.lastError } : {}),
      });

      return {
        project: projectDTO(project),
        now: now.toISOString(),
        accounts: accounts.map((row) => ({
          id: String(row.id),
          name: row.name,
          network: row.socialNetwork,
          isActive: Boolean(row.isActive),
          publishMode: row.publishMode ?? null,
        })),
        posts: { byStatus, total: statusRows.length },
        upcoming: upcoming.map(variant),
        waitingForReview: review.map(variant),
        recentFailures: failures.map((row) => ({ ...variant(row), errorReason: row.errorReason ?? null, needsHuman: Boolean(row.needsHuman), at: iso(row.updatedAt) })),
        tasks: { open: taskRows.map(task), recentFailed: failedTasks.map((row) => ({ ...task(row), at: iso(row.updatedAt) })) },
        openQuestions: questions.map((row) => ({ id: String(row.id), taskId: String(row.taskId), header: row.header ?? null, question: row.question, askedAt: iso(row.createdAt) })),
        agents: workers.map((worker) => ({
          id: String(worker.id),
          name: worker.name,
          lastSeenAt: iso(worker.lastSeenAt),
          online: Boolean(worker.lastSeenAt && now.getTime() - new Date(worker.lastSeenAt).getTime() < ONLINE_MS),
        })),
        notes: { total: notes.length, latest: notes.slice(0, 5).map((row) => ({ path: row.path, version: row.currentNumber, updatedAt: iso(row.updatedAt) })) },
      };
    },
  }),
];
