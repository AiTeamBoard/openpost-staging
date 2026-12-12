import type { AdminizerConfig } from "@nodeknit/app-adminizer";

export const adminizerConfig: AdminizerConfig = {
  routePrefix: process.env.ADMIN_ROUTE_PREFIX ?? "/admin",
  models: {},
  // Sign-in with an adminizer account (UserAP); the seeded administrator is admin / password.
  auth: {
    enable: true,
  },
  security: {
    csrf: false,
  },
  welcome: {
    title: "OpenPost Admin",
    text: "Управление моделями OpenPost",
  },
  /**
   * The OpenPost assistant (layers/app-openpost/assistant). Must be on before adminizer starts, or it never
   * creates aiAssistantHandler. On when the LLM key is set; OPENPOST_AI_ENABLED=true|false overrides
   * (true without a key — the panel shows «not connected»).
   */
  aiAssistant: {
    enabled: process.env.OPENPOST_AI_ENABLED
      ? process.env.OPENPOST_AI_ENABLED === "true"
      : Boolean(process.env.OPENPOST_AI_API_KEY || process.env.OPENHARNESS_API_KEY),
    defaultModel: "openpost-assistant",
    models: ["openpost-assistant"],
  },
};
