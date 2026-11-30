import { readFileSync } from "node:fs";
import path from "node:path";

/** What is running: shown in the bottom-left corner of the web app. */
export interface BuildInfo {
  version: string;
  /** Short git commit; null outside a CI-built image. */
  commit: string | null;
  /** ISO time the container image was built; null outside a CI-built image. */
  builtAt: string | null;
}

const { version } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../../package.json"), "utf8"),
) as { version: string };

// The Dockerfile sets GIT_SHA and BUILD_TIME, to "unknown" when no build argument is given.
function known(value: string | undefined): string | null {
  return value && value !== "unknown" ? value : null;
}

export function buildInfo(): BuildInfo {
  return { version, commit: known(process.env.GIT_SHA), builtAt: known(process.env.BUILD_TIME) };
}
