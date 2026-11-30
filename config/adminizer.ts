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
};
