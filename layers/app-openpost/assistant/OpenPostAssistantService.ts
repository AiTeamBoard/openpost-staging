import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AbstractAiModelService } from "@nodeknit/app-adminizer";
import type {
  AiAgentConnectionStatus,
  AiAgentPublish,
  AiAgentSessionMeta,
  AiAgentUiHints,
  User,
} from "@nodeknit/app-adminizer";
import type { AppManager } from "@nodeknit/app-manager";
import type { IMcpContext, McpServer } from "@nodeknit/app-mcp";
import { callerOfAssistant } from "../mcp/access.js";
import { OPENPOST_ASSISTANT_ID } from "./ids.js";

/**
 * The OpenPost assistant — the agent of adminizer's AI assistant routes (`<routePrefix>/api/ai-assistant/agent/<id>`),
 * built like cloud-panel's CloudAssistantService (and restoapp's / agentiz's OpenHarness agents):
 *
 * - no domain tools of its own: everything goes through OpenPost's MCP (`search_tools`, `list_tools`, `call_tool`
 *   → `McpServer.callToolAs`) as the signed-in person (mcp/access.ts `callerOfAssistant`): their projects only,
 *   the same tools an agent has — minus the worker loop (hidden by `workerOnly`) and with no way to approve,
 *   reject or answer for them (there is no such tool, and `assertHuman` refuses `via: "assistant"` anyway);
 * - the conversation lives in adminizer's own conversation history (in memory for now);
 * - the model and the gateway are env: OPENPOST_AI_API_KEY (no key → «not connected»), OPENPOST_AI_BASE_URL
 *   (default: the LiteLLM gateway https://lllm.m42.cx/v1), OPENPOST_AI_MODEL (default: the first model the key may
 *   use), OPENPOST_AI_CONTEXT_WINDOW, OPENPOST_AI_MAX_STEPS, OPENPOST_AI_VISION=true.
 *
 * Who may talk to it is adminizer's access token `ai-assistant-openpost-assistant` (assistant/register.ts).
 */

export { OPENPOST_ASSISTANT_ID };

const DEFAULT_BASE_URL = "https://lllm.m42.cx/v1";
const MAX_TOOL_RESULT_CHARS = 48_000;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 100;
const IMAGE_TOKENS_ESTIMATE = 1_200;
const PROJECTS_IN_PROMPT = 20;

const here = path.dirname(fileURLToPath(import.meta.url));

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function assistantApiKey(): string | undefined {
  return env("OPENPOST_AI_API_KEY") ?? env("OPENHARNESS_API_KEY");
}

