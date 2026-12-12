import * as React from "react";
import {
  AssistantApiError,
  createConversation,
  dropSession,
  ensureSession,
  followRun,
  getHistory,
  getStatus,
  listConversations,
  selectConversation,
  startRun,
  type AssistantSchema,
  type ConversationSummary,
} from "./api";
import { applyEvent, emptyRun, historyToMessages, settleRun, type ChatMessage, type RunState } from "./protocol";

/** What the page shows instead of the chat when it cannot start. */
export type Blocked = { kind: "forbidden" | "off" | "setup" | "error"; title: string; message: string };

export interface AssistantChat {
  phase: "loading" | "ready" | "blocked";
  blocked: Blocked | null;
  schema: AssistantSchema;
  messages: ChatMessage[];
  /** The turn in flight (the answer still arriving), or null. */
  live: RunState | null;
  conversations: ConversationSummary[];
  activeId: string | null;
  send: (text: string) => Promise<void>;
  newConversation: () => Promise<void>;
  open: (id: string) => Promise<void>;
  reload: () => void;
}

let counter = 0;
const nextId = () => `m${Date.now().toString(36)}${(counter += 1)}`;

function blockedOf(error: unknown): Blocked {
  if (error instanceof AssistantApiError) {
    if (error.code === "forbidden") return { kind: "forbidden", title: "Ассистент недоступен", message: error.message };
    if (error.code === "assistant_off") return { kind: "off", title: "Ассистент не включён", message: error.message };
    if (error.code === "unauthorized") return { kind: "error", title: "Сессия закончилась", message: "Войдите в OpenPost заново и вернитесь на эту страницу." };
    return { kind: "error", title: "Не удалось открыть ассистента", message: error.message };
  }
  return { kind: "error", title: "Нет связи с сервером", message: error instanceof Error ? error.message : String(error) };
}

/**
 * The chat's state: the screen it starts on (status, history, conversations), and one turn at a time — the
 * run's events fold into `live`, and when the run ends it becomes a message. There is no cancel route on
 * the server, so a turn in flight is waited for (the composer and the conversation switches are off meanwhile).
 */
export function useAssistantChat(initialConversation?: string | null): AssistantChat {
  const [phase, setPhase] = React.useState<AssistantChat["phase"]>("loading");
  const [blocked, setBlocked] = React.useState<Blocked | null>(null);
  const [schema, setSchema] = React.useState<AssistantSchema>({});
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [live, setLive] = React.useState<RunState | null>(null);
  const [conversations, setConversations] = React.useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);

  const running = React.useRef(false);
  const abort = React.useRef<AbortController | null>(null);
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    setPhase("loading");
    (async () => {
      try {
        await ensureSession();
        const status = await getStatus();
        if (cancelled) return;
        setSchema(status.schema ?? {});
        if (status.state !== "ready") {
          const screen = status.schema?.connectionScreens?.[status.state];
          setBlocked({
            kind: "setup",
            title: screen?.title ?? "Ассистент не подключён",
            message: screen?.description ?? status.lastError ?? "Попросите администратора подключить ассистента.",
          });
          setPhase("blocked");
          return;
        }
        let list = await listConversations();
        // A shared link may name a conversation: open it (it is the person's own — the server says 404 otherwise).
        if (initialConversation && initialConversation !== list.activeId && list.conversations.some((c) => c.id === initialConversation)) {
          await selectConversation(initialConversation);
          list = await listConversations();
        }
        const history = await getHistory();
        if (cancelled) return;
        setConversations(list.conversations);
        setActiveId(list.activeId);
        setMessages(historyToMessages(history.messages));
        setBlocked(null);
        setPhase("ready");
      } catch (error) {
        if (cancelled) return;
        setBlocked(blockedOf(error));
        setPhase("blocked");
      }
    })();
    return () => {
      cancelled = true;
    };
    // `initialConversation` only matters for the first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const refreshConversations = React.useCallback(async () => {
    try {
      const list = await listConversations();
      if (!alive.current) return;
      setConversations(list.conversations);
      setActiveId(list.activeId);
    } catch {
      /* the list is a convenience; the chat goes on */
    }
  }, []);

  const send = React.useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message || running.current) return;
      running.current = true;
      const controller = new AbortController();
      abort.current = controller;

      setMessages((prev) => [...prev, { id: nextId(), role: "user", parts: [{ type: "text", text: message }] }]);
      let run = emptyRun();
      setLive(run);
      try {
        const { stream } = await startRun(message);
        await followRun(
          stream,
          (event) => {
            run = applyEvent(run, event);
            if (alive.current) setLive(run);
          },
          controller.signal,
        );
        run = settleRun(run, run.finished ? undefined : "Ответ оборвался");
      } catch (error) {
        run = settleRun(run, error instanceof Error ? error.message : String(error));
      } finally {
        running.current = false;
        if (alive.current) {
          setMessages((prev) => [...prev, { id: nextId(), role: "assistant", parts: run.parts, error: run.error }]);
          setLive(null);
          void refreshConversations();
        }
      }
    },
    [refreshConversations],
  );

  const switchTo = React.useCallback(
    async (action: () => Promise<unknown>) => {
      if (running.current) return;
      await action();
      const [history, list] = await Promise.all([getHistory(), listConversations()]);
      if (!alive.current) return;
      setMessages(historyToMessages(history.messages));
      setConversations(list.conversations);
      setActiveId(list.activeId);
    },
    [],
  );

  const newConversation = React.useCallback(() => switchTo(createConversation), [switchTo]);
  const open = React.useCallback((id: string) => switchTo(() => selectConversation(id)), [switchTo]);

  const reload = React.useCallback(() => {
    dropSession();
    setAttempt((n) => n + 1);
  }, []);

  return { phase, blocked, schema, messages, live, conversations, activeId, send, newConversation, open, reload };
}
