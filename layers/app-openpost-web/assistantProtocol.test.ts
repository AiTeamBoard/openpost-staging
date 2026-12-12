import { describe, expect, it } from "vitest";
import { applyEvent, emptyRun, historyToMessages, innerToolName, previewJson, settleRun, toolFailure, toolLabel, type AgentEvent, type Part } from "./web/src/v2/assistant/protocol.js";
import { isExternal, parseInline, parseMarkdown, safeHref } from "./web/src/v2/assistant/markdown.js";

/** The assistant chat's pure logic: the run stream, the stored history, and the safe markdown. */

const fold = (events: AgentEvent[]) => events.reduce(applyEvent, emptyRun());
type Tool = Extract<Part, { type: "tool" }>;
const tools = (parts: Part[]) => parts.filter((p): p is Tool => p.type === "tool");

describe("run stream", () => {
  it("accumulates text deltas into one part and closes it on text.done", () => {
    const run = fold([
      { type: "text.delta", text: "Привет" },
      { type: "text.delta", text: ", мир" },
      { type: "text.done" },
      { type: "text.delta", text: "Ещё" },
    ]);
    expect(run.parts).toEqual([
      { type: "text", text: "Привет, мир" },
      { type: "text", text: "Ещё" },
    ]);
  });

  it("keeps order: text, tool, text — and a tool ends the open text", () => {
    const run = fold([
      { type: "text.delta", text: "Смотрю" },
      { type: "tool.start", toolCallId: "t1", toolName: "call_tool", input: { tool_name: "openpost.projects.list" } },
      { type: "text.delta", text: "Нашёл" },
    ]);
    expect(run.parts.map((p) => p.type)).toEqual(["text", "tool", "text"]);
    expect((run.parts[2] as { text: string }).text).toBe("Нашёл");
  });

  it("matches tool results by id, even when they come out of order", () => {
    const run = fold([
      { type: "tool.start", toolCallId: "a", toolName: "call_tool", input: {} },
      { type: "tool.start", toolCallId: "b", toolName: "search_tools", input: { query: "x" } },
      { type: "tool.done", toolCallId: "b", output: { tools: [] } },
      { type: "tool.error", toolCallId: "a", error: "boom" },
    ]);
    const [a, b] = tools(run.parts);
    expect(a).toMatchObject({ id: "a", status: "error", error: "boom" });
    expect(b).toMatchObject({ id: "b", status: "done", output: { tools: [] } });
  });

  it("ignores a result for an unknown call and an empty delta", () => {
    const start = fold([{ type: "text.delta", text: "a" }]);
    expect(applyEvent(start, { type: "tool.done", toolCallId: "nope", output: 1 }).parts).toEqual(start.parts);
    expect(applyEvent(start, { type: "text.delta", text: "" })).toBe(start);
    expect(applyEvent(start, { type: "something.new" })).toBe(start);
  });

  it("does not mutate the previous state (React re-renders on identity)", () => {
    const before = fold([{ type: "text.delta", text: "a" }]);
    const snapshot = JSON.stringify(before);
    const after = applyEvent(before, { type: "text.delta", text: "b" });
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(after.parts).not.toBe(before.parts);
  });

  it("finishes on done, and on error keeps the text and records the failure", () => {
    expect(fold([{ type: "text.delta", text: "ok" }, { type: "done" }]).finished).toBe(true);
    const failed = fold([{ type: "text.delta", text: "half" }, { type: "error", error: "LLM down" }]);
    expect(failed).toMatchObject({ finished: true, error: "LLM down" });
    expect(failed.parts).toEqual([{ type: "text", text: "half" }]);
    expect(fold([{ type: "error" }]).error).toBe("Agent run failed");
  });

  it("keeps the usage of a finished step", () => {
    expect(fold([{ type: "turn.done", usage: { inputTokens: 5 } }]).usage).toEqual({ inputTokens: 5 });
  });

  it("settleRun closes a tool that never answered (a broken stream)", () => {
    const run = settleRun(fold([{ type: "tool.start", toolCallId: "t", toolName: "call_tool", input: {} }]), "Connection lost");
    expect(tools(run.parts)[0]).toMatchObject({ status: "error", error: "Connection lost" });
    expect(run).toMatchObject({ finished: true, error: "Connection lost" });
  });
});

