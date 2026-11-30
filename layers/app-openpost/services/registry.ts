import type { MediaService, MediaStorage, PlanScheduler, ProjectAccess, WorkerKeys, WorkflowService } from "./workflow/contracts.js";

/**
 * Service instances, set once in AppOpenPost.mount() (and by tests). Adapters (GraphQL, MCP,
 * routes) read them via getServices() at call time, never at import time.
 */
export interface OpenPostServices {
  workflow: WorkflowService;
  access: ProjectAccess;
  media: MediaService;
  storage: MediaStorage;
  scheduler: PlanScheduler;
  workerKeys: WorkerKeys;
}

let current: Partial<OpenPostServices> = {};

export function setServices(services: Partial<OpenPostServices>): void {
  current = { ...current, ...services };
}

export function getServices(): OpenPostServices {
  return current as OpenPostServices;
}

export function resetServices(): void {
  current = {};
}
