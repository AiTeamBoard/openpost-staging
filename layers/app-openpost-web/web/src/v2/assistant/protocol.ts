/**
 * The chat's protocol with adminizer's assistant routes (`<prefix>/api/ai-assistant/agent/openpost-assistant`):
 * the run stream's events folded into message parts, and the stored history (ai-sdk messages) turned into the
 * same parts. Pure — no DOM, no React — so it is tested outside `web/` (assistantProtocol.test.ts).
 */

export type ToolStatus = "running" | "done" | "error";

export type Part =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool"; id: string; name: string; input: unknown; status: ToolStatus; output?: unknown; error?: string };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  parts: Part[];
  /** The run failed after (or instead of) this message. */
  error?: string;
}

export type AgentEvent = { type: string } & Record<string, any>;

/** What the reducer remembers about a run in flight. */
export interface RunState {
  parts: Part[];
  /** Index of the text / reasoning part still receiving deltas, or -1. */
  openText: number;
  openReasoning: number;
  finished: boolean;
  error?: string;
  usage?: unknown;
}

export const emptyRun = (): RunState => ({ parts: [], openText: -1, openReasoning: -1, finished: false });

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

function patchTool(parts: Part[], id: string, patch: Partial<Extract<Part, { type: "tool" }>>): Part[] {
  const index = parts.findIndex((part) => part.type === "tool" && part.id === id);
  if (index < 0) return parts;
  const next = parts.slice();
  next[index] = { ...(parts[index] as Extract<Part, { type: "tool" }>), ...patch };
  return next;
}

/** Folds one SSE `agent` event into the run. Returns the same object when the event changes nothing visible. */
export function applyEvent(run: RunState, event: AgentEvent): RunState {
  switch (event.type) {
    case "text.delta": {
      const text = asText(event.text);
      if (!text) return run;
      if (run.openText >= 0) {
        const parts = run.parts.slice();
        const open = parts[run.openText] as Extract<Part, { type: "text" }>;
        parts[run.openText] = { ...open, text: open.text + text };
        return { ...run, parts };
      }
      return { ...run, parts: [...run.parts, { type: "text", text }], openText: run.parts.length, openReasoning: -1 };
    }
    case "text.done":
      return { ...run, openText: -1 };
    case "reasoning.delta": {
      const text = asText(event.text);
      if (!text) return run;
      if (run.openReasoning >= 0) {
        const parts = run.parts.slice();
        const open = parts[run.openReasoning] as Extract<Part, { type: "reasoning" }>;
        parts[run.openReasoning] = { ...open, text: open.text + text };
        return { ...run, parts };
      }
      return { ...run, parts: [...run.parts, { type: "reasoning", text }], openReasoning: run.parts.length, openText: -1 };
    }
    case "reasoning.done":
      return { ...run, openReasoning: -1 };
    case "tool.start": {
      const id = asText(event.toolCallId);
      if (!id) return run;
      const part: Part = { type: "tool", id, name: asText(event.toolName) || "tool", input: event.input ?? {}, status: "running" };
      return { ...run, parts: [...run.parts, part], openText: -1, openReasoning: -1 };
    }
    case "tool.done":
      return { ...run, parts: patchTool(run.parts, asText(event.toolCallId), { status: "done", output: event.output }) };
    case "tool.error":
      return {
        ...run,
        parts: patchTool(run.parts, asText(event.toolCallId), { status: "error", error: asText(event.error) || "Tool call failed" }),
      };
    case "step.done":
    case "turn.done":
      return event.usage ? { ...run, usage: event.usage } : run;
    case "error":
      return { ...run, finished: true, error: asText(event.error) || "Agent run failed", openText: -1, openReasoning: -1 };
    case "done":
      return { ...run, finished: true, openText: -1, openReasoning: -1 };
    default:
      return run;
  }
}

/** Anything the run left unfinished (the stream broke) is closed, so no tool spins forever. */
export function settleRun(run: RunState, error?: string): RunState {
  const parts = run.parts.map((part) => (part.type === "tool" && part.status === "running" ? { ...part, status: "error" as const, error: error ?? "Interrupted" } : part));
  return { ...run, parts, finished: true, error: run.error ?? error, openText: -1, openReasoning: -1 };
}

// ---- history ---------------------------------------------------------------------------------------------------