describe("history", () => {
  const history = [
    { role: "system", content: "internal" },
    { role: "user", content: "Что ждёт согласования?" },
    {
      role: "assistant",
      content: [
        { type: "reasoning", text: "думаю" },
        { type: "tool-call", toolCallId: "c1", toolName: "call_tool", input: { tool_name: "openpost.review.queue" } },
      ],
    },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", output: { type: "json", value: { total: 3 } } }] },
    { role: "assistant", content: [{ type: "text", text: "Три поста." }] },
    { role: "user", content: [{ type: "text", text: '<attachment name="plan.txt">\nbody\n</attachment>' }, { type: "text", text: "прочитай" }] },
    { role: "assistant", content: "Готово" },
  ];

  it("merges the steps of one turn into one assistant message and hides the system prompt", () => {
    const messages = historyToMessages(history);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const answer = messages[1];
    expect(answer.parts.map((p) => p.type)).toEqual(["reasoning", "tool", "text"]);
    expect(tools(answer.parts)[0]).toMatchObject({ id: "c1", status: "done", output: { total: 3 } });
  });

  it("shows an attachment as a short note and plain-string content as text", () => {
    const messages = historyToMessages(history);
    expect(messages[2].parts).toEqual([{ type: "text", text: "📎 plan.txt\n\nпрочитай" }]);
    expect(messages[3].parts).toEqual([{ type: "text", text: "Готово" }]);
  });

  it("marks a tool call with no stored result as failed, not running", () => {
    const [, assistant] = historyToMessages([
      { role: "user", content: "x" },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "z", toolName: "call_tool", input: {} }] },
    ]);
    expect(tools(assistant.parts)[0].status).toBe("error");
  });

  it("copes with junk", () => {
    expect(historyToMessages(null)).toEqual([]);
    expect(historyToMessages([null, 5, { role: "tool", content: null }, { role: "assistant", content: [{ type: "text", text: "" }] }])).toEqual([]);
  });
});

describe("labels", () => {
  const tool = (name: string, input: unknown, status: Tool["status"] = "done", output?: unknown): Tool => ({ type: "tool", id: "1", name, input, status, output });

  it("names the MCP tool behind call_tool", () => {
    expect(innerToolName(tool("call_tool", { tool_name: "openpost.projects.list" }))).toBe("openpost.projects.list");
    expect(innerToolName(tool("search_tools", {}))).toBe("search_tools");
    expect(toolLabel(tool("call_tool", { tool_name: "openpost.projects.list" }, "running"))).toBe("Вызываю openpost.projects.list");
    expect(toolLabel(tool("call_tool", { tool_name: "openpost.projects.list" }))).toBe("Вызвал openpost.projects.list");
    expect(toolLabel(tool("search_tools", { query: "проекты" }))).toBe("Ищу инструменты: проекты");
    expect(toolLabel(tool("list_tools", {}), "en")).toBe("Listing tools");
  });

  it("reads a failure from the stream or from the tool's own error shape", () => {
    expect(toolFailure(tool("call_tool", {}, "error", undefined))).toBe("Tool call failed");
    expect(toolFailure(tool("call_tool", {}, "done", { error: "NOT_FOUND: no such project" }))).toBe("NOT_FOUND: no such project");
    expect(toolFailure(tool("call_tool", {}, "done", { error: { code: "FORBIDDEN", message: "Only a human can do this" } }))).toBe("Only a human can do this");
    expect(toolFailure(tool("call_tool", {}, "done", { total: 1 }))).toBeNull();
  });

  it("bounds a huge preview", () => {
    expect(previewJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(previewJson("x".repeat(10_000), 100).length).toBeLessThan(110);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => previewJson(circular)).not.toThrow();
  });
});

