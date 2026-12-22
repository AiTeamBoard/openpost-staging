import { EventEmitter } from "node:events";

/**
 * Live updates: an in-process bus of «something changed» hints. The hint carries no data — only
 * which kind of entity changed and in which project — so the browser re-runs its GraphQL queries
 * (with the usual access checks) instead of trusting a pushed payload.
 *
 * Producers: Sequelize model hooks (services/live/modelHooks.ts) — UI mutations, MCP agent calls,
 * the plan scheduler and the notifier all write through the models, so all of them are covered.
 * Consumer: GET /graphql/live (routes/live.ts), one SSE stream per browser tab.
 */

export type LiveEntity =
  | "project"
  | "account"
  | "topic"
  | "publication"
  | "variant"
  | "revision"
  | "review"
  | "media"
  | "task"
  | "plan"
  | "worker"
  | "consult"
  | "note";

export interface LiveChange {
  entity: LiveEntity;
  /** null = unknown/global (workers, bulk writes without a project): delivered to everyone. */
  projectId: string | null;
}

/** What a subscriber receives: changes coalesced over a short window, deduplicated. */
export interface LiveBatch {
  entities: LiveEntity[];
  /** Projects touched in this batch; `null` inside means «some change without a project». */
  projectIds: Array<string | null>;
}

export interface LiveBus {
  publish(change: LiveChange): void;
  subscribe(listener: (batch: LiveBatch) => void): () => void;
  /** Number of subscribers (tests, health). */
  size(): number;
}

export function createLiveBus(opts: { coalesceMs?: number } = {}): LiveBus {
  const coalesceMs = opts.coalesceMs ?? 150;
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  let pending: LiveChange[] = [];
  let timer: NodeJS.Timeout | null = null;

  function flush(): void {
    timer = null;
    const changes = pending;
    pending = [];
    if (changes.length === 0) return;
    const batch: LiveBatch = {
      entities: [...new Set(changes.map((c) => c.entity))],
      projectIds: [...new Set(changes.map((c) => c.projectId))],
    };
    emitter.emit("batch", batch);
  }

  return {
    publish(change) {
      if (emitter.listenerCount("batch") === 0) return;
      pending.push(change);
      if (!timer) {
        timer = setTimeout(flush, coalesceMs);
        timer.unref?.();
      }
    },
    subscribe(listener) {
      emitter.on("batch", listener);
      return () => emitter.off("batch", listener);
    },
    size() {
      return emitter.listenerCount("batch");
    },
  };
}

let shared: LiveBus | null = null;

/** The process-wide bus (hooks publish into it, the SSE route reads it). */
export function liveBus(): LiveBus {
  if (!shared) shared = createLiveBus();
  return shared;
}
