/*
 * Live updates for the v2 UI. One EventSource per tab on GET /graphql/live (server:
 * layers/app-openpost/routes/live.ts). The server sends only «something changed» hints; every
 * subscriber re-runs its own GraphQL query, so data always comes through the usual GraphQL path.
 *
 * Refetch triggers: a «changes» event, a reconnect (events may have been missed while offline),
 * and the tab becoming visible again. They are debounced so a burst of agent writes = one refetch.
 *
 * Server down (deploy, restart, network): the stream errors → status «offline» (the shell shows
 * «Идёт загрузка, подождите…»), and GET /graphql/live/status is polled until it answers. Then:
 *  - another server version → window.location.reload() (new frontend);
 *  - the session is gone → reload (the server sends the login page);
 *  - same version → reconnect quietly, refetch, hide the overlay. Nothing on the page is reset.
 */
import * as React from "react";

export interface LiveSignal {
  /** Entities that changed (e.g. "task", "variant"); empty = «refetch everything» (reconnect, focus). */
  entities: string[];
  projectIds: Array<string | null>;
}

/** connecting: first connect; online: stream open; offline: lost, waiting for the server. */
export type LiveStatus = "connecting" | "online" | "offline";

type Listener = (signal: LiveSignal) => void;

const DEBOUNCE_MS = 300;
const LIVE_PATH = "/graphql/live";
const STATUS_PATH = "/graphql/live/status";
/** Short blips don't flash the overlay. */
const OFFLINE_GRACE_MS = 1500;
const PROBE_MIN_MS = 1000;
const PROBE_MAX_MS = 5000;

const listeners = new Set<Listener>();
const statusListeners = new Set<() => void>();
let source: EventSource | null = null;
let status: LiveStatus = "connecting";
/** Version of the server this page was loaded from (first `ready`). */
let pageVersion: string | null = null;
let lostConnection = false;
/** The stream has been open at least once (we had a session). */
let everOnline = false;
let graceTimer: ReturnType<typeof setTimeout> | null = null;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let probeDelay = PROBE_MIN_MS;
let timer: ReturnType<typeof setTimeout> | null = null;
let pending: LiveSignal | null = null;
let hiddenSince: number | null = null;

// ---- status --------------------------------------------------------------------------------

function setStatus(next: LiveStatus): void {
  if (status === next) return;
  status = next;
  for (const l of [...statusListeners]) l();
}

function reloadPage(): void {
  stopAll();
  window.location.reload();
}

/** A different build answered: reload; same build: keep the page. Returns true when reloading. */
function checkVersion(version: unknown): boolean {
  if (typeof version !== "string" || !version) return false;
  if (pageVersion === null) {
    pageVersion = version;
    return false;
  }
  if (version !== pageVersion) {
    reloadPage();
    return true;
  }
  return false;
}

// ---- refetch signals -----------------------------------------------------------------------

function schedule(signal: LiveSignal): void {
  pending = pending
    ? {
        entities: pending.entities.length === 0 || signal.entities.length === 0 ? [] : [...new Set([...pending.entities, ...signal.entities])],
        projectIds: [...new Set([...pending.projectIds, ...signal.projectIds])],
      }
    : signal;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const s = pending;
    pending = null;
    // A hidden tab doesn't refetch; it catches up when it becomes visible.
    if (!s || document.visibilityState === "hidden") return;
    for (const l of [...listeners]) {
      try {
        l(s);
      } catch {
        // one broken subscriber must not stop the others
      }
    }
  }, DEBOUNCE_MS);
}

const EVERYTHING: LiveSignal = { entities: [], projectIds: [] };

function onVisibility(): void {
  if (document.visibilityState === "hidden") {
    hiddenSince = Date.now();
    return;
  }
  if (hiddenSince !== null) {
    hiddenSince = null;
    schedule(EVERYTHING);
  }
}

// ---- connection ----------------------------------------------------------------------------

