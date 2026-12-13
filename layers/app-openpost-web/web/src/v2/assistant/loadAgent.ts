import type { ComponentType, ReactNode } from "react";
import { AGENT_SCOPE, AGENT_STYLE_ID, namespaceTokens } from "./agentSource";
import { scopeCss } from "./scopeCss";
import { registerHostGlobals } from "./hostGlobals";

/** The props of adminizer's chat component (adminizer/src/assets/js/ai-assistant/agent/index.tsx). */
export interface AgentProps {
  /** Adminizer's panel prefix, e.g. `/admin`: the chat talks to `<routePrefix>/api/ai-assistant/agent/<modelId>`. */
  routePrefix?: string;
  modelId?: string;
  title?: string;
  /** `panel` is the narrow side panel, `page` the full-width variant. */
  layout?: "panel" | "page";
  /** Rendered at the end of the chat's header — the host puts its close button here. */
  headerActions?: ReactNode;
}

export type AgentComponent = ComponentType<AgentProps>;

let loading: Promise<AgentComponent> | null = null;

/**
 * The chat injects its stylesheet into `<head>` the first time it renders. Rewrite it the moment it lands — a mutation
 * observer runs before the browser paints — so that it only ever reaches the chat (see scopeCss.ts).
 */
function scopeInjectedStyles(): void {
  const rewrite = (node: Node): boolean => {
    if (!(node instanceof HTMLStyleElement) || node.id !== AGENT_STYLE_ID) return false;
    node.textContent = scopeCss(node.textContent ?? "", `[${AGENT_SCOPE}]`);
    return true;
  };
  const existing = document.getElementById(AGENT_STYLE_ID);
  if (existing && rewrite(existing)) return;
  const observer = new MutationObserver((records) => {
    if (records.some((record) => [...record.addedNodes].some(rewrite))) observer.disconnect();
  });
  observer.observe(document.head, { childList: true });
}

/**
 * Fetches adminizer's chat module and imports it: once per page, on the first time the assistant is opened.
 * The source goes through `namespaceTokens` first (see agentSource.ts), so it is imported from a blob.
 */
export function loadAgent(routePrefix: string): Promise<AgentComponent> {
  loading ??= (async () => {
    registerHostGlobals();
    scopeInjectedStyles();
    const response = await fetch(`${routePrefix}/assets/ai-assistant/agent.es.js`, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`Не удалось загрузить интерфейс ассистента (HTTP ${response.status})`);
    const href = URL.createObjectURL(new Blob([namespaceTokens(await response.text())], { type: "text/javascript" }));
    try {
      const module = await import(/* @vite-ignore */ href);
      return module.default as AgentComponent;
    } finally {
      URL.revokeObjectURL(href);
    }
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}
