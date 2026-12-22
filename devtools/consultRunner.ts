/**
 * Conversation runner («Беседы»): answers ChatGPT's questions about a project with a Claude Code session that runs in
 * the project's folder and reads OpenPost through /agent/mcp. It only READS: the key is a consult key (server-side:
 * reading + consult.* only, mcp/scopes.ts), Claude gets read tools only, and every message from ChatGPT comes with
 * the rule «change nothing; changes go through OpenPost as a task».
 *
 *   OPENPOST_URL=https://openpost.example OPENPOST_KEY=opw_… npx tsx devtools/consultRunner.ts
 *
 * Env:
 *   OPENPOST_URL, OPENPOST_KEY  — the server and a key issued with scope "consult" («Агенты» → ключ для бесед,
 *                                 or openpost.workers.issueKey { scope: "consult" }).
 *   CONSULT_WORKDIR             — the folder Claude runs in and may read (default: the current one).
 *   CONSULT_PROJECT_ID          — answer only this project's conversations (default: every project of the key).
 *   CONSULT_NOTES_DIR           — mirror the project's notes there (one-way, OpenPost → folder), e.g. "$CONSULT_WORKDIR/chatgpt-notes".
 *   CLAUDE_BIN (claude), CONSULT_MODEL, CONSULT_CONCURRENCY (2), CONSULT_IDLE_MINUTES (10), CONSULT_TURN_MINUTES (10).
 *
 * One warm Claude process per conversation (stream-json in/out): the next message of the same conversation goes to the
 * same process, so the context stays. After a restart or an idle stop the session is resumed (`--resume`, its id is
 * kept in the conversation). Also a library: layers/app-openpost/test/consult/runner.test.ts drives `createConsultRunner` with a fake harness.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ---- the OpenPost side ---------------------------------------------------------------------

export interface ConsultMessage {
  seq: number;
  from: "chatgpt" | "worker" | "human";
  text: string;
  author: string | null;
}

export interface ConsultTurn {
  thread: { id: string; projectId: string; title: string | null };
  project: { id: string; name: string } | null;
  sessionId: string | null;
  rules: string;
  upToSeq: number;
  messages: ConsultMessage[];
  pending: ConsultMessage[];
}

export interface OpenPostClient {
  call<T = unknown>(tool: string, args?: Record<string, unknown>): Promise<T>;
}

/** Standard MCP over HTTP (/agent/mcp), the key in the header. Tool names as MCP clients see them: `consult_next`. */
export function openPostClient(baseUrl: string, key: string, fetchImpl: typeof fetch = fetch): OpenPostClient {
  const url = `${baseUrl.replace(/\/+$/, "")}/agent/mcp`;
  let id = 0;
  return {
    async call<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: tool, arguments: args } }),
      });
      if (!res.ok) throw new Error(`OpenPost ${tool}: HTTP ${res.status} ${await res.text().catch(() => "")}`.trim());
      const body = (await res.json()) as { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: { message: string } };
      if (body.error) throw new Error(`OpenPost ${tool}: ${body.error.message}`);
      const text = body.result?.content?.[0]?.text ?? "null";
      if (body.result?.isError) throw new Error(`OpenPost ${tool}: ${text}`);
      return JSON.parse(text) as T;
    },
  };
}

// ---- the harness side ----------------------------------------------------------------------

export interface HarnessSession {
  /** One turn: the text in, the answer and the session id out. */
  send(text: string): Promise<{ text: string; sessionId: string | null }>;
  close(): void;
  readonly alive: boolean;
}

export interface Harness {
  open(opts: { threadId: string; sessionId: string | null; systemPrompt: string }): HarnessSession;
}

