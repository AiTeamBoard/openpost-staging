import * as React from "react";
import { AlertTriangle, Bot, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AssistantApiError, ensureSession, type Session } from "./session";
import { AGENT_SCOPE } from "./agentSource";
import { loadAgent, type AgentComponent, type AgentProps } from "./loadAgent";

/**
 * Adminizer's chat, brought up on demand: the session first (who may use it, and where adminizer's panel lives), then
 * its module. `active` is "someone wants to see it now"; nothing is fetched before the first time that is true.
 */
export type AgentState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ready"; Agent: AgentComponent; session: Session }
  | { phase: "blocked"; code: string; message: string };

/** Renew the session a little before its hour is out, while the chat is on screen. */
const KEEP_ALIVE_MS = 60_000;

export function useAssistantAgent(active: boolean): { state: AgentState; retry: () => void } {
  const [state, setState] = React.useState<AgentState>({ phase: "idle" });
  const started = React.useRef(false);

  const start = React.useCallback(() => {
    setState({ phase: "loading" });
    ensureSession(true)
      .then(async (session) => {
        const linkedConv =
          typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("c")?.trim() || null : null;
        if (linkedConv) {
          // Select the linked conversation before mounting adminizer's <Agent> (no submodule changes needed).
          await fetch(
            `${session.routePrefix}/api/ai-assistant/agent/${encodeURIComponent(session.model)}/conversations/${encodeURIComponent(linkedConv)}/select`,
            { method: "POST", credentials: "include" },
          ).catch(() => undefined);
        }
        return { session, Agent: await loadAgent(session.routePrefix) };
      })
      .then(({ session, Agent }) => setState({ phase: "ready", Agent, session }))
      .catch((error) =>
        setState({
          phase: "blocked",
          code: error instanceof AssistantApiError ? error.code : "error",
          message: error instanceof Error ? error.message : "Не удалось открыть ассистента",
        }),
      );
  }, []);

  React.useEffect(() => {
    if (active && !started.current) {
      started.current = true;
      start();
    }
  }, [active, start]);

  // The chat's own requests carry the one-hour cookie; nothing of theirs renews it, so this does (a no-op until due).
  const ready = state.phase === "ready";
  React.useEffect(() => {
    if (!ready) return;
    const renew = () => void ensureSession().catch(() => undefined);
    const timer = window.setInterval(renew, KEEP_ALIVE_MS);
    document.addEventListener("visibilitychange", renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [ready]);

  return { state, retry: start };
}

/** The chat itself, or the reason it is not there. */
export function AgentView({ state, retry, layout, headerActions }: { state: AgentState; retry: () => void } & Pick<AgentProps, "layout" | "headerActions">) {
  if (state.phase === "ready") {
    const { Agent, session } = state;
    return (
      <div {...{ [AGENT_SCOPE]: "" }} className="h-full min-h-0">
        <Agent key={session.model} routePrefix={session.routePrefix} modelId={session.model} layout={layout} headerActions={headerActions} />
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col">
      {headerActions && <div className="flex shrink-0 items-center justify-end border-b px-3 py-2">{headerActions}</div>}
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground" role="status">
        {state.phase === "blocked" ? (
          <>
            {state.code === "error" || state.code === "unavailable" ? <AlertTriangle className="h-6 w-6" aria-hidden /> : <Bot className="h-6 w-6" aria-hidden />}
            <p className="max-w-xs">{state.message}</p>
            {(state.code === "error" || state.code === "unavailable") && (
              <Button variant="outline" size="sm" onClick={retry}>
                Повторить
              </Button>
            )}
          </>
        ) : (
          <>
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            <p>Открываю ассистента…</p>
          </>
        )}
      </div>
    </div>
  );
}
