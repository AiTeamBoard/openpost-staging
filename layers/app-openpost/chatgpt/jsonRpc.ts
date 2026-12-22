import type { AppManager } from "@nodeknit/app-manager";
import { McpToolError, type IMcpCaller, type IMcpContext, type IMcpTool } from "@nodeknit/app-mcp";
import type { Request, Response } from "express";

/**
 * Standard MCP over streamable HTTP without sessions: one JSON answer per POST. Shared by /chatgpt/mcp (OAuth,
 * chatgpt/router.ts) and /agent/mcp (worker keys, chatgpt/agentRouter.ts). app-mcp's own /mcp is a REST catalogue and
 * stays as it is.
 */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

type RpcResult = { result: unknown } | { error: { code: number; message: string } };

export interface McpEndpoint {
  /** Public tool name → the OpenPost tool. */
  tools: Map<string, IMcpTool>;
  /** What tools/list answers (already filtered for the caller). */
  toolList: unknown[];
  instructions: string;
  serverName: string;
  serverTitle: string;
  logLabel: string;
}

async function callTool(endpoint: McpEndpoint, params: Record<string, unknown>, caller: IMcpCaller, appManager: AppManager, req: Request): Promise<RpcResult> {
  const tool = endpoint.tools.get(String(params.name ?? ""));
  if (!tool) return { error: { code: -32602, message: "Unknown tool" } };
  const reply = (text: string, isError = false): RpcResult => ({ result: { content: [{ type: "text", text }], ...(isError ? { isError } : {}) } });
  try {
    const result = await tool.handler(params.arguments ?? {}, { appManager, req, caller } as unknown as IMcpContext);
    return reply(JSON.stringify(result ?? null));
  } catch (error) {
    // A tool's own errors are for the model to act on; anything else may carry internals.
    if (error instanceof McpToolError) return reply(error.message, true);
    console.error(`[openpost/${endpoint.logLabel}] ${tool.name} failed`, error);
    return reply("INTERNAL: the tool failed, try again later", true);
  }
}

async function answer(
  endpoint: McpEndpoint,
  method: string,
  params: Record<string, unknown>,
  caller: IMcpCaller,
  appManager: AppManager,
  req: Request,
): Promise<RpcResult> {
  switch (method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return {
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: endpoint.serverName, title: endpoint.serverTitle, version: "1.0.0" },
          instructions: endpoint.instructions,
        },
      };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools: endpoint.toolList } };
    case "tools/call":
      return callTool(endpoint, params, caller, appManager, req);
    default:
      return { error: { code: -32601, message: "Method not found" } };
  }
}

/** Answers one authenticated JSON-RPC POST. */
export async function respondJsonRpc(endpoint: McpEndpoint, caller: IMcpCaller, appManager: AppManager, req: Request, res: Response): Promise<void> {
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
  res.json({ jsonrpc: "2.0", id: message.id, ...(await answer(endpoint, message.method, params, caller, appManager, req)) });
}
