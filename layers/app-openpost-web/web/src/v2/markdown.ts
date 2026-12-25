/** Networks whose post bodies are displayed as Markdown in the preview. */
export function supportsMarkdown(network: string): boolean {
  return network === "devto" || network === "reddit" || network === "discord";
}

export type MarkdownAction = "bold" | "italic" | "heading" | "link" | "quote" | "bullet" | "numbered" | "code";

/** Insert Markdown around a selection, or prefix the selected lines. */
export function formatMarkdown(text: string, start: number, end: number, action: MarkdownAction) {
  const selected = text.slice(start, end);
  if (action === "heading" || action === "quote" || action === "bullet" || action === "numbered") {
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = text.indexOf("\n", end);
    const stop = lineEnd < 0 ? text.length : lineEnd;
    const prefix = action === "heading" ? "### " : action === "quote" ? "> " : action === "bullet" ? "- " : "1. ";
    const replacement = text.slice(lineStart, stop).split("\n").map((line) => prefix + line).join("\n");
    return { text: text.slice(0, lineStart) + replacement + text.slice(stop), start: lineStart, end: lineStart + replacement.length };
  }
  const placeholder = action === "link" ? "текст ссылки" : action === "code" ? "код" : "текст";
  const body = selected || placeholder;
  const before = action === "bold" ? "**" : action === "italic" ? "*" : action === "link" ? "[" : "`";
  const after = action === "bold" ? "**" : action === "italic" ? "*" : action === "link" ? "](https://example.com)" : "`";
  return { text: text.slice(0, start) + before + body + after + text.slice(end), start: start + before.length, end: start + before.length + body.length };
}
