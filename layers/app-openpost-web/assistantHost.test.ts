import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_TOKEN_PREFIX, COLOR_TOKENS, HOST_COMPONENTS, HOST_ICONS, clampPanelWidth, hostNamesUsedBy, namespaceTokens } from "./web/src/v2/assistant/agentSource.js";
import { routePrefixOfBase } from "./web/src/v2/assistant/session.js";
import { scopeCss } from "./web/src/v2/assistant/scopeCss.js";

/** The seams between this site and adminizer's chat module (web/src/v2/assistant). */

// The installed adminizer is whatever `npm install` fetched: when it starts asking the page for something new, these
// tests fail here instead of the chat going blank in the browser.
function installedAgent(): string | null {
  // layers/app-openpost-web → the repository root, where `npm install` put adminizer.
  const file = path.resolve(__dirname, "../../node_modules/adminizer/assets/ai-assistant/agent.es.js");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** The chat's own stylesheet: a template literal in the minified source, `const x = `@layer properties{…}`, …`. */
function agentStylesheet(source: string): string | undefined {
  return /const [A-Za-z0-9_$]+\s*=\s*`(@layer properties[^`]*)`/.exec(source)?.[1]?.replace(/\\\\/g, "\\");
}

describe("namespaceTokens", () => {
  it("renames whole-colour references to the --ai- namespace", () => {
    expect(namespaceTokens(".a{background-color:var(--primary)}")).toBe(".a{background-color:var(--ai-primary)}");
    expect(namespaceTokens("color-mix(in oklab,var(--muted-foreground) 50%,transparent)")).toBe("color-mix(in oklab,var(--ai-muted-foreground) 50%,transparent)");
  });

  it("keeps -foreground apart from its base token, and fallbacks intact", () => {
    expect(namespaceTokens("var(--primary-foreground)")).toBe("var(--ai-primary-foreground)");
    expect(namespaceTokens("var(--border, #ccc)")).toBe("var(--ai-border, #ccc)");
  });

  it("leaves names that only start like a token, and the tokens both sides share", () => {
    expect(namespaceTokens("var(--primary-x) var(--border-width) var(--radius) var(--tw-shadow)")).toBe("var(--primary-x) var(--border-width) var(--radius) var(--tw-shadow)");
  });

  it("covers every token index.css defines as a whole colour", () => {
    const css = readFileSync(path.join(__dirname, "web/src/index.css"), "utf8");
    for (const token of COLOR_TOKENS) {
      expect(css, `--ai-${token}`).toContain(`${AGENT_TOKEN_PREFIX}${token}: hsl(var(--${token}));`);
    }
  });
});

describe("adminizer's chat module", () => {
  const source = installedAgent();
  const present = source !== null;

  it.runIf(present)("asks the page only for the icons and components the site provides", () => {
    const used = hostNamesUsedBy(source!);
    expect(used.icons.filter((name) => !(HOST_ICONS as readonly string[]).includes(name))).toEqual([]);
    expect(used.components.filter((name) => !(HOST_COMPONENTS as readonly string[]).includes(name))).toEqual([]);
  });

  it.runIf(present)("is renamed completely: no whole-colour reference to a token is left", () => {
    const renamed = namespaceTokens(source!);
    for (const token of COLOR_TOKENS) {
      expect(renamed, `var(--${token})`).not.toMatch(new RegExp(`var\\(--${token}[,)\\s]`));
    }
    expect(renamed).toContain("var(--ai-primary)");
  });

  it.runIf(present)("has no relative imports: it can be imported from a blob", () => {
    expect(source).not.toMatch(/\bimport\s*\(\s*["'`]\.{1,2}\//);
    expect(source).not.toMatch(/from\s*["']\.{1,2}\//);
    expect(source).not.toContain("import.meta");
  });
});

describe("panel width", () => {
  it("stays between a quarter and 55% of the window", () => {
    expect(clampPanelWidth(100, 1000)).toBe(250);
    expect(clampPanelWidth(400, 1000)).toBe(400);
    expect(clampPanelWidth(900, 1000)).toBe(550);
  });
});

describe("session", () => {
  it("finds adminizer's prefix in the agent base", () => {
    expect(routePrefixOfBase("/admin/api/ai-assistant/agent/openpost-assistant")).toBe("/admin");
    expect(routePrefixOfBase("/panel/x/api/ai-assistant/agent/openpost-assistant")).toBe("/panel/x");
  });
});

describe("scopeCss", () => {
  const S = "[data-ai-scope]";

  it("puts the scope in front of every selector of a list, commas inside brackets untouched", () => {
    expect(scopeCss(".a,.b:not(.c,.d){color:red}", S)).toBe(`${S} .a,${S} .b:not(.c,.d){color:red}`);
  });

  it("turns :root and :host into the scope itself", () => {
    expect(scopeCss(":root,:host{--spacing:.25rem}", S)).toBe(`${S},${S}{--spacing:.25rem}`);
  });

  it("scopes inside @media, @supports and @layer blocks, nested too", () => {
    const css = "@layer utilities{@media (min-width:48rem){.md\\:flex{display:flex}}}";
    expect(scopeCss(css, S)).toBe(`@layer utilities{@media (min-width:48rem){${S} .md\\:flex{display:flex}}}`);
  });

  it("leaves @keyframes, @property and statements as they are", () => {
    const css = '@layer theme,base;@property --tw-x{syntax:"*";inherits:false}@keyframes spin{to{transform:rotate(360deg)}}';
    expect(scopeCss(css, S)).toBe(css);
  });

  it("is not thrown by escapes, strings and comments that look like syntax", () => {
    const css = '.w-\\[calc\\(100\\%-1px\\)\\]{width:calc(100% - 1px)}/* a { b } */.x::after{content:"}{;"}';
    expect(scopeCss(css, S)).toBe(`${S} .w-\\[calc\\(100\\%-1px\\)\\]{width:calc(100% - 1px)}/* a { b } */${S} .x::after{content:"}{;"}`);
  });

  it("keeps declarations (and nested rules in them) verbatim", () => {
    expect(scopeCss(".a{color:red;&:hover{color:blue}}", S)).toBe(`${S} .a{color:red;&:hover{color:blue}}`);
  });

  it.runIf(installedAgent() !== null)("scopes the whole stylesheet of the installed module", () => {
    const css = agentStylesheet(installedAgent()!);
    expect(css, "the module's stylesheet").toBeTruthy();
    const scoped = scopeCss(css!, S);
    expect(scoped).toContain(`${S} .w-full{`);
    expect(scoped).toContain("@keyframes");
    // Nothing may be left that reaches outside the chat: no bare utility, no rule on :root / :host / html.
    expect(scoped).not.toMatch(/(^|[};,{])\s*\.w-full\s*[{,]/);
    expect(scoped).not.toMatch(/(^|[};,{])\s*(:root|:host|html)\b/);
  });
});
