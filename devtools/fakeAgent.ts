/**
 * Fake OpenPost agent: talks to /mcp over HTTP exactly like a real worker would, so the whole
 * approval flow can be watched in the UI without an LLM.
 *
 *   npx tsx devtools/fakeAgent.ts --url http://localhost:17280 --key opw_… [--once] [--fail-publish] [--schedule=vk] [--poll 5]
 *
 * Env: OPENPOST_URL, OPENPOST_KEY (instead of --url/--key), FAIL_PUBLISH=1 (every publish fails) or
 * FAIL_PUBLISH=dzen,vk (only these networks fail), SCHEDULE=vk,dzen (networks where the agent queues
 * the post with the platform's own delayed posting → openpost.publish.scheduled, then a verify task
 * → publish.done), SCHEDULE_DELAY_SECONDS (default: the variant's time, else 60 s from now).
 * verify tasks are answered with publish.done; unschedule tasks with tasks.complete.
 *
 * Endpoints used: GET /mcp, GET /mcp/group/:g, POST /mcp/call/:tool and the media upload PUT
 * (`uploadUrl` of openpost.content.media.uploadSlot). The key always goes in `Authorization: Bearer`.
 *
 * Also a library: tests/e2e/flow.test.ts drives it step by step (`agent.step()`).
 */
import { deflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";

// ---- shapes returned by the MCP tools (subset the agent reads) ----------------------------

export interface AgentTask {
  id: number;
  projectId: number;
  type: "generate" | "revise" | "publish" | "update_listing" | "verify" | "unschedule" | string;
  status: string;
  title: string;
  instructions: string | null;
  payload?: Record<string, unknown>;
  publicationId: number | null;
  variantId: number | null;
  accountIds: number[];
  lockedUntil: string | null;
}

export interface AgentVariant {
  id: number;
  publicationId: number;
  accountId: number | null;
  status: string;
  content: string;
  mediaIds: number[];
  scheduledAt?: string | null;
  platformScheduledAt?: string | null;
  externalUrl?: string | null;
}

export interface AgentRevision {
  id: number;
  number: number;
  content: string;
  title: string | null;
  mediaIds: number[];
}

export interface AgentTaskContext {
  task: AgentTask;
  project: { id: number; name: string; agentPrompt: string | null; timezone: string };
  topic: { id: number; name: string; prompt: string | null; expectedOutput: string | null; formats: string[] } | null;
  accounts: Array<{ id: number; name: string; socialNetwork: string; category: string; url: string | null; postingDescription: string | null }>;
  variant: AgentVariant | null;
  currentRevision: AgentRevision | null;
  lastFeedback: string | null;
}

export type StepOutcome =
  | { kind: "generated"; publicationId: number; variantIds: number[]; mediaIds: number[] }
  | { kind: "revised"; variantId: number; revisionId: number; feedback: string | null }
  | { kind: "published"; variantId: number; externalUrl: string; screenshotMediaId: number }
  | { kind: "publish_failed"; variantId: number; reason: string }
  | { kind: "scheduled"; variantId: number; scheduledFor: string; externalUrl: string }
  | { kind: "verified"; variantId: number; externalUrl: string }
  | { kind: "unscheduled"; variantId: number | null }
  | { kind: "released"; reason: string };

export interface StepResult {
  context: AgentTaskContext;
  outcome: StepOutcome;
}

export interface FakeAgentOptions {
  /** Base URL of OpenPost, e.g. http://localhost:17280 (no trailing /mcp). */
  url: string;
  /** Worker key `opw_…` (or MCP_ADMIN_KEY). */
  key: string;
  /** true → every publish task fails; a function decides per task (e.g. by the account's network). */
  failPublish?: boolean | ((context: AgentTaskContext) => boolean);
  /**
   * Networks (or a predicate) where the agent queues the post with the platform's own delayed posting
   * (openpost.publish.scheduled) instead of posting it now.
   */
  schedule?: string[] | ((context: AgentTaskContext) => boolean);
  /** scheduledFor = now + this (ms); default: the variant's scheduledAt, else now + 60 s. */
  scheduleDelayMs?: number;
  /** Heartbeat interval while working, ms (default 60 s). One heartbeat is always sent when work starts. */
  heartbeatMs?: number;
  /** Only claim tasks of this project. */
  projectId?: number;
  log?: (message: string) => void;
}

export class McpHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "McpHttpError";
  }
}

