import type { AppManager } from "@nodeknit/app-manager";
import express, { type Request, type Response } from "express";
import { callerOfAgent } from "../mcp/access.js";
import { getBearerTokenFromRequest } from "../services/AuthService.js";
import { actsForOwner } from "../services/delegate.js";
import { CHATGPT_MCP_PATH, createOauthRouter, resolveAccessToken, resourceMetadataUrl, SCOPE } from "./oauth.js";
import { respondJsonRpc, type McpEndpoint } from "./jsonRpc.js";
import { CHATGPT_TOOLS, instructionsFor, toolListFor } from "./tools.js";

/** Standard MCP for ChatGPT (chatgpt/jsonRpc.ts). The caller is the connection's own agent (oauth.ts). */
function endpointFor(owner: boolean): McpEndpoint {
  return {
    // All of them: a tool the connection may not use answers why (mcp/util.ts); it is only left out of the list.
    tools: CHATGPT_TOOLS,
    toolList: toolListFor(owner),
    instructions: instructionsFor(owner),
    serverName: "openpost",
    serverTitle: "OpenPost",
    logLabel: "chatgpt",
  };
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

      await respondJsonRpc(endpointFor(actsForOwner(access.actor)), callerOfAgent(access.actor), appManager, req, res);
    })().catch(next);
  });
  // No server-initiated stream and no sessions.
  router.all(CHATGPT_MCP_PATH, (_req, res) => void res.status(405).set("Allow", "POST").json({ error: "Method not allowed" }));
  return router;
}
