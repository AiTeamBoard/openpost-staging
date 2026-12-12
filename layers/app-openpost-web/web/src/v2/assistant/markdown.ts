/**
 * A small, safe markdown for the assistant's answers: paragraphs, headings, lists, quotes, code, tables, bold,
 * italic, inline code and links. It produces a tree, never HTML — the renderer (Markdown.tsx) builds React
 * elements from it, so nothing the model writes can inject markup. Links are limited to http(s), mailto and
 * paths on this site; anything else stays plain text. Pure, tested outside `web/` (assistantMarkdown.test.ts).
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] };

export interface ListItem {
  depth: number;
  c: Inline[];
}

export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: number; c: Inline[] }
  | { t: "list"; ordered: boolean; items: ListItem[] }
  | { t: "code"; lang: string; v: string }
  | { t: "quote"; c: Block[] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

/** http(s), mailto, and a path on this site (`/project/1`) — not `//host`, not `javascript:`. */
export function safeHref(href: string): string | null {
  const value = href.trim();
  if (/^https?:\/\/[^\s]+$/i.test(value)) return value;
  if (/^mailto:[^\s]+$/i.test(value)) return value;
  if (/^\/(?![/\\])[^\s]*$/.test(value)) return value;
  return null;
}

export function isExternal(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|>~]/;

/** Index of the `)` that closes a link target starting at `from`, counting nested pairs (`/a_(b)`), or -1. */
function closingParen(src: string, from: number): number {
  let depth = 0;
  for (let i = from; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      if (depth === 0) return i;
      depth -= 1;
    } else if (/\s/.test(ch)) return -1;
  }
  return -1;
}

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", v: buf });
    buf = "";
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    if (ch === "\\" && i + 1 < src.length && ESCAPABLE.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: "code", v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (ch === "[") {
      const close = src.indexOf("]", i + 1);
      if (close > i && src[close + 1] === "(") {
        const end = closingParen(src, close + 2);
        if (end > close) {
          const label = parseInline(src.slice(i + 1, close));
          const href = safeHref(src.slice(close + 2, end));
          flush();
          // An unsafe target keeps the words and drops the link.
          if (href) out.push({ t: "link", href, c: label });
          else out.push(...label);
          i = end + 1;
          continue;
        }
      }
    }

    if (src.startsWith("**", i)) {
      const end = src.indexOf("**", i + 2);
      if (end > i + 2 && !/^\s/.test(src[i + 2])) {
        flush();
        out.push({ t: "strong", c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    // `**` and `*` only: `_` is left alone so snake_case names (tool names, ids) stay intact.
    if (ch === "*" && src[i + 1] !== "*" && src[i + 1] !== " " && i + 1 < src.length) {
      const end = src.indexOf("*", i + 1);
      if (end > i + 1 && src[end - 1] !== " ") {
        flush();
        out.push({ t: "em", c: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    buf += ch;
    i += 1;
  }
  flush();
  return out;
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** A header row followed by a delimiter row with the same number of cells (GFM). */
function isTableStart(line: string, next: string | undefined): boolean {
  return next !== undefined && line.includes("|") && next.includes("|") && TABLE_RULE.test(next) && cells(next).length === cells(line).length;
}

function startsBlock(line: string, next?: string): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    ITEM.test(line) ||
    /^\s{0,3}>/.test(line) ||
    isTableStart(line, next)
  );
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const size = fence[1].length;
      const body: string[] = [];
      i += 1;
      // An unclosed fence (the answer is still streaming) takes the rest.
      while (i < lines.length && !new RegExp(`^\\s*\\${marker}{${size},}\\s*$`).test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ t: "code", lang: fence[2], v: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: "h", level: heading[1].length, c: parseInline(heading[2]) });
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ t: "hr" });
      i += 1;
      continue;
    }

    if (/^\s{0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
        i += 1;
      }
      blocks.push({ t: "quote", c: parseMarkdown(quoted.join("\n")) });
      continue;
    }

    if (isTableStart(line, lines[i + 1])) {
      const head = cells(line).map(parseInline);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(cells(lines[i]).map(parseInline));
        i += 1;
      }
      blocks.push({ t: "table", head, rows });
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2][0]);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const current = ITEM.exec(lines[i]);
        if (current) {
          items.push({ depth: Math.min(3, Math.floor(current[1].replace(/\t/g, "  ").length / 2)), c: parseInline(current[3]) });
          i += 1;
        } else if (lines[i].trim() && /^\s+\S/.test(lines[i]) && items.length) {
          // A wrapped line of the previous item.
          const last = items[items.length - 1];
          last.c = [...last.c, { t: "text", v: ` ${lines[i].trim()}` }];
          i += 1;
        } else break;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }

    const paragraph: string[] = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) {
      paragraph.push(lines[i]);
      i += 1;
    }
    blocks.push({ t: "p", c: parseInline(paragraph.join("\n")) });
  }

  return blocks;
}
