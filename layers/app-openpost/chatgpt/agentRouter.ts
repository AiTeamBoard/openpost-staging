import type { AppManager } from "@nodeknit/app-manager";
import type { IMcpTool } from "@nodeknit/app-mcp";
import express, { type Request, type Response } from "express";
import { callerOfAgent } from "../mcp/access.js";
import { OPENPOST_MCP_TOOLS } from "../mcp/index.js";
import { scopeAllows } from "../mcp/scopes.js";
import { OWNER_TOOL_NAMES } from "../mcp/tools/owner.js";
import { actsForOwner } from "../services/delegate.js";
import { hasQueryKey, workerKeyOf, workerKeysService } from "../services/actorFromRequest.js";
import { CONSULT_RULES } from "../services/consult.js";
import { respondJsonRpc, type McpEndpoint } from "./jsonRpc.js";
import { publicName } from "./tools.js";

/**
 * Standard MCP for agents with a worker key (`Authorization: Bearer opw_…`) at /agent/mcp: a harness such as Claude Code
 * or Codex plugs OpenPost in as a native MCP server (`claude --mcp-config`). Same tools and rules as /mcp (REST), each
 * named without the `openpost.` prefix and with `_` for dots (`projects_snapshot`). A scoped key (consult) sees only
 * what its scope allows (mcp/scopes.ts). The key is read from headers only.
 */
export const AGENT_MCP_PATH = "/agent/mcp";

const INSTRUCTIONS =
  "OpenPost tools for your worker key. help_workflow explains the task loop; projects_snapshot shows what is going on in a project. " +
  "Approving posts is the person's, unless your owner lets you act in their name (then review_approve and friends are listed).";

const CONSULT_INSTRUCTIONS =
  "OpenPost, read-only: you answer a conversation about the project. Read with projects_snapshot, tasks_*, overview_*, " +
  "content_*, notes_* and the like. " +
  CONSULT_RULES;

function endpointFor(scope: string | null, tools: IMcpTool[]): McpEndpoint {
  const map = new Map(tools.map((tool) => [publicName(tool.name), tool]));
  return {
    tools: map,
    toolList: [...map].map(([name, tool]) => ({
      name,
      description: tool.description,
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
    })),
    instructions: scope === "consult" ? CONSULT_INSTRUCTIONS : INSTRUCTIONS,
    serverName: "openpost",
    serverTitle: "OpenPost",
    logLabel: "agent-mcp",
  };
}

export function createAgentMcpRouter(appManager: AppManager): express.Router {
  const router = express.Router();
  router.post(AGENT_MCP_PATH, express.json({ limit: "2mb" }), (req: Request, res: Response, next) => {
    void (async () => {
      if (hasQueryKey(req)) {
        res.status(401).json({ error: "Keys are not accepted in the URL: send `Authorization: Bearer <key>`. Treat that key as leaked and rotate it." });
        return;
      }
      const key = workerKeyOf(req);
      const actor = key ? await workerKeysService().resolve(key) : null;
      if (!actor) {
        res.status(401).json({ error: "Unauthorized: send an active worker key as `Authorization: Bearer opw_…`" });
        return;
      }
      const caller = callerOfAgent(actor);
      const scope = actor.scope ?? null;
      // The key's scope, and the verdicts only for an agent that acts for its owner.
      const tools = OPENPOST_MCP_TOOLS.filter((tool) => scopeAllows(scope, tool.name) && (!OWNER_TOOL_NAMES.has(tool.name) || actsForOwner(actor)));
      await respondJsonRpc(endpointFor(scope, tools), caller, appManager, req, res);
    })().catch(next);
  });
  router.all(AGENT_MCP_PATH, (_req, res) => void res.status(405).set("Allow", "POST").json({ error: "Method not allowed" }));
  return router;
}
