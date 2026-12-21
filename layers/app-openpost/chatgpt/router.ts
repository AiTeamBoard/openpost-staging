import type { AppManager } from "@nodeknit/app-manager";
import { McpToolError, type IMcpContext } from "@nodeknit/app-mcp";
import express, { type Request, type Response } from "express";
import { callerOfAgent } from "../mcp/access.js";
import { getBearerTokenFromRequest } from "../services/AuthService.js";
import type { AgentActor } from "../services/workflow/contracts.js";
import { CHATGPT_MCP_PATH, createOauthRouter, resolveAccessToken, resourceMetadataUrl, SCOPE } from "./oauth.js";
import { CHATGPT_TOOLS, INSTRUCTIONS, TOOL_LIST } from "./tools.js";

/**
 * Standard MCP for ChatGPT: streamable HTTP without sessions, one JSON answer per POST (/mcp of app-mcp is a REST
 * catalogue of its own and stays as it is). The caller is the connection's own agent (oauth.ts).
 */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

type RpcResult = { result: unknown } | { error: { code: number; message: string } };

async function callTool(params: Record<string, unknown>, actor: AgentActor, appManager: AppManager, req: Request): Promise<RpcResult> {
  const tool = CHATGPT_TOOLS.get(String(params.name ?? ""));
  if (!tool) return { error: { code: -32602, message: "Unknown tool" } };
  const reply = (text: string, isError = false): RpcResult => ({ result: { content: [{ type: "text", text }], ...(isError ? { isError } : {}) } });
  try {
    const result = await tool.handler(params.arguments ?? {}, { appManager, req, caller: callerOfAgent(actor) } as unknown as IMcpContext);
    return reply(JSON.stringify(result ?? null));
  } catch (error) {
    // A tool's own errors are for the model to act on; anything else may carry internals.
    if (error instanceof McpToolError) return reply(error.message, true);
    console.error(`[openpost/chatgpt] ${tool.name} failed`, error);
    return reply("INTERNAL: the tool failed, try again later", true);
  }
}

async function answer(method: string, params: Record<string, unknown>, actor: AgentActor, appManager: AppManager, req: Request): Promise<RpcResult> {
  switch (method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return {
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "openpost", title: "OpenPost", version: "1.0.0" },
          instructions: INSTRUCTIONS,
        },
      };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools: TOOL_LIST } };
    case "tools/call":
      return callTool(params, actor, appManager, req);
    default:
      return { error: { code: -32601, message: "Method not found" } };
  }
}

export function createChatgptRouter(appManager: AppManager): express.Router {
  const router = express.Router();
  router.use(createOauthRouter());

  router.post(CHATGPT_MCP_PATH, express.json({ limit: "2mb" }), (req: Request, res: Response, next) => {
    void (async () => {
      const token = getBearerTokenFromRequest(req);
      const access = await resolveAccessToken(token);
      if (!access.ok) {
        if (access.reason === "paused") {
          res.status(403).json({ error: "This connection is paused in OpenPost (Агенты)" });
          return;
        }
        const invalid = token ? `, error="invalid_token"` : "";
        res
          .status(401)
          .set("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl(req)}", scope="${SCOPE}"${invalid}`)
          .json({ error: "Unauthorized" });
        return;
      }

      const message = req.body as Record<string, unknown> | undefined;
      if (!message || Array.isArray(message) || message.jsonrpc !== "2.0") {
        res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
        return;
      }
      // Notifications and responses get no answer.
      if (typeof message.method !== "string" || message.id === undefined) {
        res.status(202).end();
        return;
      }
      const params = message.params && typeof message.params === "object" ? (message.params as Record<string, unknown>) : {};
      res.json({ jsonrpc: "2.0", id: message.id, ...(await answer(message.method, params, access.actor, appManager, req)) });
    })().catch(next);
  });
  // No server-initiated stream and no sessions.
  router.all(CHATGPT_MCP_PATH, (_req, res) => void res.status(405).set("Allow", "POST").json({ error: "Method not allowed" }));
  return router;
}