function openStream(): void {
  if (source || typeof EventSource === "undefined") return;
  const es = new EventSource(LIVE_PATH, { withCredentials: true });
  source = es;
  es.addEventListener("ready", (e) => {
    let version: unknown = null;
    try {
      version = (JSON.parse((e as MessageEvent<string>).data) as { version?: unknown }).version;
    } catch {
      // old server without a version: nothing to compare
    }
    if (checkVersion(version)) return;
    if (graceTimer) clearTimeout(graceTimer);
    graceTimer = null;
    probeDelay = PROBE_MIN_MS;
    everOnline = true;
    setStatus("online");
    // Changes may have happened while we were away.
    if (lostConnection) schedule(EVERYTHING);
    lostConnection = false;
  });
  es.addEventListener("changes", (e) => {
    try {
      const data = JSON.parse((e as MessageEvent<string>).data) as Partial<LiveSignal>;
      schedule({ entities: data.entities ?? [], projectIds: data.projectIds ?? [] });
    } catch {
      schedule(EVERYTHING);
    }
  });
  es.onerror = () => {
    // We take over reconnecting: a proxy 502 or a 401 would make EventSource give up anyway,
    // and the status probe tells «server down» from «new version» from «signed out».
    es.close();
    if (source === es) source = null;
    lostConnection = true;
    if (status === "online" && !graceTimer) {
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (!source || source.readyState !== EventSource.OPEN) setStatus("offline");
      }, OFFLINE_GRACE_MS);
    } else if (status === "connecting" && everOnline) {
      setStatus("offline");
    }
    scheduleProbe();
  };
}

function scheduleProbe(): void {
  if (probeTimer) return;
  probeTimer = setTimeout(() => void probe(), probeDelay);
  probeDelay = Math.min(PROBE_MAX_MS, Math.round(probeDelay * 1.5));
}

async function probe(): Promise<void> {
  probeTimer = null;
  if (!active()) return;
  try {
    const res = await fetch(STATUS_PATH, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body = (await res.json()) as { version?: unknown; authenticated?: unknown };
    if (checkVersion(body.version)) return;
    if (body.authenticated === false) {
      // Signed out while the page was open → reload to the login page. Never connected at all
      // (a page without a session) → stop instead of reloading in a loop.
      if (everOnline) reloadPage();
      else stopAll();
      return;
    }
    openStream();
  } catch {
    // still down (connection refused, 502 from the proxy, HTML error page)
    scheduleProbe();
  }
}

function active(): boolean {
  return listeners.size > 0 || statusListeners.size > 0;
}

function start(): void {
  if (typeof window === "undefined") return;
  if (source || probeTimer) return;
  openStream();
  document.addEventListener("visibilitychange", onVisibility);
}

function stopAll(): void {
  source?.close();
  source = null;
  if (probeTimer) clearTimeout(probeTimer);
  if (graceTimer) clearTimeout(graceTimer);
  probeTimer = null;
  graceTimer = null;
  if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
}

function release(): void {
  if (active()) return;
  stopAll();
  lostConnection = false;
  probeDelay = PROBE_MIN_MS;
  setStatus("connecting");
}

// ---- public API ----------------------------------------------------------------------------

/** Subscribe to live signals; the connection opens with the first subscriber and closes with the last. */
export function subscribeLive(listener: Listener): () => void {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
    release();
  };
}

/**
 * Calls `refresh` (the latest one passed) whenever the backend reports changes. Pass
 * `enabled: false` to pause (e.g. while a form is dirty or a query has no variables).
 */
export function useLiveRefresh(refresh: (signal: LiveSignal) => void, enabled = true): void {
  const ref = React.useRef(refresh);
  ref.current = refresh;
  React.useEffect(() => {
    if (!enabled) return;
    return subscribeLive((s) => ref.current(s));
  }, [enabled]);
}

/** Current status; with subscribeLiveStatus for non-React callers (and tests). */
export function getLiveStatus(): LiveStatus {
  return status;
}

export function subscribeLiveStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  start();
  return () => {
    statusListeners.delete(listener);
    release();
  };
}

/** Connection status for the UI (keeps the connection open while mounted). SSR: «connecting». */
export function useLiveStatus(): LiveStatus {
  return React.useSyncExternalStore(subscribeLiveStatus, () => status, () => "connecting");
}
