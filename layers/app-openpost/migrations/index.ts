import type { Migration } from "@nodeknit/app-manager";
import { down as downInit, up as upInit } from "./umzug/1764500000000_init.js";
import { down as downV2, up as upV2 } from "./umzug/1764600000000_v2.js";
import { down as downV3, up as upV3 } from "./umzug/1764700000000_v3_scheduling.js";
import { down as downV5, up as upV5 } from "./umzug/1764800000000_v5_drop_legacy.js";
import { down as downV6, up as upV6 } from "./umzug/1764900000000_v6_accounts.js";
import { down as downV7, up as upV7 } from "./umzug/1765000000000_v7_video_notes.js";
import { down as downV8, up as upV8 } from "./umzug/1765100000000_v8_video_notes_shared.js";
import { down as downV9, up as upV9 } from "./umzug/1765200000000_v9_post_types.js";
import { down as downV10, up as upV10 } from "./umzug/1765300000000_v10_variant_format.js";
import { down as downV11, up as upV11 } from "./umzug/1765400000000_v11_more_networks.js";
import { down as downV12, up as upV12 } from "./umzug/1765500000000_v12_task_progress.js";
import { down as downV13, up as upV13 } from "./umzug/1765600000000_v13_task_questions.js";
import { down as downV14, up as upV14 } from "./umzug/1765700000000_v14_audiences.js";
import { down as downV15, up as upV15 } from "./umzug/1765800000000_v15_plan_prototype.js";
import { down as downV16, up as upV16 } from "./umzug/1765900000000_v16_plan_variant_formats.js";
import { down as downV17, up as upV17 } from "./umzug/1766000000000_v17_chunks.js";
import { down as downV18, up as upV18 } from "./umzug/1766100000000_v18_uuid_ids.js";
import { down as downV19, up as upV19 } from "./umzug/1766200000000_v19_video_notes_sent.js";
import { down as downV20, up as upV20 } from "./umzug/1766400000000_v20_oauth_grants.js";
import { down as downV21, up as upV21 } from "./umzug/1766500000000_v21_exec.js";
import { down as downV22, up as upV22 } from "./umzug/1766600000000_v22_project_notes.js";
import { down as downV23, up as upV23 } from "./umzug/1766700000000_v23_consult.js";
import { down as downV24, up as upV24 } from "./umzug/1766800000000_v24_content_ideas.js";
import { down as downV25, up as upV25 } from "./umzug/1766900000000_v25_acts_for_owner.js";

import { down as downPostTypeFormats, up as upPostTypeFormats } from "./umzug/1767000000000_post_type_formats.js";
import { up as upV26, down as downV26 } from "./umzug/1767100000000_v26_post_stats.js";
import { up as upV27, down as downV27 } from "./umzug/1767200000000_v27_account_stats.js";
import { down as downV28, up as upV28 } from "./umzug/1767300000000_v28_unify_topics_post_types.js";
import { down as downAudienceRouting, up as upAudienceRouting } from "./umzug/1767400000000_audience_routing.js";
import { down as downAccountIsOwn, up as upAccountIsOwn } from "./umzug/1767500000000_account_is_own.js";

/**
 * The layer's schema. A model change needs a new migration here: ORM_ALTER=false, so nothing
 * is synced from the models. Names must never change — umzug stores them as `app-openpost:<name>`.
 */
export const migrations: Migration[] = [
  { name: "init", timestamp: 1764500000000, up: upInit, down: downInit },
  { name: "v2", timestamp: 1764600000000, up: upV2, down: downV2 },
  { name: "v3_scheduling", timestamp: 1764700000000, up: upV3, down: downV3 },
  { name: "v5_drop_legacy", timestamp: 1764800000000, up: upV5, down: downV5 },
  { name: "v6_accounts", timestamp: 1764900000000, up: upV6, down: downV6 },
  { name: "v7_video_notes", timestamp: 1765000000000, up: upV7, down: downV7 },
  { name: "v8_video_notes_shared", timestamp: 1765100000000, up: upV8, down: downV8 },
  { name: "v9_post_types", timestamp: 1765200000000, up: upV9, down: downV9 },
  { name: "v10_variant_format", timestamp: 1765300000000, up: upV10, down: downV10 },
  { name: "v11_more_networks", timestamp: 1765400000000, up: upV11, down: downV11 },
  { name: "v12_task_progress", timestamp: 1765500000000, up: upV12, down: downV12 },
  { name: "v13_task_questions", timestamp: 1765600000000, up: upV13, down: downV13 },
  { name: "v14_audiences", timestamp: 1765700000000, up: upV14, down: downV14 },
  { name: "v15_plan_prototype", timestamp: 1765800000000, up: upV15, down: downV15 },
  { name: "v16_plan_variant_formats", timestamp: 1765900000000, up: upV16, down: downV16 },
  { name: "v17_chunks", timestamp: 1766000000000, up: upV17, down: downV17 },
  { name: "v18_uuid_ids", timestamp: 1766100000000, up: upV18, down: downV18 },
  { name: "v19_video_notes_sent", timestamp: 1766200000000, up: upV19, down: downV19 },
  { name: "v20_oauth_grants", timestamp: 1766400000000, up: upV20, down: downV20 },
  { name: "v21_exec", timestamp: 1766500000000, up: upV21, down: downV21 },
  { name: "v22_project_notes", timestamp: 1766600000000, up: upV22, down: downV22 },
  { name: "v23_consult", timestamp: 1766700000000, up: upV23, down: downV23 },
  { name: "v24_content_ideas", timestamp: 1766800000000, up: upV24, down: downV24 },
  { name: "v25_acts_for_owner", timestamp: 1766900000000, up: upV25, down: downV25 },
  { name: "post_type_formats", timestamp: 1767000000000, up: upPostTypeFormats, down: downPostTypeFormats },
  { name: "v26_post_stats", timestamp: 1767100000000, up: upV26, down: downV26 },
  { name: "v27_account_stats", timestamp: 1767200000000, up: upV27, down: downV27 },
  { name: "v28_unify_topics_post_types", timestamp: 1767300000000, up: upV28, down: downV28 },
  { name: "audience_routing", timestamp: 1767400000000, up: upAudienceRouting, down: downAudienceRouting },
  { name: "account_is_own", timestamp: 1767500000000, up: upAccountIsOwn, down: downAccountIsOwn },
];
