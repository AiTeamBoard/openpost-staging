import express, { type Request, type Response } from "express";
import { AGENT_LOGIN_PATH, AGENT_SESSION_TTL_S, delegateOfWorker, takeLoginCode } from "../services/agentLogin.js";
import { AUTH_COOKIE_NAME, normalizeUser, signAgentSession } from "../services/AuthService.js";

type WithModels = Request & { appManager?: { sequelize?: { models?: Record<string, any> } } };

/** `GET /auth/agent?code=…` — the one-time address of openpost.browser.loginLink: signs the browser in and moves on. */
export function createAgentLoginRouter(options: { secureCookie?: boolean } = {}): express.Router {
  const router = express.Router();
  router.get(AGENT_LOGIN_PATH, (req: Request, res: Response, next) => {
    void (async () => {
      res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      // Express answers HEAD with the GET handler: a link checker must not spend the code.
      if (req.method !== "GET") return void res.status(204).end();

      const login = takeLoginCode(req.query.code);
      const delegate = login && (await delegateOfWorker(login.workerId));
      const row = delegate && (await (req as WithModels).appManager?.sequelize?.models?.UserAP?.findByPk(delegate.ownerId));
      const user = row ? normalizeUser(row.toJSON()) : null;
      if (!login || !delegate || !user) {
        res.status(400).type("text/plain; charset=utf-8").send("Ссылка входа недействительна: она работает один раз и 5 минут. Запросите новую.");
        return;
      }
      res.cookie(AUTH_COOKIE_NAME, signAgentSession(delegate.ownerId, delegate.workerId), {
        httpOnly: true,
        sameSite: "lax",
        secure: Boolean(options.secureCookie),
        path: "/",
        maxAge: AGENT_SESSION_TTL_S * 1000,
      });
      res.redirect(303, login.next ?? "/");
    })().catch(next);
  });
  return router;
}
