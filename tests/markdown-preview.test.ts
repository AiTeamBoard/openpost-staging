import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownText } from "../layers/app-openpost-web/web/src/components/v2/preview/MarkdownText";

describe("Markdown post preview", () => {
  it("renders article formatting and links", () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, { text: "### Heading\n\n**Bold** and `code`\n\n1. One\n2. Two\n\n[Link](https://example.com)" }));
    expect(html).toContain("<h3>Heading</h3>");
    expect(html).toContain("<strong>Bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<ol>");
    expect(html).toContain('href="https://example.com"');
  });

  it("does not execute HTML or unsafe links", () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, { text: '<script>alert(1)</script>\n\n[bad](javascript:alert(1))' }));
    expect(html).not.toContain("<script");
    expect(html).not.toContain('href="javascript:');
  });
});
