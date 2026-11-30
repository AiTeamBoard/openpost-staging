import type { AppManager } from "@nodeknit/app-manager";
import type { McpServer } from "@nodeknit/app-mcp";
import { getServices, setServices } from "../services/registry.js";
import { createWorkerKeys } from "../services/workerKeys.js";
import { hardenResolveCaller, installHeaderOnlyGuard, workerCallerResolver } from "./callers.js";

/**
 * Called from AppOpenPost.mount(), after app-mcp has mounted /mcp (appDependencies):
 * - header-only keys: 401 for `?mcp_key=` & co. in front of app-mcp (mcp/callers.ts explains how);
 * - `Authorization: Bearer` for worker keys (opw_…) and MCP_ADMIN_KEY, `X-Mcp-Key` kept;
 * - the caller resolver, so tools see the worker's AgentActor (mcp/access.ts).
 * A no-op when MCP_ENABLED is not "true" or app-mcp is not loaded. Returns whether it installed.
 */
export function installMcp(appManager: AppManager): boolean {
  if (process.env.MCP_ENABLED !== "true") return false;
  const server = (appManager.appStorage?.get("app-mcp")?.appInstance as { server?: McpServer } | undefined)?.server;
  if (!server || typeof server.setCallerResolver !== "function") return false;

  if (!getServices().workerKeys) setServices({ workerKeys: createWorkerKeys() });

  if (!installHeaderOnlyGuard(appManager.app as never)) {
    console.warn("[OpenPost MCP] express router stack not found; the query-key guard runs after app-mcp");
  }
  hardenResolveCaller(server as never);
  server.setCallerResolver(workerCallerResolver());
  return true;
}
