import type { IMcpTool } from "@nodeknit/app-mcp";
import { Op, type WhereOptions } from "sequelize";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ProjectModel } from "../../models/Project.js";
import { toIdArray } from "../../services/workerKeys.js";
import { workerKeysService } from "../../services/actorFromRequest.js";
import { WORKER_SCOPES, forbidden } from "../../services/workflow/contracts.js";
import { projectIdsFor } from "../access.js";
import { defineTool, int, idList, invalid, iso, oneOf, paging, pagingSchema, str, idItemSchema } from "../util.js";
import { EFFORTS, ExecInputError, execCatalog, normalizeCapabilities, normalizeRunner, readCapabilities, readRunner } from "../../services/exec.js";

/**
 * Worker identities. Never returns `keyHash`; a plaintext key only once, from issueKey.
 * Pausing, revoking and rotating keys are human actions (GraphQL/UI).
 */

const GROUP = "openpost.workers";
const GROUP_DESCRIPTION =
  "Worker keys: who am I, which projects I reach, other workers of my owner, issuing a key for a helper agent. " +
  "A worker is a RUNNER — the project/folder that holds the task loop and starts a harness (Claude Code, Codex, " +
  "Antigravity) over ACP. Announce yourself with `openpost.workers.announce` at start.";

export const execSchema = {
  type: ["object", "null"],
  description: "harness (claude | codex | agy | …), model (id inside the harness), effort (low | medium | high | xhigh).",
  properties: {
    harness: { type: ["string", "null"], maxLength: 40 },
    model: { type: ["string", "null"], maxLength: 200 },
    effort: { type: ["string", "null"], enum: [...EFFORTS, null] },
  },
  additionalProperties: false,
};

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
    runner: readRunner(row.runner),
    capabilities: readCapabilities(row.capabilities),
    /** null = a full key; consult = the conversation runner's key (reads, answers conversations). */
    scope: row.scope ?? null,
    /** The owner lets it act in their name (verdicts, browser sign-in); only they set it, in the UI. */
    actsForOwner: !row.scope && Boolean(row.actsForOwner),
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
      "Approving posts is the person's: available only if `worker.actsForOwner` (the owner turns it on in OpenPost).",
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
    name: "openpost.workers.announce",
    group: GROUP,
    workerOnly: true,
    description:
      "Call at start (and whenever it changes): tell OpenPost who runs this key and what it can run. `runner` is the " +
      "project/folder holding the task loop (name, host, version, and your own defaultExec — what you run when a task " +
      "asks for nothing); `capabilities` lists the harnesses you can start over ACP with their models and efforts " +
      "(see `openpost.workers.catalog` for the usual ids; others are fine). Idempotent: replaces what was announced " +
      "before. Humans see it on «Агенты». Returns the worker.",
    inputSchema: {
      type: "object",
      properties: {
        runner: {
          type: "object",
          properties: {
            name: { type: "string", maxLength: 255, description: "Project/folder of the runner, e.g. `smm-content`." },
            host: { type: "string", maxLength: 255, description: "Machine it runs on." },
            version: { type: "string", maxLength: 64 },
            defaultExec: execSchema,
            skills: {
              type: "array",
              maxItems: 100,
              description: "Skills you can use; content plans name some of them.",
              items: {
                type: "object",
                properties: { name: { type: "string", maxLength: 64 }, description: { type: "string" } },
                required: ["name"],
                additionalProperties: false,
              },
            },
          },
          required: ["name"],
          additionalProperties: false,
        },
        capabilities: {
          type: "array",
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              harness: { type: "string", maxLength: 40, description: "claude | codex | agy | …" },
              models: { type: "array", maxItems: 50, items: { type: "string", maxLength: 200 }, description: "Model ids; empty = any." },
              efforts: { type: "array", items: { type: "string", enum: [...EFFORTS] } },
            },
            required: ["harness"],
            additionalProperties: false,
          },
        },
      },
      required: ["runner"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      if (actor.type !== "agent") throw invalid("announce is for a worker key");
      let runner;
      let capabilities;
      try {
        runner = normalizeRunner(p.runner, new Date());
        capabilities = normalizeCapabilities(p.capabilities);
      } catch (e) {
        if (e instanceof ExecInputError) throw invalid(e.message);
        throw e;
      }
      if (!runner.name) throw invalid("runner.name is required: the project/folder that runs the task loop");
      const row = await AgentWorkerModel.findByPk(actor.workerId);
      if (!row) throw invalid("Worker not found");
      await row.update({ runner, capabilities });
      return { worker: workerDTO(row) };
    },
  }),

  defineTool({
    name: "openpost.workers.catalog",
    group: GROUP,
    description:
      "Harnesses, model ids and effort levels with their titles — the vocabulary for `exec` " +
      "({ harness, model, effort }) in announce, tasks.plan and content tools. Advisory: other ids are accepted.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler() {
      return execCatalog();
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
        scope: {
          type: "string",
          enum: [...WORKER_SCOPES],
          description: "consult = a key for the conversation runner: reads the project and answers ChatGPT's conversations, nothing else.",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const name = str(p, "name", { required: true, max: 255 });
      const allowedProjectIds = idList(p, "allowedProjectIds") ?? [];
      const ownerId = int(p, "ownerId");
      const scope = oneOf(p, "scope", WORKER_SCOPES) ?? null;
      const keys = workerKeysService();

      let issued: { workerId: string; key: string };
      if (actor.type === "system") {
        if (!ownerId) throw invalid("ownerId is required with the admin key");
        // On behalf of that owner: allowedProjectIds must be the owner's projects.
        issued = await keys.issue({ type: "user", userId: ownerId, isAdmin: false }, { name, allowedProjectIds, scope });
      } else {
        if (ownerId !== undefined && !(actor.type === "agent" && ownerId === actor.ownerId)) {
          throw forbidden("ownerId is for the admin key only");
        }
        issued = await keys.issue(actor, { name, allowedProjectIds, scope });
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