export class FakeAgent {
  readonly baseUrl: string;
  private readonly options: FakeAgentOptions;

  constructor(options: FakeAgentOptions) {
    this.options = options;
    this.baseUrl = options.url.replace(/\/+$/, "").replace(/\/mcp$/, "");
  }

  private log(message: string): void {
    (this.options.log ?? ((m: string) => console.log(`[fakeAgent] ${m}`)))(message);
  }

  private get authHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.options.key}` };
  }

  // ---- raw MCP over HTTP ------------------------------------------------------------------

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { ...this.authHeaders, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!res.ok) {
      const message = (json as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
      throw new McpHttpError(res.status, `${method} ${path}: ${res.status} ${message}`, json);
    }
    return json;
  }

  /** GET /mcp — the catalogue of tool groups this key may use. */
  catalogue(): Promise<{ info: { auth: { status: string } }; groups: Array<{ name: string; tools: Array<{ name: string }> }> }> {
    return this.request("GET", "/mcp") as never;
  }

  /** GET /mcp/group/:g — full schemas of one group. */
  group(name: string): Promise<{ tools: Array<{ name: string; schema: unknown }> }> {
    return this.request("GET", `/mcp/group/${encodeURIComponent(name)}`) as never;
  }

  /** POST /mcp/call/:tool → `result`. */
  async call<T = unknown>(tool: string, params: Record<string, unknown> = {}): Promise<T> {
    const response = (await this.request("POST", `/mcp/call/${encodeURIComponent(tool)}`, params)) as { result: T };
    return response.result;
  }

  /** Checks the key works and the workflow tools are visible. */
  async connect(): Promise<string[]> {
    const catalogue = await this.catalogue();
    if (catalogue.info?.auth?.status !== "authenticated") {
      throw new Error("The key was not accepted by /mcp (status: unauthenticated)");
    }
    const tools = catalogue.groups.flatMap((group) => group.tools.map((tool) => tool.name));
    const tasks = await this.group("openpost.tasks");
    if (!tasks.tools.some((tool) => tool.name === "openpost.tasks.claim")) {
      throw new Error("openpost.tasks.claim is not available for this key");
    }
    this.log(`connected to ${this.baseUrl}/mcp: ${tools.length} tools`);
    return tools;
  }

  // ---- media ------------------------------------------------------------------------------

  /** uploadSlot + HTTP PUT of the bytes; returns the media id (status ready). */
  async upload(projectId: number, name: string, mimeType: string, bytes: Uint8Array, generationPrompt?: string): Promise<number> {
    const slot = await this.call<{ mediaId: number; uploadUrl: string }>("openpost.content.media.uploadSlot", {
      projectId,
      name,
      mimeType,
      size: bytes.byteLength,
      ...(generationPrompt ? { generationPrompt } : {}),
    });
    const res = await fetch(`${this.baseUrl}${slot.uploadUrl}`, {
      method: "PUT",
      headers: { ...this.authHeaders, "Content-Type": mimeType },
      body: new Uint8Array(bytes),
    });
    if (!res.ok) {
      throw new McpHttpError(res.status, `PUT ${slot.uploadUrl}: ${res.status} ${await res.text()}`, null);
    }
    return slot.mediaId;
  }

  uploadPng(projectId: number, name: string, seed: string): Promise<number> {
    return this.upload(projectId, name, "image/png", generatePng(seed), `fake image for "${seed}"`);
  }

  // ---- the loop ---------------------------------------------------------------------------

  claim(types?: string[]): Promise<AgentTaskContext | null> {
    return this.call<AgentTaskContext | null>("openpost.tasks.claim", {
      ...(types?.length ? { types } : {}),
      ...(this.options.projectId ? { projectId: this.options.projectId } : {}),
    });
  }

  /** Claims one task and does it. null — nothing to do. */
  async step(types?: string[]): Promise<StepResult | null> {
    const context = await this.claim(types);
    if (!context) return null;
    const { task } = context;
    this.log(`claimed task #${task.id} (${task.type}) «${task.title}»`);

    const stopHeartbeat = await this.startHeartbeat(task.id);
    try {
      const outcome = await this.work(context);
      this.log(`task #${task.id}: ${outcome.kind}`);
      return { context, outcome };
    } catch (error) {
      this.log(`task #${task.id} failed: ${error instanceof Error ? error.message : String(error)}`);
      // Back to the queue for another attempt; ignore errors (the lease may be gone already).
      await this.call("openpost.tasks.fail", { taskId: task.id, error: String(error), retry: true }).catch(() => undefined);
      throw error;
    } finally {
      stopHeartbeat();
    }
  }

  /** Claims and does tasks until the queue is empty; returns what was done. */
  async drain(types?: string[]): Promise<StepResult[]> {
    const done: StepResult[] = [];
    for (;;) {
      const result = await this.step(types);
      if (!result) return done;
      done.push(result);
    }
  }

  /** Polls forever (until the signal aborts). */
  async run(opts: { pollMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    const pollMs = opts.pollMs ?? 5000;
    while (!opts.signal?.aborted) {
      try {
        const result = await this.step();
        if (result) continue;
      } catch (error) {
        this.log(`error: ${error instanceof Error ? error.message : String(error)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  private async startHeartbeat(taskId: number): Promise<() => void> {
    await this.call("openpost.tasks.heartbeat", { taskId });
    const timer = setInterval(() => {
      this.call("openpost.tasks.heartbeat", { taskId }).catch((error) => {
        this.log(`heartbeat of task #${taskId} failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, this.options.heartbeatMs ?? 60_000);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private work(context: AgentTaskContext): Promise<StepOutcome> {
    switch (context.task.type) {
      case "generate":
        return this.generate(context);
      case "revise":
      case "update_listing":
        return this.revise(context);
      case "publish":
        return this.publish(context);
      case "verify":
        return this.verify(context);
      case "unschedule":
        return this.unschedule(context);
      default:
        return this.release(context, `unknown task type ${context.task.type}`);
    }
  }

  private async release(context: AgentTaskContext, reason: string): Promise<StepOutcome> {
    await this.call("openpost.tasks.release", { taskId: context.task.id });
    return { kind: "released", reason };
  }

  private async generate(context: AgentTaskContext): Promise<StepOutcome> {
    const { task, project, topic } = context;
    const accounts = context.accounts.filter((account) => task.accountIds.length === 0 || task.accountIds.includes(account.id));
    const subject = topic?.name ?? task.title;

    // A redo of one variant: a new revision of it.
    if (task.variantId) {
      const mediaId = await this.uploadPng(project.id, `redo-${task.variantId}.png`, `${subject}#${task.id}`);
      const written = await this.call<{ revision: { id: number } }>("openpost.content.variants.upsert", {
        variantId: task.variantId,
        taskId: task.id,
        content: `<p>${escapeHtml(subject)}: новая версия (задание #${task.id}).</p>`,
        mediaIds: [mediaId],
        note: "fake agent: redo",
        submit: true,
      });
      await this.completeIfOpen(task.id, { variantId: task.variantId });
      return { kind: "revised", variantId: task.variantId, revisionId: written.revision.id, feedback: context.lastFeedback };
    }

    const mediaIds: number[] = [];
    const variants = [];
    for (const account of accounts) {
      const mediaId = await this.uploadPng(project.id, `${account.socialNetwork}-${task.id}.png`, `${subject}/${account.socialNetwork}`);
      mediaIds.push(mediaId);
      variants.push({
        accountId: account.id,
        title: account.category === "blog" ? `${subject}: подробно` : null,
        content: postText(subject, account.socialNetwork, task.instructions),
        mediaIds: [mediaId],
        note: `fake agent: ${account.socialNetwork}`,
      });
    }

    let publicationId: number;
    let variantIds: number[];
    if (task.publicationId) {
      // The publication exists: add the missing platforms.
      publicationId = task.publicationId;
      variantIds = [];
      for (const variant of variants) {
        const added = await this.call<{ id: number }>("openpost.content.variants.add", {
          publicationId,
          ...variant,
          submit: true,
        });
        variantIds.push(added.id);
      }
    } else {
      const publication = await this.call<{ id: number; variants: Array<{ id: number }> }>("openpost.content.publications.create", {
        taskId: task.id,
        name: `${subject} — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
        variants,
        submit: true,
      });
      publicationId = publication.id;
      variantIds = publication.variants.map((variant) => variant.id);
    }
    await this.completeIfOpen(task.id, { publicationId, variantIds });
    return { kind: "generated", publicationId, variantIds, mediaIds };
  }

  private async revise(context: AgentTaskContext): Promise<StepOutcome> {
    const { task, variant, currentRevision, lastFeedback } = context;
    const variantId = variant?.id ?? task.variantId;
    if (!variantId) return this.release(context, "revise task without a variant");
    const base = currentRevision?.content ?? variant?.content ?? "";
    const written = await this.call<{ revision: { id: number } }>("openpost.content.variants.upsert", {
      variantId,
      taskId: task.id,
      content: `${base}\n<p>Исправлено по замечанию: ${escapeHtml(lastFeedback ?? task.instructions ?? "—")}</p>`,
      note: `fake agent: учёл «${lastFeedback ?? ""}»`,
      submit: true,
    });
    // Submitting with the taskId closes a revise task; complete only if it is still open.
    await this.completeIfOpen(task.id, { variantId, revisionId: written.revision.id });
    return { kind: "revised", variantId, revisionId: written.revision.id, feedback: lastFeedback };
  }

  private async publish(context: AgentTaskContext): Promise<StepOutcome> {
    const { task, variant, project } = context;
    const variantId = variant?.id ?? task.variantId;
    if (!variantId) return this.release(context, "publish task without a variant");
    const account = context.accounts.find((item) => item.id === variant?.accountId) ?? context.accounts[0];
    const network = account?.socialNetwork ?? "web";

    const fail = typeof this.options.failPublish === "function" ? this.options.failPublish(context) : Boolean(this.options.failPublish);
    if (fail) {
      const reason = `fake agent: ${network} asked for a captcha, cannot log in`;
      await this.call("openpost.publish.failed", { variantId, taskId: task.id, reason, needsHuman: true });
      return { kind: "publish_failed", variantId, reason };
    }

    if (this.schedules(context, network)) {
      const delay = this.options.scheduleDelayMs;
      const at = delay != null
        ? new Date(Date.now() + delay)
        : variant?.scheduledAt && Date.parse(variant.scheduledAt) > Date.now()
          ? new Date(variant.scheduledAt)
          : new Date(Date.now() + 60_000);
      const scheduledFor = at.toISOString();
      const externalUrl = `https://example.com/${network}/postponed/${variantId}-${Date.now().toString(36)}`;
      await this.call("openpost.publish.scheduled", {
        variantId,
        taskId: task.id,
        scheduledFor,
        externalUrl,
        note: `fake agent: queued with ${network}'s delayed posting`,
      });
      return { kind: "scheduled", variantId, scheduledFor, externalUrl };
    }

    // "Publishing" takes a moment; the heartbeat keeps the lease meanwhile.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const screenshotMediaId = await this.uploadPng(project.id, `screenshot-${variantId}.png`, `screenshot ${network} ${variantId}`);
    const externalUrl = `https://example.com/${network}/posts/${variantId}-${Date.now().toString(36)}`;
    await this.call("openpost.publish.done", { variantId, taskId: task.id, externalUrl, screenshotMediaId });
    return { kind: "published", variantId, externalUrl, screenshotMediaId };
  }

  private schedules(context: AgentTaskContext, network: string): boolean {
    const schedule = this.options.schedule;
    if (!schedule) return false;
    return typeof schedule === "function" ? schedule(context) : schedule.includes(network);
  }

  /** verify: the queued post "went out" — report its link. */
  private async verify(context: AgentTaskContext): Promise<StepOutcome> {
    const { task, variant } = context;
    const variantId = variant?.id ?? task.variantId;
    if (!variantId) return this.release(context, "verify task without a variant");
    const queued = (task.payload?.externalUrl as string | undefined) ?? variant?.externalUrl ?? null;
    const externalUrl = queued ? queued.replace("/postponed/", "/posts/") : `https://example.com/posts/${variantId}`;
    await this.call("openpost.publish.done", { variantId, taskId: task.id, externalUrl });
    return { kind: "verified", variantId, externalUrl };
  }

  /** unschedule: "remove" the post from the platform's queue. */
  private async unschedule(context: AgentTaskContext): Promise<StepOutcome> {
    const { task } = context;
    await this.call("openpost.tasks.complete", {
      taskId: task.id,
      result: { removed: true, platformScheduledAt: task.payload?.platformScheduledAt ?? null },
    });
    return { kind: "unscheduled", variantId: task.variantId };
  }

  private async completeIfOpen(taskId: number, result: Record<string, unknown>): Promise<void> {
    const context = await this.call<AgentTaskContext>("openpost.tasks.get", { taskId });
    if (context.task.status === "claimed") {
      await this.call("openpost.tasks.complete", { taskId, result });
    }
  }
}

// ---- content ------------------------------------------------------------------------------

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
}

function postText(subject: string, network: string, instructions: string | null): string {
  const brief = instructions ? ` ${escapeHtml(instructions.slice(0, 200))}` : "";
  switch (network) {
    case "dzen":
    case "vc":
    case "teletype":
      return `<h2>${escapeHtml(subject)}</h2><p>Длинный текст для ${network}.${brief}</p><p>Второй абзац с подробностями.</p>`;
    case "telegram":
      return `<p><b>${escapeHtml(subject)}</b>${brief}</p>`;
    default:
      return `<p>${escapeHtml(subject)} — пост для ${network}.${brief}</p>`;
  }
}

// ---- a tiny PNG encoder (solid colour + a stripe, colour derived from the seed) ------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A valid 64×64 RGB PNG whose colour depends on `seed`. */
export function generatePng(seed: string, size = 64): Buffer {
  let hash = 2166136261;
  for (const ch of seed) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  const [r, g, b] = [hash & 0xff, (hash >>> 8) & 0xff, (hash >>> 16) & 0xff];
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 3 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x += 1) {
      const stripe = Math.abs(x - y) < 4;
      raw[row + 1 + x * 3] = stripe ? 255 - r : r;
      raw[row + 2 + x * 3] = stripe ? 255 - g : g;
      raw[row + 3 + x * 3] = stripe ? 255 - b : b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- CLI ----------------------------------------------------------------------------------

/** FAIL_PUBLISH / --fail-publish[=dzen,vk] → the failPublish option. */
export function failPublishOption(value: string | undefined): FakeAgentOptions["failPublish"] {
  if (value === undefined || value === "" || value === "0" || value === "false") return false;
  if (value === "1" || value === "true") return true;
  const networks = new Set(value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean));
  return (context) => {
    const account = context.accounts.find((item) => item.id === context.variant?.accountId);
    return Boolean(account && networks.has(account.socialNetwork));
  };
}

/** SCHEDULE / --schedule=vk,dzen → networks the agent queues on the platform. */
export function scheduleOption(value: string | undefined): string[] | undefined {
  if (!value || value === "0" || value === "false") return undefined;
  return value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
}

function parseArgs(argv: string[]): Record<string, string | true> {
  const args: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const [name, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
    const next = argv[i + 1];
    if (inline !== undefined) args[name] = inline;
    else if (["url", "key", "poll", "project", "types", "schedule"].includes(name) && next !== undefined && !next.startsWith("--")) {
      args[name] = next;
      i += 1;
    } else args[name] = true;
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: npx tsx devtools/fakeAgent.ts --url http://localhost:17280 --key opw_… [--once] [--fail-publish[=dzen,vk]] " +
        "[--schedule=vk,dzen] [--poll seconds] [--project id] [--types generate,revise,publish,verify,unschedule]",
    );
    return;
  }
  const url = typeof args.url === "string" ? args.url : process.env.OPENPOST_URL ?? `http://localhost:${process.env.PORT ?? 17280}`;
  const key = typeof args.key === "string" ? args.key : process.env.OPENPOST_KEY;
  if (!key) throw new Error("--key opw_… (or OPENPOST_KEY) is required");
  const failArg = args["fail-publish"];
  const agent = new FakeAgent({
    url,
    key,
    failPublish: failPublishOption(failArg === true ? "1" : (failArg ?? process.env.FAIL_PUBLISH)),
    projectId: typeof args.project === "string" ? Number(args.project) : undefined,
    schedule: scheduleOption(typeof args.schedule === "string" ? args.schedule : process.env.SCHEDULE),
    scheduleDelayMs: process.env.SCHEDULE_DELAY_SECONDS ? Number(process.env.SCHEDULE_DELAY_SECONDS) * 1000 : undefined,
    heartbeatMs: 30_000,
  });
  const types = typeof args.types === "string" ? args.types.split(",").map((item) => item.trim()) : undefined;

  await agent.connect();
  if (args.once) {
    const result = await agent.step(types);
    console.log(result ? JSON.stringify(result.outcome) : "nothing to do");
    return;
  }
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  console.log("[fakeAgent] polling; Ctrl+C to stop");
  await agent.run({ pollMs: Number(args.poll ?? 5) * 1000, signal: controller.signal });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
