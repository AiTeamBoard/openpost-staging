// First import on purpose: ESM evaluates imports in order, so .env is in process.env before any
// module below reads it. An existing variable is never overridden.
import "dotenv/config";
import "reflect-metadata";
import type { Request, Response } from "express";
import { AppManager, SystemApp } from "@nodeknit/app-manager";
import { adminizerConfig } from "./config/adminizer.js";
import { createSequelize } from "./config/db.js";
import { setDevENV } from "./devtools/environments.js";
import { seedDatabase } from "./devtools/seedDatabase.js";
import { assertSecrets, requireSecret } from "./layers/app-openpost/services/secrets.js";

// Apps are discovered from layers/ and the dependency graph (node_modules). Those listed in
// INIT_APPS_TO_ENABLE are started; mount order is derived from appDependencies, not from this list.
// app-graphql is not in it: it builds its schema in mount(), so it is started below, after the layers.
process.env.INIT_APPS_TO_ENABLE ??= "app-adminizer;app-mcp;app-openpost;app-openpost-web;app-openpost-mobile-api";
// Agent API at /mcp (layers/app-openpost/mcp). Keys only in a header; see mcp/install.ts.
process.env.MCP_ENABLED ??= "true";
// The schema is owned by migrations on every dialect (layers/app-openpost/migrations, and
// app-adminizer's own); alter-sync is unstable on SQLite and would fight the migrations on Postgres.
process.env.ORM_ALTER ??= "false";
process.env.USE_MIGRATIONS ??= "true";

if (!process.env.NODE_ENV) {
  setDevENV();
}
// No defaults outside the dev run above. Without AP_PASSWORD_SALT every password hash would be
// salted with the string "undefined".
assertSecrets();

async function bootstrap(): Promise<void> {
  const sequelize = createSequelize();
  await sequelize.authenticate();
  AppManager.log.info(`Connected to database (${sequelize.getDialect()})`);

  const appManager = new AppManager(sequelize);
  await appManager.init({
    appsPath: process.env.APPS_PATH ?? `${import.meta.dirname}/layers`,
    secret: requireSecret("SECRET"),
    // Adminizer requires its config as the second constructor argument.
    appConfigs: { "app-adminizer": adminizerConfig },
    // Health endpoints first, before the apps are mounted below.
    autoMount: false,
  });

  appManager.app.get("/health", (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  const systemApp = new SystemApp(appManager);
  await systemApp._mount();

  // Mounts the enabled apps together, in appDependencies order:
  // app-adminizer > app-openpost > app-openpost-web.
  await systemApp.mountLoadedApps();

  // GraphQL reads the customTypes / customQueries / customMutations the layers contributed, once, in mount().
  const graphql = appManager.appStorage.get("app-graphql");
  if (!graphql || !(await appManager.mountApp(graphql))) {
    throw new Error("app-graphql failed to mount");
  }

  // Users and demo projects for an empty database (never in production).
  if (process.env.NODE_ENV !== "production") {
    await seedDatabase(appManager);
  }

  const port = Number(process.env.PORT ?? 17280);
  appManager.lift(port);

  // The web app with hot reload: Vite's dev server needs the HTTP server, which exists only
  // after lift(). Without VITE_ENV=dev the app serves the built web/dist.
  if (process.env.VITE_ENV === "dev") {
    const web = appManager.appStorage.get("app-openpost-web")?.appInstance as
      | { setupViteDevServer?: (server: unknown) => Promise<void> }
      | undefined;
    await web?.setupViteDevServer?.(appManager.server);
  }

  // Final 404 — registered after the Vite dev middleware so it never shadows dev asset requests.
  appManager.app.use((_req: Request, res: Response) => {
    res
      .status(404)
      .type("html")
      .send(
        '<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>404</title></head>' +
          '<body style="font-family:system-ui;text-align:center;padding:4rem"><h1>404</h1>' +
          '<p>Страница не найдена</p><a href="/">На главную</a></body></html>',
      );
  });

  console.log(`OpenPost NodeKnit runtime started: http://127.0.0.1:${port}`);
}

bootstrap().catch((error: unknown) => {
  console.error("Failed to start OpenPost runtime", error);
  process.exit(1);
});
