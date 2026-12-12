import "reflect-metadata";
import path from "node:path";
import express, { type Request, type Response } from "express";
import { AppInertiajs, type InertiaPageProps } from "@nodeknit/app-inertiajs";
import {
  AUTH_COOKIE_NAME,
  login as loginUser,
  getUserFromRequest,
  type AuthUser,
} from "../app-openpost/services/AuthService.js";
import { adminizerOf } from "../app-openpost/assistant/group.js";
import { clearAssistantSession } from "../app-openpost/assistant/session.js";
import { translateLink } from "./legacyLinks.js";
import { G1_PAGES } from "./v2pages/g1.js";
import { G2_PAGES } from "./v2pages/g2.js";
import { G3_PAGES } from "./v2pages/g3.js";

/*
 * The OpenPost web app: React + Inertia with SSR on @nodeknit/app-inertiajs, built by Vite —
 * the way cloud-panel's site (layers/app-cloud-panel-site) is made.
 *
 * Production (VITE_ENV unset) serves the built web/dist (`npm run build:frontend`); with
 * VITE_ENV=dev index.ts starts Vite's dev server after lift() and pages hot-reload.
 */
const webRoot = path.resolve(import.meta.dirname, "web");
const isProduction = process.env.NODE_ENV === "production";

export default class AppOpenPostFrontend extends AppInertiajs {
  appId = "app-openpost-web";
  name = "OpenPost Web";
  private authRoutesRegistered = false;

  inertiaVite = {
    rootDir: webRoot,
    configFile: path.join(webRoot, "vite.config.ts"),
    clientEntry: "src/app.tsx",
    devClientEntry: "/src/app.tsx",
    ssrEntry: "/src/ssr.tsx",
    clientBuildDir: path.join(webRoot, "dist/client"),
    ssrBuildPath: path.join(webRoot, "dist/server/ssr.js"),
    assetsUrlPrefix: "/openpost-assets",
    version: "1",
  };

  inertiaPages = [
    {
      route: "/login",
      component: "Login",
      title: "Вход — OpenPost",
      props: (req: Request): InertiaPageProps => ({
        error: req.query.error ? "Неверный email или пароль" : null,
        next: safeNext(req.query.next),
      }),
    },
    // v2 screens (v2pages/g1..g3.ts; one file per screen agent).
    ...G1_PAGES,
    ...G2_PAGES,
    ...G3_PAGES,
    // Dev-only: v2 UI kit (shared components on fixtures), not registered in production.
    ...(isProduction
      ? []
      : [
          {
            route: "/v2/kit",
            component: "v2/Kit",
            title: "UI kit v2 — OpenPost",
            props: (): InertiaPageProps => ({}),
          },
        ]),
  ];

