import { AbstractApp, AppManager, Collection, type Migration } from "@nodeknit/app-manager";
import { registerRequestAuthenticator, registerTokenResolver } from "../app-openpost/services/AuthService.js";
import { migrations } from "./migrations/index.js";
import { MobileDeviceModel } from "./models/MobileDevice.js";
import { MobilePairingCodeModel } from "./models/MobilePairingCode.js";
import { DEVICE_TOKEN_PREFIX, resolveDeviceToken } from "./lib/devices.js";
import { userOfSignedRequest } from "./lib/signedUrl.js";
import { mobileCors, moveAfterExpressInit } from "./http/cors.js";
import { graphqlDeviceGuard } from "./http/graphqlGuard.js";
import { adminizerOf } from "../app-openpost/assistant/group.js";
import { createMobileApiRouter } from "./http/router.js";
import { createWebRouter } from "./http/web.js";
import { createWellKnownRouter } from "./http/wellKnown.js";
import { createApprovalPush, installApprovalPushHook } from "./lib/push/approvals.js";
import { createEventPush, installEventPushHooks } from "./lib/push/events.js";
import { pushProvider } from "./lib/push/index.js";

export const MOBILE_API_PATH = "/api/mobile";

/**
 * The OpenPost app (Android, wasm, later iOS / desktop) connects here: password or one-time QR code →
 * a device token `opm_…`, which then works as a bearer everywhere the web session does — GraphQL v2,
 * the live stream, media and uploads (AuthService token resolver). Signed short-lived links for the
 * player, CORS for bearer requests, and the web's «Подключить приложение» (cookie only). README.md.
 *
 * Push: the app gives each device its FCM token (`PUT /devices/me/push`); a variant going to review, an agent's
 * question, a failed publication or task, a publication out, a finished task and new feedback reach the phones of
 * the project's owner and the administrators (lib/push). Off without `FCM_SERVICE_ACCOUNT`.
 *
 * No MCP tools here on purpose: a device token equals its person and can approve.
 */
export default class AppOpenPostMobileApi extends AbstractApp {
  appId = "app-openpost-mobile-api";
  name = "OpenPost Mobile API";

  @Collection
  models = [MobileDeviceModel, MobilePairingCodeModel];

  @Collection
  migrations: Migration[] = migrations;

  private unregister: Array<() => void> = [];

  constructor(appManager: AppManager) {
    super(appManager);
  }

  async mount(): Promise<void> {
    this.unregister.push(registerTokenResolver(DEVICE_TOKEN_PREFIX, resolveDeviceToken));
    this.unregister.push(registerRequestAuthenticator(userOfSignedRequest));

    const app = this.appManager.app as any;
    // /media and /graphql/live are mounted by app-openpost before this layer: CORS goes to the front.
    app.use(mobileCors);
    if (!moveAfterExpressInit(app)) console.warn("[openpost/mobile-api] express stack not found; CORS runs after earlier routes");

    // Before app-graphql's POST /graphql (mounted after the layers): a dead device token → 401.
    app.use(graphqlDeviceGuard);
    // Public Universal Links / App Links verification files (no auth, no redirects).
    app.use(createWellKnownRouter());
    app.use(`${MOBILE_API_PATH}/web`, createWebRouter());
    app.use(MOBILE_API_PATH, createMobileApiRouter({ adminizer: () => adminizerOf(this.appManager) }));
    console.log(`[openpost/mobile-api] app connection API at ${MOBILE_API_PATH}`);

    // «Ждёт согласования» → a push to the owner and the administrators (off without FCM_SERVICE_ACCOUNT).
    this.unregister.push(installApprovalPushHook(createApprovalPush()));
    // The rest: agent's question, failed publication / task, published, finished task, new feedback (lib/push/events.ts).
    this.unregister.push(installEventPushHooks(createEventPush()));
    const push = pushProvider();
    console.log(`[openpost/mobile-api] push notifications: ${push.configured() ? "on (FCM)" : "off (no FCM_SERVICE_ACCOUNT)"}`);
  }

  async unmount(): Promise<void> {
    for (const fn of this.unregister.splice(0)) fn();
  }
}
