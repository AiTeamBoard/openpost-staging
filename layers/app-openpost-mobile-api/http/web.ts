import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { AUTH_COOKIE_NAME, getUserFromRequest, type AuthUser } from "../../app-openpost/services/AuthService.js";
import { parseId } from "../../app-openpost/models/ids.js";
import { MobileDeviceModel } from "../models/MobileDevice.js";
import { deviceDTO, listDevices } from "../lib/devices.js";
import { MobileError } from "../lib/errors.js";
import { createPairingCode, pairingTtlSeconds } from "../lib/pairing.js";
import { fail, send, serverName, serverUrlOf, PROTOCOL_VERSION } from "./router.js";

/**
 * The web's side of «Подключить приложение» at `/api/mobile/web`: a one-time pairing code (QR), the
 * connected devices and «Отключить». Signed-in web session (cookie) only — never a bearer, so neither a
 * device nor an agent can mint codes or drop devices; there is no MCP tool for any of this on purpose
 * (a device token equals its person and can approve). Same-origin only: no CORS, JSON bodies only and a
 * matching Origin, so a foreign page cannot post here with the person's cookie.
 */

/** `openpost://connect?v=1&server=<url>&code=<ABCD-EFGH>&name=<server name>` (README.md, «QR»). */
export function qrPayloadOf(server: string, code: string, name: string): string {
  const q = new URLSearchParams({ v: String(PROTOCOL_VERSION), server, code, name });
  return `openpost://connect?${q}`;
}

type Authed = Request & { webUser?: AuthUser };

async function cookieOnly(req: Request, res: Response, next: NextFunction) {
  try {
    const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
    const cookie = cookies?.[AUTH_COOKIE_NAME];
    if (typeof cookie !== "string" || !cookie.trim()) throw new MobileError("unauthorized", "Войдите в OpenPost в браузере");
    if (req.method !== "GET") {
      const type = String(req.headers["content-type"] ?? "");
      if (!type.toLowerCase().startsWith("application/json")) throw new MobileError("invalid", "Content-Type: application/json");
      const origin = req.headers.origin;
      if (origin && origin !== "null") {
        const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "");
        let originHost = "";
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = "";
        }
        if (originHost !== host) throw new MobileError("forbidden", "Cross-origin request");
      }
    }
    // The cookie wins over any bearer in getUserFromRequest: this is the web session's user.
    const user = await getUserFromRequest(req);
    if (!user) throw new MobileError("unauthorized", "Войдите в OpenPost в браузере");
    // A device token is the person for good: an agent's session, which the person can end, gets none.
    if (user.delegate) throw new MobileError("forbidden", "Это вход агента: приложения и устройства подключает только сам человек");
    (req as Authed).webUser = user;
    next();
  } catch (error) {
    fail(res, error);
  }
}

export function createWebRouter(): Router {
  const router = express.Router();
  router.use(express.json({ limit: "16kb" }));
  router.use(cookieOnly);

  router.post("/pairing-codes", async (req, res) => {
    try {
      const user = (req as Authed).webUser!;
      const { code, expiresAt } = await createPairingCode(Number(user.id));
      const server = serverUrlOf(req);
      send(res, {
        code,
        expiresAt: expiresAt.toISOString(),
        ttlSeconds: pairingTtlSeconds(),
        server,
        serverName: serverName(),
        qr: qrPayloadOf(server, code, serverName()),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  router.get("/devices", async (req, res) => {
    try {
      const user = (req as Authed).webUser!;
      const rows = await listDevices(Number(user.id));
      send(res, { devices: rows.map((r) => deviceDTO(r)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete("/devices/:id", async (req, res) => {
    try {
      const user = (req as Authed).webUser!;
      const id = parseId(req.params.id);
      const removed = id ? await MobileDeviceModel.destroy({ where: { id, ownerId: Number(user.id) } }) : 0;
      if (!removed) throw new MobileError("not_found", "Устройство не найдено");
      send(res, { ok: true });
    } catch (error) {
      fail(res, error);
    }
  });

  router.use((_req, res) => fail(res, new MobileError("not_found", "Нет такого метода")));
  return router;
}
