import type { AppManager } from "@nodeknit/app-manager";
import type { AppMCP } from "@nodeknit/app-mcp";
import { adminizerOf, ensureUsersGroup } from "./group.js";
import { ASSISTANT_TOKEN } from "./ids.js";
import { OpenPostAssistantService } from "./OpenPostAssistantService.js";

/**
 * Wires the assistant into adminizer: the model in its AI assistant routes and the access token that says who may
 * use it (`ai-assistant-<model id>`, checked on every assistant route and handed out through groups — group.ts).
 */

/**
 * Called from AppOpenPost.mount(), after app-mcp and adminizer are up. A no-op unless adminizer runs with
 * `aiAssistant.enabled` (config/adminizer.ts): the registry itself exists regardless, but with the flag off every
 * assistant route answers 503 «AI assistant is disabled», so a registered model would only mislead.
 * Returns the registered service, or null.
 */
export async function registerAssistant(appManager: AppManager): Promise<OpenPostAssistantService | null> {
  const adminizer = adminizerOf(appManager);
  if (!adminizer?.aiAssistantHandler) return null;
  if (!adminizer.config?.aiAssistant?.enabled) {
    console.log("[OpenPost] assistant is off (aiAssistant.enabled is false: set OPENPOST_AI_API_KEY or OPENPOST_AI_ENABLED=true)");
    return null;
  }

  const mcpApp = appManager.appStorage.get("app-mcp")?.appInstance as AppMCP | undefined;
  const service = new OpenPostAssistantService({ mcp: () => mcpApp?.server, appManager });

  // adminizer checks `ai-assistant-<model id>` on every assistant route but registers no such token, and an
  // unregistered token is denied to everybody but administrators.
  adminizer.accessRightsHelper.registerToken({
    id: ASSISTANT_TOKEN,
    name: "OpenPost Assistant",
    description: "Use the OpenPost assistant (it acts with the user's own rights and never approves)",
    department: "AI assistant",
  });
  adminizer.aiAssistantHandler.registerModel(service, "app-openpost");

  try {
    await ensureUsersGroup((appManager.sequelize.models as Record<string, any>).GroupAP);
  } catch (err) {
    console.warn("[openpost/assistant] group «OpenPost users» not synced:", err instanceof Error ? err.message : err);
  }
  console.log(`[OpenPost] assistant registered (${service.isEnabled() ? "connected" : "no OPENPOST_AI_API_KEY"})`);
  return service;
}
