/**
 * Confines a stylesheet to one subtree: every selector gets `scope ` in front, `:root`/`:host` become the scope itself
 * (so the variables the sheet declares there live on the chat and inherit down), at-rules that hold rules (`@media`,
 * `@supports`, `@layer {…}`, `@container`) are scoped inside, and the rest (`@keyframes`, `@property`, `@font-face`,
 * statements like `@layer a, b;`) stay as they are.
 *
 * Why: adminizer's chat brings a complete Tailwind-4 utility sheet that it injects into `<head>`. Here the page has
 * Tailwind 3 utilities of its own, and where both define a class (`w-full`, `hidden`, `p-4`…) the one that comes later
 * wins — adminizer's, on every screen. Scoped, the chat's sheet reaches only the chat.
 *
 * Works on the text, not on the CSSOM, so it is testable without a browser. It understands strings, comments, escapes
 * (`.md\:w-\[var\(--x\)\]`), and brackets, which is all a generated utility sheet needs.
 */

/** Rules that hold rules: scoped inside. Everything else with a block is kept verbatim. */
const NESTING_AT_RULES = new Set(["media", "supports", "layer", "container", "scope", "starting-style"]);

/** The end index (exclusive) of the string or comment that starts at `i`, or `i` if none starts there. */
function skipLiteral(css: string, i: number): number {
  const ch = css[i];
  if (ch === '"' || ch === "'") {
    let j = i + 1;
    while (j < css.length && css[j] !== ch) j += css[j] === "\\" ? 2 : 1;
    return Math.min(j + 1, css.length);
  }
  if (ch === "/" && css[i + 1] === "*") {
    const end = css.indexOf("*/", i + 2);
    return end === -1 ? css.length : end + 2;
  }
  return i;
}

/** Index of the first top-level `{` or `;` at or after `i` (outside brackets, strings and comments), or -1. */
function findPreludeEnd(css: string, i: number): number {
  let depth = 0;
  for (let j = i; j < css.length; ) {
    const skipped = skipLiteral(css, j);
    if (skipped !== j) {
      j = skipped;
      continue;
    }
    const ch = css[j];
    if (ch === "\\") j += 2;
    else {
      if (ch === "(" || ch === "[") depth += 1;
      else if (ch === ")" || ch === "]") depth -= 1;
      else if (depth <= 0 && (ch === "{" || ch === ";")) return j;
      j += 1;
    }
  }
  return -1;
}

/** Index of the `}` that closes the `{` at `open`, or -1. */
function findBlockEnd(css: string, open: number): number {
  let depth = 0;
  for (let j = open; j < css.length; ) {
    const skipped = skipLiteral(css, j);
    if (skipped !== j) {
      j = skipped;
      continue;
    }
    const ch = css[j];
    if (ch === "\\") j += 2;
    else {
      if (ch === "{") depth += 1;
      else if (ch === "}" && (depth -= 1) === 0) return j;
      j += 1;
    }
  }
  return -1;
}

/** Splits a selector list at its top-level commas. */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < list.length; ) {
    const skipped = skipLiteral(list, j);
    if (skipped !== j) {
      j = skipped;
      continue;
    }
    const ch = list[j];
    if (ch === "\\") j += 2;
    else {
      if (ch === "(" || ch === "[") depth += 1;
      else if (ch === ")" || ch === "]") depth -= 1;
      else if (ch === "," && depth === 0) {
        parts.push(list.slice(start, j));
        start = j + 1;
      }
      j += 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

const ROOT_SELECTOR = /^(?::root|:host|html)(?![\w-])/;

function scopeSelector(selector: string, scope: string): string {
  const root = ROOT_SELECTOR.exec(selector);
  if (root) return `${scope}${selector.slice(root[0].length)}`;
  return `${scope} ${selector}`;
}

/** The scoped copy of `css`. */
export function scopeCss(css: string, scope: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    // Whitespace and comments between rules pass through.
    const skipped = skipLiteral(css, i);
    if (skipped !== i && css[i] === "/") {
      out += css.slice(i, skipped);
      i = skipped;
      continue;
    }
    if (/\s/.test(css[i])) {
      out += css[i];
      i += 1;
      continue;
    }

    const end = findPreludeEnd(css, i);
    if (end === -1) {
      out += css.slice(i);
      break;
    }
    const prelude = css.slice(i, end);

    if (css[end] === ";") {
      out += `${prelude};`; // a statement: `@import …;`, `@layer a, b;`, `@charset …;`
      i = end + 1;
      continue;
    }

    const close = findBlockEnd(css, end);
    const body = css.slice(end + 1, close === -1 ? css.length : close);
    const atName = /^@([\w-]+)/.exec(prelude.trimStart())?.[1]?.toLowerCase();

    if (atName) {
      out += `${prelude}{${NESTING_AT_RULES.has(atName) ? scopeCss(body, scope) : body}}`;
    } else {
      out += `${splitSelectors(prelude)
        .map((selector) => scopeSelector(selector, scope))
        .join(",")}{${body}}`;
    }
    i = close === -1 ? css.length : close + 1;
  }
  return out;
}
