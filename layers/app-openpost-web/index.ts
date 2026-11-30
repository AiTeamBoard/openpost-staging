import "reflect-metadata";
import path from "node:path";
import express, { type Request, type Response } from "express";
import { AppInertiajs, type InertiaPageProps } from "@nodeknit/app-inertiajs";
import {
  AUTH_COOKIE_NAME,
  login as loginUser,
  getUserFromRequest,
  requireUserFromRequest,
  type AuthUser,
} from "../app-openpost/services/AuthService.js";
import { buildDashboardPayload } from "../app-openpost/services/DashboardService.js";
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

function serializeUser(user: AuthUser): InertiaPageProps {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    timezone: user.timezone,
    language: user.language,
  };
}

async function buildAuthedPageProps(
  req: Request,
  extra: InertiaPageProps = {},
): Promise<InertiaPageProps> {
  const user = await requireUserFromRequest(req);
  const dashboard = await buildDashboardPayload(req, user);
  return {
    user: serializeUser(user),
    dashboard: dashboard as unknown as InertiaPageProps,
    ...extra,
  };
}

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
      }),
    },
    {
      route: "/",
      component: "Projects",
      title: "Проекты — OpenPost",
      props: (req: Request): Promise<InertiaPageProps> => buildAuthedPageProps(req),
    },
    {
      route: "/projects/:id/calendar",
      component: "Calendar",
      title: "Календарь — OpenPost",
      props: (req: Request): Promise<InertiaPageProps> =>
        buildAuthedPageProps(req, { projectId: String(req.params.id) }),
    },
    {
      route: "/projects/:id/settings",
      component: "Settings",
      title: "Настройки — OpenPost",
      props: (req: Request): Promise<InertiaPageProps> =>
        buildAuthedPageProps(req, { projectId: String(req.params.id) }),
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
      try {
        const email = String((req.body as Record<string, unknown>)?.email ?? "");
        const password = String((req.body as Record<string, unknown>)?.password ?? "");
        const result = await loginUser(req, email, password);

        if (result.success && result.token) {
          this.setAuthCookie(res, result.token);
          res.redirect(302, "/");
          return;
        }
      } catch (error) {
        console.error("Login failed", error);
      }

      res.redirect(302, "/login?error=1");
    });

    this.appManager.app.post("/auth/logout", (_req: Request, res: Response) => {
      res.clearCookie(AUTH_COOKIE_NAME, { path: "/" });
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
    await super._mount();
  }

  override async mount(): Promise<void> {
    await super.mount();
    this.registerAuthRoutes();
    this.registerRootPublicFiles();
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

// Express middleware that protects the authenticated pages. The Inertia adapter
// resolves props without access to `res`, so redirects for unauthenticated
// visitors are handled here, before the page routes run.
function createAuthGuard() {
  const protectedExact = new Set(["/"]);
  return function authGuard(req: Request, res: Response, next: express.NextFunction): void {
    if (req.method !== "GET") {
      next();
      return;
    }

    const isProtected = protectedExact.has(req.path) || req.path.startsWith("/projects/");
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
          res.redirect(302, "/login");
        }
      })
      .catch(() => res.redirect(302, "/login"));
  };
}