describe("markdown", () => {
  it("never produces markup: html stays text", () => {
    const blocks = parseMarkdown('<img src=x onerror="alert(1)"> **bold** <script>x</script>');
    expect(blocks).toHaveLength(1);
    const inline = (blocks[0] as { c: ReturnType<typeof parseInline> }).c;
    expect(inline.map((n) => n.t)).toEqual(["text", "strong", "text"]);
    expect(inline[0]).toEqual({ t: "text", v: '<img src=x onerror="alert(1)"> ' });
  });

  it("allows http(s), mailto and site paths only", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("/project/abc")).toBe("/project/abc");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    for (const bad of ["javascript:alert(1)", " javascript:alert(1)", "JaVaScRiPt:1", "data:text/html,x", "//evil.example", "/\\evil.example", "vbscript:x", "file:///etc/passwd", "relative/path", ""]) {
      expect(safeHref(bad), bad).toBeNull();
    }
    expect(isExternal("https://x.y")).toBe(true);
    expect(isExternal("/review")).toBe(false);
  });

  it("an unsafe link keeps its words and loses the link", () => {
    expect(parseInline("[нажми](javascript:alert(1))")).toEqual([{ t: "text", v: "нажми" }]);
    expect(parseInline("[Проект](/project/42)")).toEqual([{ t: "link", href: "/project/42", c: [{ t: "text", v: "Проект" }] }]);
  });

  it("parses inline code, bold, italics, escapes, and leaves snake_case alone", () => {
    expect(parseInline("`a*b*` и **жирный** и *курсив*")).toEqual([
      { t: "code", v: "a*b*" },
      { t: "text", v: " и " },
      { t: "strong", c: [{ t: "text", v: "жирный" }] },
      { t: "text", v: " и " },
      { t: "em", c: [{ t: "text", v: "курсив" }] },
    ]);
    expect(parseInline("call_tool and openpost.tasks_list and 2 * 3 * 4")).toEqual([{ t: "text", v: "call_tool and openpost.tasks_list and 2 * 3 * 4" }]);
    expect(parseInline("\\*не курсив\\*")).toEqual([{ t: "text", v: "*не курсив*" }]);
    // Unclosed markers while the answer is still streaming are plain text.
    expect(parseInline("**ещё не закрыто")).toEqual([{ t: "text", v: "**ещё не закрыто" }]);
    expect(parseInline("`не закрыто")).toEqual([{ t: "text", v: "`не закрыто" }]);
  });

  it("parses headings, lists, quotes, rules and paragraphs", () => {
    const blocks = parseMarkdown("# Итог\n\nТекст\nвторая строка\n\n- один\n- два\n  - вложенный\n\n1. a\n2. b\n\n> цитата\n\n---");
    expect(blocks.map((b) => b.t)).toEqual(["h", "p", "list", "list", "quote", "hr"]);
    expect(blocks[2]).toMatchObject({ t: "list", ordered: false });
    expect((blocks[2] as { items: Array<{ depth: number }> }).items.map((i) => i.depth)).toEqual([0, 0, 1]);
    expect(blocks[3]).toMatchObject({ t: "list", ordered: true });
    expect((blocks[1] as { c: Array<{ v: string }> }).c[0].v).toBe("Текст\nвторая строка");
  });

  it("parses code fences, including one that is not closed yet", () => {
    expect(parseMarkdown("```json\n{\"a\": 1}\n```\nпосле")).toEqual([
      { t: "code", lang: "json", v: '{"a": 1}' },
      { t: "p", c: [{ t: "text", v: "после" }] },
    ]);
    expect(parseMarkdown("```\nstill typing")).toEqual([{ t: "code", lang: "", v: "still typing" }]);
    // Markdown inside a fence is not interpreted.
    expect(parseMarkdown("```\n# not a heading\n```")).toEqual([{ t: "code", lang: "", v: "# not a heading" }]);
  });

  it("parses a table with a header and rows", () => {
    const [table] = parseMarkdown("| Пост | Статус |\n|---|:--:|\n| Один | **готов** |\n| Два | черновик |");
    expect(table.t).toBe("table");
    const t = table as { head: unknown[][]; rows: unknown[][][] };
    expect(t.head).toHaveLength(2);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0][1]).toEqual([{ t: "strong", c: [{ t: "text", v: "готов" }] }]);
  });

  it("does not hang or throw on odd input", () => {
    for (const odd of ["", "\n\n", "[", "[]()", "[a](", "**", "*", "|", "| a |\n", "> ", "- ", "1)", "```", "\\", "\0", "a".repeat(50_000)]) {
      expect(() => parseMarkdown(odd), JSON.stringify(odd.slice(0, 20))).not.toThrow();
    }
  });
});
