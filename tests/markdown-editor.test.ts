import { describe, expect, it } from "vitest";
import { formatMarkdown, supportsMarkdown } from "../layers/app-openpost-web/web/src/v2/markdown";

describe("Markdown editor", () => {
  it("wraps a selection without changing the surrounding text", () => {
    expect(formatMarkdown("Hello world!", 6, 11, "bold")).toEqual({ text: "Hello **world**!", start: 8, end: 13 });
  });

  it("inserts a selected placeholder for a new link", () => {
    const result = formatMarkdown("", 0, 0, "link");
    expect(result.text).toBe("[текст ссылки](https://example.com)");
    expect(result.text.slice(result.start, result.end)).toBe("текст ссылки");
  });

  it("formats all selected lines and preserves the rest", () => {
    const result = formatMarkdown("before\none\ntwo\nafter", 7, 14, "bullet");
    expect(result.text).toBe("before\n- one\n- two\nafter");
  });

  it("enables Markdown only for supported networks", () => {
    expect(["devto", "reddit", "discord"].every(supportsMarkdown)).toBe(true);
    expect(supportsMarkdown("instagram")).toBe(false);
  });
});
