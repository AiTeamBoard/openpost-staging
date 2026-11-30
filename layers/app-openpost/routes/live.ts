import express, { type Request, type Response } from "express";
import type { LiveBatch, LiveBus } from "../services/live/bus.js";
import type { Actor, ProjectAccess } from "../services/workflow/contracts.js";

/**
 * GET /graphql/live — Server-Sent Events for the v2 UI (signed-in users only, cookie session).
 *
 *   event: ready     data: {"version":"<build>"}                — connected (also after a reconnect)
 *   event: changes   data: {"entities":["task"],"projectIds":[3]} — refetch your GraphQL queries
 *   : ping                                                     — keep-alive comment every 25 s
 *
 * Only projects the user can see are announced; changes without a project (workers, bulk writes)
 * go to everyone with `null` — they carry no data, the refetch itself is access-checked.
 *
 * GET /graphql/live/status → {"version","authenticated"}: polled by the UI while the server is
 * unreachable (deploy/restart); a different version means «reload the page».
 */

export interface LiveRouterDeps {
  resolveActor: (req: Request) => Promise<Actor | null>;
  access: () => ProjectAccess;
  bus: () => LiveBus;
  pingMs?: number;
  /** Build version (services/live/version.ts). */
  version: string;
}

export const LIVE_PATH = "/graphql/live";
export const LIVE_STATUS_PATH = "/graphql/live/status";

export function createLiveRouter(deps: LiveRouterDeps): express.Router {
  const router = express.Router();
  const pingMs = deps.pingMs ?? 25_000;

  router.get(LIVE_STATUS_PATH, async (req: Request, res: Response) => {
    const actor = await deps.resolveActor(req).catch(() => null);
    res.setHeader("Cache-Control", "no-store");
    res.json({ version: deps.version, authenticated: actor?.type === "user" });
  });

  router.get(LIVE_PATH, async (req: Request, res: Response) => {
    const actor = await deps.resolveActor(req).catch(() => null);
    if (!actor || actor.type !== "user") {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    // null = sees every project (admin).
    let visible: Set<number> | null = null;
    const refreshVisible = async () => {
      const ids = await deps.access().projectIdsFor(actor);
      visible = ids === null ? null : new Set(ids);
    };
    try {
      await refreshVisible();
    } catch {
      res.status(500).json({ error: "Cannot resolve projects" });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    req.socket.setKeepAlive?.(true);
    req.socket.setTimeout?.(0);

    let closed = false;
    const write = (chunk: string) => {
      if (!closed) res.write(chunk);
    };
    write(`retry: 3000\n\nevent: ready\ndata: ${JSON.stringify({ version: deps.version })}\n\n`);

    const onBatch = async (batch: LiveBatch) => {
      let projectIds = batch.projectIds;
      if (visible) {
        // A project created after connecting (or shared later) isn't in the set yet.
        if (projectIds.some((id) => id !== null && !visible!.has(id))) await refreshVisible().catch(() => undefined);
        const seen = visible as Set<number> | null;
        if (seen) projectIds = projectIds.filter((id) => id === null || seen.has(id));
      }
      if (projectIds.length === 0) return;
      write(`event: changes\ndata: ${JSON.stringify({ entities: batch.entities, projectIds })}\n\n`);
    };

    const unsubscribe = deps.bus().subscribe((batch) => void onBatch(batch));
    const ping = setInterval(() => write(": ping\n\n"), pingMs);
    ping.unref?.();

    req.on("close", () => {
      closed = true;
      clearInterval(ping);
      unsubscribe();
    });
  });

  return router;
}
