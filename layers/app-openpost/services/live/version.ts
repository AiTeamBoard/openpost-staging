/**
 * Server build version, sent to the browser (SSE `ready`, GET /graphql/live/status). When it
 * differs from the one a tab started with, the tab reloads to pick up the new frontend.
 *
 * Docker image: GIT_SHA + BUILD_TIME (Dockerfile build args) — a restart of the same image keeps the
 * version, a deploy changes it. Without them (dev): the process start time, so a restarted dev
 * server also reloads open tabs.
 */
function known(v: string | undefined): string | null {
  const s = v?.trim();
  return s && s !== "unknown" ? s : null;
}

const fromBuild = [known(process.env.GIT_SHA), known(process.env.BUILD_TIME)].filter(Boolean).join("@");

export const SERVER_VERSION: string = known(process.env.APP_VERSION) ?? (fromBuild || `start-${Date.now()}`);