/** `<attachment name="…">…` blobs the adminizer panel adds for files: shown as a short note. */
function userText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  for (const part of content) {
    if (part?.type !== "text" || typeof part.text !== "string") continue;
    const attachment = /^<attachment name=("(?:[^"\\]|\\.)*")/.exec(part.text);
    if (attachment) {
      let name = "file";
      try {
        name = JSON.parse(attachment[1]);
      } catch {
        /* keep the default */
      }
      texts.push(`📎 ${name}`);
    } else {
      texts.push(part.text);
    }
  }
  return texts.join("\n\n");
}

function unwrapOutput(output: any): unknown {
  return output && typeof output === "object" && "type" in output && "value" in output ? output.value : output;
}

/**
 * ai-sdk ModelMessage[] → chat messages. The steps of one turn (assistant → tool → assistant …) are one assistant
 * message, like the live stream renders them. System messages are internal and never shown.
 */
export function historyToMessages(history: unknown): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const tools = new Map<string, Extract<Part, { type: "tool" }>>();
  let assistant: ChatMessage | null = null;
  const flush = () => {
    if (assistant?.parts.length) messages.push(assistant);
    assistant = null;
  };
  const list = Array.isArray(history) ? history : [];

  for (const message of list as any[]) {
    if (message?.role === "user") {
      flush();
      messages.push({ id: `h${messages.length}`, role: "user", parts: [{ type: "text", text: userText(message.content) }] });
    } else if (message?.role === "assistant") {
      assistant ??= { id: `h${messages.length}`, role: "assistant", parts: [] };
      const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content ?? []);
      for (const part of content) {
        if (part?.type === "text" && part.text) assistant.parts.push({ type: "text", text: part.text });
        else if (part?.type === "reasoning" && part.text) assistant.parts.push({ type: "reasoning", text: part.text });
        else if (part?.type === "tool-call") {
          const tool: Extract<Part, { type: "tool" }> = {
            type: "tool",
            id: String(part.toolCallId),
            name: String(part.toolName ?? "tool"),
            input: part.input ?? part.args ?? {},
            // A call with no result in the stored history was cut off.
            status: "error",
            error: "No result",
          };
          tools.set(tool.id, tool);
          assistant.parts.push(tool);
        }
      }
    } else if (message?.role === "tool") {
      for (const part of message.content ?? []) {
        if (part?.type !== "tool-result") continue;
        const tool = tools.get(String(part.toolCallId));
        if (!tool) continue;
        tool.status = "done";
        tool.error = undefined;
        tool.output = unwrapOutput(part.output ?? part.result);
      }
    }
  }
  flush();
  return messages;
}

// ---- labels ---------------------------------------------------------------------------------------------------

/** The MCP tool a `call_tool` bridge call runs, or the tool's own name. */
export function innerToolName(part: Extract<Part, { type: "tool" }>): string {
  const input = part.input as Record<string, unknown> | null;
  if (part.name === "call_tool" && input && typeof input.tool_name === "string") return input.tool_name;
  return part.name;
}

/** A short human line for a tool chip: «Ищу инструменты: проекты», «Вызываю openpost.tasks.list». */
export function toolLabel(part: Extract<Part, { type: "tool" }>, lang: "ru" | "en" = "ru"): string {
  const ru = lang === "ru";
  const input = (part.input ?? {}) as Record<string, unknown>;
  if (part.name === "search_tools") {
    const query = asText(input.query);
    return ru ? `Ищу инструменты${query ? `: ${query}` : ""}` : `Searching tools${query ? `: ${query}` : ""}`;
  }
  if (part.name === "list_tools") {
    const group = asText(input.group);
    return ru ? `Смотрю инструменты${group ? `: ${group}` : ""}` : `Listing tools${group ? `: ${group}` : ""}`;
  }
  return `${ru ? (part.status === "running" ? "Вызываю" : "Вызвал") : part.status === "running" ? "Calling" : "Called"} ${innerToolName(part)}`;
}

/** A text for a failed tool: the string error, or what the tool's own `{error}` / `{code,message}` says. */
export function toolFailure(part: Extract<Part, { type: "tool" }>): string | null {
  if (part.status === "error") return part.error ?? "Tool call failed";
  const output = part.output as Record<string, unknown> | null | undefined;
  if (output && typeof output === "object") {
    if (typeof output.error === "string") return output.error;
    const error = output.error as Record<string, unknown> | undefined;
    if (error && typeof error === "object" && typeof error.message === "string") return error.message;
  }
  return null;
}

/** Pretty JSON for the expanded chip, bounded so a big result does not freeze the page. */
export function previewJson(value: unknown, limit = 4000): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? "";
  } catch {
    text = String(value);
  }
  return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}