function baseUrl(): string {
  return (env("OPENPOST_AI_BASE_URL") ?? env("OPENHARNESS_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function contextWindow(): number {
  return Number(env("OPENPOST_AI_CONTEXT_WINDOW")) || 128_000;
}

// ------------------------------------------------------------------ payload bounds (as in restoapp / cloud-panel)

function clamp(value: unknown, depth = 6): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > MAX_TOOL_RESULT_CHARS ? `${value.slice(0, MAX_TOOL_RESULT_CHARS - 1)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth <= 0) return "[truncated: max depth reached]";
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => clamp(item, depth - 1));
    if (value.length > MAX_ARRAY_ITEMS) items.push(`[truncated: ${value.length - MAX_ARRAY_ITEMS} more items]`);
    return items;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, MAX_OBJECT_KEYS)) out[key] = clamp(entry, depth - 1);
    if (entries.length > MAX_OBJECT_KEYS) out.__truncated__ = `${entries.length - MAX_OBJECT_KEYS} more keys omitted`;
    return out;
  }
  return String(value);
}

/**
 * A tool result bounded so one chatty tool cannot blow the context window. Only the assistant's bridge does this:
 * an external agent calling /mcp gets the full result.
 */
export function boundToolResult(result: unknown): unknown {
  const limited = clamp(result);
  const json = JSON.stringify(limited) ?? "null";
  if (json.length <= MAX_TOOL_RESULT_CHARS) return limited;
  return { truncated: true, originalChars: json.length, jsonPreview: `${json.slice(0, MAX_TOOL_RESULT_CHARS - 1)}…` };
}

function estimateContextTokens(messages: unknown): number {
  let chars = 0;
  let images = 0;
  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) return value.forEach(walk);
    if (typeof value === "object") {
      const type = (value as { type?: unknown }).type;
      if (type === "image" || type === "file") {
        images += 1;
        return;
      }
      for (const entry of Object.values(value as Record<string, unknown>)) walk(entry);
      return;
    }
    chars += String(value).length;
  };
  walk(messages);
  return Math.round(chars / 4) + images * IMAGE_TOKENS_ESTIMATE;
}

// ------------------------------------------------------------------ prompt

function loadPrompt(values: Record<string, string>): string {
  const template = fs.readFileSync(path.join(here, "prompts", "system.txt"), "utf-8");
  return template
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, key: string) => values[key] ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ------------------------------------------------------------------ the service

export type OpenPostAssistantDeps = {
  /** OpenPost's MCP server (app-mcp); undefined when MCP is off (MCP_ENABLED). */
  mcp: () => McpServer | undefined;
  appManager: AppManager;
};

type ToolFactory = { tool: any };

export class OpenPostAssistantService extends AbstractAiModelService {
  private readonly sessions = new Map<number, any>();
  private resolvedModel: string | null = null;

  constructor(private readonly deps: OpenPostAssistantDeps) {
    super({
      id: OPENPOST_ASSISTANT_ID,
      name: "OpenPost Assistant",
      description: "Helps with your projects, posts, plans and accounts: the same tools an agent has, except approving.",
    });
  }

  isEnabled(): boolean {
    return Boolean(assistantApiKey());
  }

  getConnectionStatus(): AiAgentConnectionStatus {
    if (!this.isEnabled()) return { state: "setup_required", lastError: "OPENPOST_AI_API_KEY is not set." };
    if (!this.deps.mcp()) return { state: "setup_required", lastError: "OpenPost's MCP is off (MCP_ENABLED)." };
    return { state: "ready", provider: "openai-compatible", baseUrl: baseUrl() };
  }

  getUiHints(locale?: string): AiAgentUiHints {
    const ru = locale?.toLowerCase().startsWith("ru");
    return {
      title: this.name,
      welcomeHint: ru
        ? "Спросите о своих проектах и постах или попросите что-то сделать: завести тему, план, черновик, проверить очередь. Одобряете посты всегда вы сами."
        : "Ask about your projects and posts or ask to do something: add a topic, a plan, a draft, check the queue. You always approve posts yourself.",
      composerPlaceholder: ru ? "Спросите OpenPost…" : "Ask OpenPost…",
      suggestions: ru
        ? ["Что сейчас ждёт моего согласования?", "Что опубликовано на этой неделе?", "Какие у меня проекты и каналы?"]
        : ["What is waiting for my approval?", "What was published this week?", "Which projects and channels do I have?"],
      setupSetting: "OPENPOST_AI_API_KEY",
      connectionScreens: {
        setup_required: {
          title: ru ? "Ассистент не подключён" : "Assistant is not connected",
          description: ru
            ? "Администратору: задайте OPENPOST_AI_API_KEY (и при необходимости OPENPOST_AI_BASE_URL / OPENPOST_AI_MODEL) и включите MCP_ENABLED."
            : "For the administrator: set OPENPOST_AI_API_KEY (and optionally OPENPOST_AI_BASE_URL / OPENPOST_AI_MODEL) and enable MCP_ENABLED.",
          icon: "bot",
        },
      },
    };
  }

  async generateReply(prompt: string, _history: unknown[], user: User): Promise<string> {
    let output = "";
    await this.streamReply(prompt, user, (event) => {
      if (event.type === "text.delta" && typeof event.text === "string") output += event.text;
    });
    return output || "OpenPost Assistant finished without a message.";
  }

  async streamReply(input: string | Array<Record<string, unknown>>, user: User, publish: AiAgentPublish): Promise<void> {
    if (!this.isEnabled()) throw new Error("OpenPost Assistant is not connected: OPENPOST_AI_API_KEY is not set.");
    const session = await this.getSession(user);
    for await (const event of session.send(input)) {
      publish(event as any);
    }
  }

  getSessionMeta(user: User): AiAgentSessionMeta {
    const session = this.sessions.get(Number(user.id));
    return {
      model: this.resolvedModel ?? env("OPENPOST_AI_MODEL") ?? "default",
      contextWindow: contextWindow(),
      vision: env("OPENPOST_AI_VISION") === "true",
      turns: session?.turns ?? 0,
      totalUsage: session?.totalUsage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      contextTokens: session ? estimateContextTokens(session.messages ?? []) : 0,
    };
  }

  /** The live session's messages (empty → adminizer restores the stored dialog through restoreSessionHistory). */
  getSessionHistory(user: User): Array<Record<string, unknown>> {
    return this.sessions.get(Number(user.id))?.messages ?? [];
  }

  async restoreSessionHistory(user: User, messages: Array<Record<string, unknown>>): Promise<void> {
    const session = await this.getSession(user);
    session.messages = Array.isArray(messages) ? [...messages] : [];
  }

  resetSession(user: User): boolean {
    return this.sessions.delete(Number(user.id));
  }

  async compactSession(user: User): Promise<Record<string, unknown>> {
    const session = this.sessions.get(Number(user.id));
    if (!session || !session.messages?.length) return { compacted: false };
    let tokensBefore = 0;
    let tokensAfter = 0;
    let messagesRemoved = 0;
    let done = false;
    for await (const event of session.compact()) {
      if (event.type === "compaction.start") tokensBefore = event.tokensBefore ?? 0;
      if (event.type === "compaction.pruned") messagesRemoved += event.messagesRemoved ?? 0;
      if (event.type === "compaction.done") {
        tokensBefore = event.tokensBefore ?? tokensBefore;
        tokensAfter = event.tokensAfter ?? 0;
        done = true;
      }
    }
    return { compacted: done, tokensBefore, tokensAfter, messagesRemoved };
  }

  // ------------------------------------------------------------------ session

  /** OPENPOST_AI_MODEL, or the first model the key may use (LiteLLM scopes /models to the key). */
  private async modelId(): Promise<string> {
    if (this.resolvedModel) return this.resolvedModel;
    const configured = env("OPENPOST_AI_MODEL") ?? env("OPENHARNESS_MODEL");
    if (configured) return (this.resolvedModel = configured);
    try {
      const res = await fetch(`${baseUrl()}/models`, {
        headers: { authorization: `Bearer ${assistantApiKey()}`, accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      const first = body?.data?.find((m) => m?.id)?.id;
      if (first) return (this.resolvedModel = first);
    } catch (err) {
      console.warn("[OpenPostAssistant] cannot list models:", err instanceof Error ? err.message : err);
    }
    throw new Error("No LLM model: set OPENPOST_AI_MODEL");
  }

  /** Every request carries `user: openpost-user-<id>`, so the LLM gateway attributes spending per person. */
  private fetchFor(userId: number): typeof fetch {
    return async (url, init) => {
      if (init?.body && typeof init.body === "string" && init.method === "POST") {
        try {
          const body = JSON.parse(init.body);
          if (body && typeof body === "object" && !Array.isArray(body) && body.user === undefined) {
            body.user = `openpost-user-${userId}`;
            init = { ...init, body: JSON.stringify(body) };
          }
        } catch {
          /* not JSON: send as is */
        }
      }
      return fetch(url, init);
    };
  }

  /** app-adminizer carries its own copy of app-manager's types, so the two AppManager types differ for tsc only. */
  private mcpContext(): Partial<IMcpContext> {
    return { appManager: this.deps.appManager } as unknown as Partial<IMcpContext>;
  }

  /** The person's projects for the system prompt (best effort: the model can always list them itself). */
  private async projectsSummary(user: User): Promise<string> {
    try {
      const server = this.deps.mcp();
      if (!server) return "- (unknown)";
      const listed = (await server.callToolAs(callerOfAssistant(user), "openpost.projects.list", { limit: PROJECTS_IN_PROMPT }, this.mcpContext())) as { items?: Array<{ id: unknown; name: unknown }>; total?: number };
      const items = listed?.items ?? [];
      if (!items.length) return "- none yet (they can create one: openpost.projects.create)";
      const lines = items.map((p) => `- «${String(p.name)}» id=${String(p.id)} (page: /project/${String(p.id)})`);
      if ((listed.total ?? items.length) > items.length) lines.push(`- …and ${(listed.total ?? 0) - items.length} more (openpost.projects.list)`);
      return lines.join("\n");
    } catch {
      return "- (could not be loaded: call openpost.projects.list)";
    }
  }

  private async getSession(user: User): Promise<any> {
    const userId = Number(user.id);
    const existing = this.sessions.get(userId);
    if (existing) return existing;

    // @openharness/core publishes its types behind an "exports" map the project's resolution cannot see: imported
    // with a non-literal specifier, so it is `any` to TypeScript and a plain import at runtime.
    const dynamicImport = (specifier: string): Promise<any> => import(specifier);
    const [{ Agent, Session }, { createOpenAI }, ai] = await Promise.all([
      dynamicImport("@openharness/core"),
      dynamicImport("@ai-sdk/openai"),
      dynamicImport("ai"),
    ]);
    const model = await this.modelId();
    const provider = createOpenAI({ apiKey: assistantApiKey()!, baseURL: baseUrl(), fetch: this.fetchFor(userId) });
    const tools = this.buildTools(user, { tool: ai.tool });
    const isAdmin = Boolean((user as any).isAdministrator);

    const agent = new Agent({
      name: "OpenPost Assistant",
      model: provider.chat(model),
      instructions: false,
      maxSteps: Number(env("OPENPOST_AI_MAX_STEPS")) || 12,
      systemPrompt: loadPrompt({
        user: `${(user as any).fullName || user.login} (login ${user.login}${isAdmin ? ", administrator" : ""})`,
        projects: await this.projectsSummary(user),
        admin_note: isAdmin
          ? "This user is an administrator: they reach every project, so name the project when you act."
          : "Only this user's own projects are reachable.",
        model,
        tools: Object.keys(tools).sort().join(", "),
      }),
      tools,
    });
    const session = new Session({ agent, contextWindow: contextWindow() });
    this.sessions.set(userId, session);
    return session;
  }

  /** The tools of a person's session: OpenPost's MCP on their behalf, nothing else. */
  buildTools(user: User, { tool }: ToolFactory): Record<string, any> {
    const caller = callerOfAssistant(user);
    const ctx = this.mcpContext();
    const mcp = (): McpServer => {
      const server = this.deps.mcp();
      if (!server) throw new Error("OpenPost's MCP is off");
      return server;
    };
    const safe = async (fn: () => Promise<unknown>) => {
      try {
        return boundToolResult(await fn());
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    };

    return {
      search_tools: tool({
        description: [
          "Find OpenPost tools by what you want to do, in words (e.g. \"posts waiting for approval\", \"create topic\",",
          "\"content plan\", \"add telegram channel\"). Returns the best matching tools with their parameters.",
        ].join(" "),
        inputSchema: z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(20).optional() }),
        execute: (input: { query: string; limit?: number }) =>
          safe(async () => {
            const found = await mcp().searchTools(input.query, caller, { limit: input.limit ?? 6, ctx });
            return {
              query: input.query,
              count: found.length,
              tools: found.map(({ name, group, description, inputSchema }) => ({ name, group, description, inputSchema })),
            };
          }),
      }),
      list_tools: tool({
        description: "The catalogue of OpenPost tools: without group — the groups with tool names; with group — its tools with parameters.",
        inputSchema: z.object({ group: z.string().min(1).optional() }),
        execute: (input: { group?: string }) =>
          safe(async () => {
            if (input.group) {
              const tools = await mcp().listToolsFor(caller, input.group, ctx);
              if (!tools.length) {
                return { group: input.group, count: 0, error: `No group "${input.group}"`, groups: (await mcp().listGroupsFor(caller, ctx)).map((g) => g.name) };
              }
              return { group: input.group, tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
            }
            const tools = await mcp().listToolsFor(caller, undefined, ctx);
            const groups = await mcp().listGroupsFor(caller, ctx);
            return {
              groups: groups.map((g) => ({
                name: g.name,
                description: g.description,
                tools: tools.filter((t) => t.group === g.name).map((t) => `${t.name} — ${t.shortDescription}`),
              })),
            };
          }),
      }),
      call_tool: tool({
        description: [
          "Call an OpenPost tool by its exact name with params (from search_tools / list_tools).",
          "Tools that change something only when the user asked for that action.",
        ].join(" "),
        inputSchema: z.object({ tool_name: z.string().min(1), params: z.record(z.string(), z.any()).optional() }),
        execute: (input: { tool_name: string; params?: Record<string, unknown> }) =>
          safe(() => mcp().callToolAs(caller, input.tool_name, input.params ?? {}, ctx)),
      }),
    };
  }
}
