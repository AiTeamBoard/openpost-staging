import type { IMcpTool } from "@nodeknit/app-mcp";
import { accountsTools } from "./tools/accounts.js";
import { audiencesTools } from "./tools/audiences.js";
import { chunksTools } from "./tools/chunks.js";
import { plansTools } from "./tools/plans.js";
import { projectsTools } from "./tools/projects.js";
import { topicsTools } from "./tools/topics.js";
import { postTypesTools } from "./tools/postTypes.js";
import { workersTools } from "./tools/workers.js";
import { tasksTools } from "./tools/tasks.js";
import { contentTools } from "./tools/content.js";
import { mediaImportTools } from "./tools/mediaImport.js";
import { reviewTools } from "./tools/review.js";
import { publishTools } from "./tools/publish.js";
import { overviewTools } from "./tools/overview.js";
import { videoTools } from "./tools/video.js";
import { notesTools } from "./tools/notes.js";
import { snapshotTools } from "./tools/snapshot.js";
import { statsTools } from "./tools/stats.js";
import { consultTools } from "./tools/consult.js";
import { ownerTools } from "./tools/owner.js";

/**
 * All OpenPost MCP tools (collected by app-mcp via `@Collection mcpTools` in ../index.ts).
 * Wave 1 (D): projects/accounts/topics/plans/workers CRUD. Wave 2 (E): tasks/content/review/publish/overview.
 * Each group lives in ./tools/<group>.ts and exports `<group>Tools: IMcpTool[]`.
 * Callers: a worker key (`Authorization: Bearer opw_…`) or MCP_ADMIN_KEY — see ./install.ts.
 * Verdicts are the person's: the approve/reject tools (tools/owner.ts) exist only for an agent its owner marked
 * «действует от моего имени».
 */
export const OPENPOST_MCP_TOOLS: IMcpTool[] = [
  ...projectsTools,
  ...snapshotTools,
  ...accountsTools,
  ...audiencesTools,
  ...topicsTools,
  ...postTypesTools,
  ...chunksTools,
  ...plansTools,
  ...workersTools,
  ...tasksTools,
  ...contentTools,
  ...mediaImportTools,
  ...reviewTools,
  ...publishTools,
  ...overviewTools,
  ...videoTools,
  ...notesTools,
  ...statsTools,
  ...consultTools,
  ...ownerTools,
];