  private setAuthCookie(res: Response, token: string): void {
    res.cookie(AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  }

  private registerAuthRoutes(): void {
    if (this.authRoutesRegistered) {
      return;
    }
    this.authRoutesRegistered = true;

    const parseForm = express.urlencoded({ extended: false });

    this.appManager.app.post("/auth/login", parseForm, async (req: Request, res: Response) => {
      const next = safeNext((req.body as Record<string, unknown>)?.next);
      try {
        const email = String((req.body as Record<string, unknown>)?.email ?? "");
        const password = String((req.body as Record<string, unknown>)?.password ?? "");
        const result = await loginUser(req, email, password);

        if (result.success && result.token) {
          this.setAuthCookie(res, result.token);
          res.redirect(302, next ?? "/");
          return;
        }
      } catch (error) {
        console.error("Login failed", error);
      }

      res.redirect(302, loginUrl(next, true));
    });

    this.appManager.app.post("/auth/logout", (_req: Request, res: Response) => {
      res.clearCookie(AUTH_COOKIE_NAME, { path: "/" });
      // The assistant chat's short adminizer session goes with the web session.
      clearAssistantSession(res, adminizerOf(this.appManager));
      res.redirect(302, "/login");
    });
  }

  /**
   * The guard goes in before the pages. The Inertia adapter resolves props without `res`, so the
   * redirect of unauthenticated visitors happens here; and the pages are registered by the
   * `inertiaPages` collection handler inside `_mount()`, before `mount()` runs.
   */
  override async _mount(): Promise<void> {
    this.appManager.app.use(createAuthGuard());
    this.registerLegacyRedirects();
    await super._mount();
  }

  override async mount(): Promise<void> {
    await super.mount();
    this.registerAuthRoutes();
    this.registerRootPublicFiles();
  }

  /** The uuid a former numeric id got (table `legacy_ids`, migration v18). */
  private async formerId(entity: string, oldId: number): Promise<string | null> {
    const [rows] = (await this.appManager.sequelize.query("SELECT new_id FROM legacy_ids WHERE entity = ? AND old_id = ? AND NOT dangling", {
      replacements: [entity, oldId],
    })) as [Array<{ new_id: string }>, unknown];
    return rows[0] ? String(rows[0].new_id) : null;
  }

  /** v1 pages are replaced by v2: old links (bookmarks, notifications) land on the new screens. */
  private registerLegacyRedirects(): void {
    const app = this.appManager.app;
    // Links sent before the paths named their models and before ids became uuids.
    app.use((req: Request, res: Response, next: express.NextFunction) => {
      if (req.method !== "GET" || !/^\/(p|project)\//.test(req.path)) {
        next();
        return;
      }
      void translateLink(req.originalUrl, (entity, oldId) => this.formerId(entity, oldId))
        .then((url) => (url === req.originalUrl ? next() : res.redirect(302, url)))
        .catch((error) => next(error));
    });
    app.get("/v2", (_req: Request, res: Response) => res.redirect(301, "/"));
    app.get("/projects/:id/calendar", (req: Request, res: Response) =>
      res.redirect(301, `/project/${encodeURIComponent(String(req.params.id))}/content/month`),
    );
    app.get("/projects/:id/settings", (req: Request, res: Response) =>
      res.redirect(301, `/project/${encodeURIComponent(String(req.params.id))}/settings`),
    );
  }

  /**
   * Browsers and crawlers ask for these at the site root, while Vite serves `web/public` under
   * the assets prefix (/openpost-assets/…). Served straight from `web/public`, so dev and the
   * built app answer the same.
   */
  private registerRootPublicFiles(): void {
    for (const file of ["favicon.ico", "robots.txt"]) {
      const filePath = path.join(webRoot, "public", file);
      this.appManager.app.get(`/${file}`, (_req: Request, res: Response) => {
        res.sendFile(filePath, { maxAge: "1d" });
      });
    }
  }
}

/** Where to go after signing in: only a path on this site, never another host. */
export function safeNext(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value === "/") return null;
  // Browsers read "//host" and "/\\host" as another site, and drop tabs and newlines first.
  if (/^\/[/\\]/.test(value) || /[\u0000-\u001f]/.test(value)) return null;
  return value;
}

function loginUrl(next: string | null, error = false): string {
  const params = new URLSearchParams();
  if (error) params.set("error", "1");
  if (next) params.set("next", next);
  const query = params.toString();
  return query ? `/login?${query}` : "/login";
}

// Express middleware that protects the authenticated pages. The Inertia adapter
// resolves props without access to `res`, so redirects for unauthenticated
// visitors are handled here, before the page routes run.
function createAuthGuard() {
  const protectedExact = new Set(["/", "/agents", "/profile", "/profile/app"]);
  const protectedPrefixes = ["/projects/", "/project/", "/p/"];
  return function authGuard(req: Request, res: Response, next: express.NextFunction): void {
    if (req.method !== "GET") {
      next();
      return;
    }

    const isProtected = protectedExact.has(req.path) || protectedPrefixes.some((p) => req.path.startsWith(p));
    if (!isProtected) {
      next();
      return;
    }

    void getUserFromRequest(req)
      .then((user) => {
        if (user) {
          (req as Request & { user?: AuthUser | null }).user = user;
          next();
        } else {
          res.redirect(302, loginUrl(safeNext(req.originalUrl)));
        }
      })
      .catch(() => res.redirect(302, loginUrl(safeNext(req.originalUrl))));
  };
}