export interface ClaudeHarnessOptions {
  bin?: string;
  workdir: string;
  model?: string;
  /** MCP config file with the OpenPost server (written by writeMcpConfig). */
  mcpConfigPath: string;
  turnMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** What Claude may use: reading files and OpenPost's tools (the key itself allows reading only). */
export const CLAUDE_ALLOWED = ["Read", "Grep", "Glob", "mcp__openpost"];
export const CLAUDE_DISALLOWED = [
  "Bash",
  "Edit",
  "Write",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task",
  // The runner answers and keeps the lease itself.
  "mcp__openpost__consult_next",
  "mcp__openpost__consult_reply",
  "mcp__openpost__consult_heartbeat",
];

/**
 * The MCP config Claude loads: OpenPost at /agent/mcp. The key is not written to the file: Claude expands
 * `${OPENPOST_KEY}` from the environment the runner passes it.
 */
export function writeMcpConfig(baseUrl: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "openpost-consult-"));
  const file = path.join(dir, "mcp.json");
  const config = {
    mcpServers: {
      openpost: { type: "http", url: `${baseUrl.replace(/\/+$/, "")}/agent/mcp`, headers: { Authorization: "Bearer ${OPENPOST_KEY}" } },
    },
  };
  writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
  return file;
}

/** Claude Code in print mode with stream-json in and out: one process per conversation, one result per turn. */
export function claudeHarness(opts: ClaudeHarnessOptions): Harness {
  return {
    open({ sessionId, systemPrompt }) {
      const args = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--mcp-config",
        opts.mcpConfigPath,
        "--strict-mcp-config",
        "--allowedTools",
        ...CLAUDE_ALLOWED,
        "--disallowedTools",
        ...CLAUDE_DISALLOWED,
        "--append-system-prompt",
        systemPrompt,
        ...(sessionId ? ["--resume", sessionId] : []),
        ...(opts.model ? ["--model", opts.model] : []),
      ];
      const child: ChildProcessWithoutNullStreams = spawn(opts.bin ?? "claude", args, { cwd: opts.workdir, env: opts.env ?? process.env });
      let alive = true;
      let currentSession = sessionId;
      let buffer = "";
      let waiting: { resolve: (v: { text: string; sessionId: string | null }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null;
      let stderr = "";

      const finish = (error: Error | null, text = "") => {
        if (!waiting) return;
        const { resolve, reject, timer } = waiting;
        waiting = null;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve({ text, sessionId: currentSession });
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        let index: number;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) continue;
          let event: { type?: string; subtype?: string; session_id?: string; result?: string; is_error?: boolean };
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.session_id) currentSession = event.session_id;
          if (event.type === "result") {
            if (event.is_error || event.subtype !== "success") finish(new Error(`claude: ${event.subtype ?? "error"} ${event.result ?? ""}`.trim()));
            else finish(null, String(event.result ?? "").trim());
          }
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      child.on("exit", (code) => {
        alive = false;
        finish(new Error(`claude exited (${code ?? "signal"}): ${stderr.trim().split("\n").slice(-3).join(" ")}`));
      });
      child.on("error", (error) => {
        alive = false;
        finish(error);
      });

      return {
        get alive() {
          return alive;
        },
        send(text) {
          if (!alive) return Promise.reject(new Error("claude is not running"));
          if (waiting) return Promise.reject(new Error("a turn is already running"));
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              finish(new Error("claude took too long"));
              child.kill("SIGTERM");
            }, opts.turnMs ?? 10 * 60_000);
            waiting = { resolve, reject, timer };
            child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`);
          });
        },
        close() {
          if (alive) child.stdin.end();
          setTimeout(() => alive && child.kill("SIGTERM"), 5000).unref();
        },
      };
    },
  };
}

// ---- prompts -------------------------------------------------------------------------------

export function systemPromptFor(turn: ConsultTurn): string {
  const project = turn.project ? `«${turn.project.name}» (id ${turn.project.id})` : turn.thread.projectId;
  return [
    `You answer a conversation («Беседа», id ${turn.thread.id}) about the OpenPost project ${project}.`,
    "Read the project with the OpenPost tools (mcp__openpost__*: projects_snapshot first, then tasks_*, overview_*, content_*, notes_*, chunks_*…) " +
      "and the files of this folder. You can only read; you cannot change anything, and you must not try.",
    "Your final message is sent back as the answer as is: write it for the person reading ChatGPT, in the language of the question, " +
      "short and concrete, with ids or links when they help. If you don't know, say so; never make data up.",
    turn.rules,
  ].join("\n\n");
}

const FROM_LABEL: Record<ConsultMessage["from"], string> = { chatgpt: "ChatGPT", human: "Человек в OpenPost", worker: "Ты" };

/** The rule goes in front of every message, not only the first: a long conversation washes it out. */
export function turnPrompt(turn: ConsultTurn): string {
  const messages = turn.pending.map((m) => `[${FROM_LABEL[m.from]}${m.author ? ` — ${m.author}` : ""}]\n${m.text}`).join("\n\n");
  return `${turn.rules}\n---\n${messages}`;
}

// ---- the runner ----------------------------------------------------------------------------

export interface RunnerOptions {
  client: OpenPostClient;
  harness: Harness;
  projectId?: string | null;
  concurrency?: number;
  idleMs?: number;
  heartbeatMs?: number;
  /** Long poll of consult.next, seconds. */
  waitSeconds?: number;
  notesDir?: string | null;
  notesEveryMs?: number;
  log?: (message: string) => void;
}

export function createConsultRunner(opts: RunnerOptions) {
  const sessions = new Map<string, { session: HarnessSession; lastUsed: number }>();
  const busy = new Set<string>();
  const log = opts.log ?? ((message: string) => console.log(`[consult] ${message}`));
  const concurrency = Math.max(1, opts.concurrency ?? 2);
  let stopped = false;
  let lastNotes = 0;

  function sessionFor(turn: ConsultTurn): HarnessSession {
    const known = sessions.get(turn.thread.id);
    if (known?.session.alive) return known.session;
    const session = opts.harness.open({ threadId: turn.thread.id, sessionId: turn.sessionId, systemPrompt: systemPromptFor(turn) });
    sessions.set(turn.thread.id, { session, lastUsed: Date.now() });
    return session;
  }

  function closeIdle(): void {
    const idleMs = opts.idleMs ?? 10 * 60_000;
    for (const [threadId, entry] of sessions) {
      if (busy.has(threadId) || Date.now() - entry.lastUsed < idleMs) continue;
      entry.session.close();
      sessions.delete(threadId);
    }
  }

  /** Answers one taken conversation; keeps the lease meanwhile. Errors are answered too, so ChatGPT is not left waiting. */
  async function answer(turn: ConsultTurn): Promise<void> {
    const threadId = turn.thread.id;
    busy.add(threadId);
    const beat = setInterval(() => {
      void opts.client.call("consult_heartbeat", { threadId }).catch((e: Error) => log(`heartbeat ${threadId}: ${e.message}`));
    }, opts.heartbeatMs ?? 60_000);
    try {
      let result: { text: string; sessionId: string | null };
      try {
        result = await sessionFor(turn).send(turnPrompt(turn));
      } catch (error) {
        // A dead or stale session: start over from the saved session id once.
        log(`thread ${threadId}: ${(error as Error).message}; retrying with a fresh process`);
        sessions.get(threadId)?.session.close();
        sessions.delete(threadId);
        result = await sessionFor(turn).send(turnPrompt(turn));
      }
      sessions.get(threadId)!.lastUsed = Date.now();
      await opts.client.call("consult_reply", {
        threadId,
        text: result.text || "(пустой ответ)",
        upToSeq: turn.upToSeq,
        ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      });
      log(`thread ${threadId}: answered`);
    } catch (error) {
      log(`thread ${threadId}: ${(error as Error).message}`);
      await opts.client
        .call("consult_reply", {
          threadId,
          text: `Агент проекта не смог ответить: ${(error as Error).message.slice(0, 300)}. Спросите ещё раз чуть позже.`,
          upToSeq: turn.upToSeq,
        })
        .catch((e: Error) => log(`thread ${threadId}: could not report the error: ${e.message}`));
    } finally {
      clearInterval(beat);
      busy.delete(threadId);
    }
  }

  /** Mirrors the notes (OpenPost → folder): `<notesDir>/<path>`, or `<notesDir>/<projectId>/<path>` for several projects. */
  async function mirrorNotes(): Promise<number> {
    if (!opts.notesDir) return 0;
    const root = path.resolve(opts.notesDir);
    const projects = opts.projectId
      ? [opts.projectId]
      : ((await opts.client.call<{ items: Array<{ id: string }> }>("projects_list")).items ?? []).map((p) => p.id);
    let written = 0;
    for (const projectId of projects) {
      const list = await opts.client.call<{ items: Array<{ path: string }> }>("notes_list", { projectId });
      for (const item of list.items) {
        const note = await opts.client.call<{ content: string }>("notes_get", { projectId, path: item.path });
        const target = path.resolve(root, opts.projectId ? "" : projectId, item.path);
        if (!target.startsWith(`${root}${path.sep}`)) continue; // paths are checked by OpenPost; never leave the folder anyway
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, note.content);
        written += 1;
      }
    }
    return written;
  }

  /** One poll: takes a waiting conversation if there is room, answers it in the background. */
  async function step(): Promise<ConsultTurn | null> {
    closeIdle();
    if (opts.notesDir && Date.now() - lastNotes > (opts.notesEveryMs ?? 120_000)) {
      lastNotes = Date.now();
      await mirrorNotes().catch((e: Error) => log(`notes: ${e.message}`));
    }
    if (busy.size >= concurrency) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return null;
    }
    const turn = await opts.client.call<ConsultTurn | null>("consult_next", {
      waitSeconds: opts.waitSeconds ?? 50,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
    });
    if (turn) {
      log(`thread ${turn.thread.id}: ${turn.pending.length} message(s) from ${turn.project?.name ?? turn.thread.projectId}`);
      void answer(turn);
    }
    return turn;
  }

  return {
    step,
    answer,
    mirrorNotes,
    get busy() {
      return busy.size;
    },
    async run(): Promise<void> {
      log("waiting for conversations…");
      while (!stopped) {
        try {
          await step();
        } catch (error) {
          log(`poll failed: ${(error as Error).message}; again in 10 s`);
          await new Promise((resolve) => setTimeout(resolve, 10_000));
        }
      }
    },
    stop(): void {
      stopped = true;
      for (const entry of sessions.values()) entry.session.close();
      sessions.clear();
    },
  };
}

// ---- CLI -----------------------------------------------------------------------------------

async function main(): Promise<void> {
  const url = process.env.OPENPOST_URL;
  const key = process.env.OPENPOST_KEY;
  if (!url || !key) {
    console.error("Set OPENPOST_URL and OPENPOST_KEY (a key with scope consult).");
    process.exit(2);
  }
  const client = openPostClient(url, key);
  const me = (await client.call<{ worker: { name?: string; scope?: string | null } | null }>("workers_me").catch(() => null))?.worker ?? null;
  if (me && me.scope !== "consult") {
    console.warn("[consult] this key is not a consult key: the server will not limit it to reading. Issue one with scope consult.");
  }
  const workdir = path.resolve(process.env.CONSULT_WORKDIR ?? process.cwd());
  const runner = createConsultRunner({
    client,
    harness: claudeHarness({
      bin: process.env.CLAUDE_BIN,
      workdir,
      model: process.env.CONSULT_MODEL,
      mcpConfigPath: writeMcpConfig(url),
      turnMs: Number(process.env.CONSULT_TURN_MINUTES ?? 10) * 60_000,
      env: { ...process.env, OPENPOST_KEY: key },
    }),
    projectId: process.env.CONSULT_PROJECT_ID || null,
    concurrency: Number(process.env.CONSULT_CONCURRENCY ?? 2),
    idleMs: Number(process.env.CONSULT_IDLE_MINUTES ?? 10) * 60_000,
    notesDir: process.env.CONSULT_NOTES_DIR || null,
  });
  // «Агенты» shows which folder, machine and model answer the conversations.
  await client
    .call("workers_announce", {
      runner: { name: path.basename(workdir), host: hostname(), version: "consult", defaultExec: { harness: "claude", model: process.env.CONSULT_MODEL || null } },
    })
    .catch((error) => console.warn(`[consult] announce failed: ${(error as Error).message}`));
  console.log(`[consult] ${me?.name ?? "runner"} in ${workdir}`);
  process.on("SIGINT", () => {
    runner.stop();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    runner.stop();
    process.exit(0);
  });
  await runner.run();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
