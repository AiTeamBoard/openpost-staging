import type { Migration } from "@nodeknit/app-manager";
import { down as downDevices, up as upDevices } from "./umzug/1766200000000_mobile_devices.js";
import { down as downPush, up as upPush } from "./umzug/1766300000000_mobile_push_token.js";

/** The layer's schema (ORM_ALTER=false). Names must never change — umzug stores them as `app-openpost-mobile-api:<name>`. */
export const migrations: Migration[] = [
  { name: "mobile_devices", timestamp: 1766200000000, up: upDevices, down: downDevices },
  { name: "mobile_push_token", timestamp: 1766300000000, up: upPush, down: downPush },
];
