/**
 * Boots the real app in a child process (temp SQLite + temp MEDIA_ROOT) and signs in over the real
 * login form. Used by the e2e tests next to it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** See flow.test.ts: tsx needs a tsconfig that includes wherever @nodeknit/* really live. */
function writeRuntimeTsconfig(dir: string): string {
  const moduleDirs = new Set<string>([path.join(ROOT, "local_modules")]);
  const scope = path.join(ROOT, "node_modules/@nodeknit");
  for (const entry of fs.existsSync(scope) ? fs.readdirSync(scope) : []) {
    try {
      moduleDirs.add(path.dirname(fs.realpathSync(path.join(scope, entry))));
    } catch {
      // a dangling link: ignore
    }
  }
  const file = path.join(dir, "tsconfig.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      extends: path.join(ROOT, "tsconfig.runtime.json"),
      include: [
        path.join(ROOT, "index.ts"),
        path.join(ROOT, "config/**/*.ts"),
        path.join(ROOT, "devtools/**/*.ts"),
        path.join(ROOT, "layers/**/*.ts"),
        ...[...moduleDirs].flatMap((d) => [path.join(d, "**/*.ts"), path.join(d, "**/*.tsx")]),
      ],
    }),
  );
  return file;
}

type GqlResult<T> = { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };

export interface App {
  base: string;
  tmp: string;
  cookie: string;
  logs: () => string;
  gqlRaw<T = any>(query: string, variables?: Record<string, unknown>): Promise<GqlResult<T>>;
  gql<T = any>(query: string, variables?: Record<string, unknown>): Promise<T>;
  stop(): Promise<void>;
}

export async function bootApp(extraEnv: Record<string, string> = {}): Promise<App> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openpost-e2e-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const tsconfig = writeRuntimeTsconfig(tmp);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_ENV;
  delete env.VITE_ENV;
  for (const key of Object.keys(env)) if (key.startsWith("VITEST")) delete env[key];
  Object.assign(env, {
    PORT: String(port),
    DB_DIALECT: "sqlite",
    DB_STORAGE: path.join(tmp, "openpost.sqlite"),
    MEDIA_ROOT: path.join(tmp, "media"),
    PLAN_SCHEDULER: "off",
    NOTIFIER: "off",
    MCP_ENABLED: "true",
    MCP_ADMIN_KEY: `e2e-admin-${Math.random().toString(36).slice(2)}`,
    AP_PASSWORD_SALT: "FIXTURE",
    JWT_SECRET: "openpost-e2e-jwt-secret",
    PUBLIC_URL: base,
    TELEGRAM_BOT_TOKEN: "",
    ...extraEnv,
  });

  let logs = "";
  const child: ChildProcess = spawn(path.join(ROOT, "node_modules/.bin/tsx"), ["--tsconfig", tsconfig, "./index.ts"], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  child.stdout?.on("data", (d) => (logs += String(d)));
  child.stderr?.on("data", (d) => (logs += String(d)));

  const stop = async () => {
    if (child.pid && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // gone
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  };

  try {
    const deadline = Date.now() + 45_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`app exited with ${child.exitCode}:\n${logs.slice(-4000)}`);
      if (Date.now() > deadline) throw new Error(`app did not answer /health:\n${logs.slice(-4000)}`);
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    const login = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "admin@openpost.io", password: "password" }),
      redirect: "manual",
    });
    const token = /openpost_token=([^;]+)/.exec(login.headers.get("set-cookie") ?? "")?.[1];
    if (!token) throw new Error(`login failed: ${login.status}`);
    const cookie = `openpost_token=${token}`;

    const gqlRaw = async <T,>(query: string, variables: Record<string, unknown> = {}) => {
      const res = await fetch(`${base}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ query, variables }),
      });
      return (await res.json()) as GqlResult<T>;
    };
    const gql = async <T,>(query: string, variables: Record<string, unknown> = {}) => {
      const result = await gqlRaw<T>(query, variables);
      if (result.errors?.length) {
        throw new Error(`GraphQL: ${result.errors.map((e) => `${e.extensions?.code ?? "?"} ${e.message}`).join("; ")}`);
      }
      return result.data as T;
    };
    return { base, tmp, cookie, logs: () => logs, gqlRaw, gql, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/** Polls `check` until it returns a truthy value (or throws after timeoutMs). */
export async function waitFor<T>(check: () => Promise<T>, timeoutMs = 15_000, stepMs = 200): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
