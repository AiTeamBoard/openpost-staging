import type { NextFunction, Request, Response } from "express";
import { AUTH_COOKIE_NAME, getUserFromRequest } from "../../app-openpost/services/AuthService.js";
import { DEVICE_TOKEN_PREFIX } from "../lib/devices.js";

/**
 * `/graphql` answers 200 with `UNAUTHENTICATED` in `errors` to a request without a user (that is how the
 * web reads it). For the app a signed-out device must be unmistakable: a device token (`opm_…`) that is
 * unknown, revoked or outlived a password change gets HTTP 401 with the same GraphQL error body. Requests
 * with a cookie, a JWT or no token pass untouched. The resolved user is kept on the request, so the
 * GraphQL auth middleware does not look the token up again.
 */
export function graphqlDeviceGuard(req: Request, res: Response, next: NextFunction): void {
  const path = (req.originalUrl ?? req.url ?? "").split("?")[0];
  // The web session's cookie wins over a bearer in AuthService: such requests are the web's.
  if (path !== "/graphql" || req.method !== "POST" || String(req.headers.cookie ?? "").includes(`${AUTH_COOKIE_NAME}=`)) return next();
  const header = String(req.headers.authorization ?? "");
  const m = /^bearer\s+(\S+)/i.exec(header.trim());
  if (!m || !m[1].startsWith(DEVICE_TOKEN_PREFIX)) return next();
  void getUserFromRequest(req)
    .then((user) => {
      if (user) {
        (req as Request & { user?: unknown }).user = user;
        next();
        return;
      }
      res.setHeader("WWW-Authenticate", 'Bearer error="invalid_token"');
      res.status(401).json({ errors: [{ message: "Authentication required", extensions: { code: "UNAUTHENTICATED" } }] });
    })
    .catch(next);
}
