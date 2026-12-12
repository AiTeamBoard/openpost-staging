// «Ассистент» — the in-app assistant (own address /assistant, routes.assistant; /assistant?c=<id> opens a conversation).
// The agent is adminizer's: this page talks to its assistant routes with a short session minted by
// POST /api/assistant/session (layers/app-openpost/assistant). The assistant acts with the person's own rights
// and never approves — that stays with the human in «На согласовании».
import * as React from "react";
import { AlertTriangle, Bot, ChevronDown, History, Loader2, Plus, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { formatShortDateTime } from "@/v2/format";
import { EmptyState, LoadingState } from "@/v2/g1/ui";
import { Markdown } from "@/v2/assistant/Markdown";
import { ToolChip } from "@/v2/assistant/ToolChip";
import { useAssistantChat } from "@/v2/assistant/useAssistantChat";
import type { ChatMessage, Part } from "@/v2/assistant/protocol";

const FALLBACK_HINT = "Спросите о своих проектах и постах или попросите что-то сделать. Одобряете посты всегда вы сами.";
const FALLBACK_SUGGESTIONS = ["Что сейчас ждёт моего согласования?", "Что опубликовано на этой неделе?", "Какие у меня проекты и каналы?"];

function PartView({ part }: { part: Part }) {
  if (part.type === "text") return <Markdown text={part.text} />;
  if (part.type === "tool") return <ToolChip part={part} />;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none">Размышления</summary>
      <p className="mt-1 whitespace-pre-wrap border-l-2 pl-3">{part.text}</p>
    </details>
  );
}

function MessageView({ message, pending }: { message: ChatMessage; pending?: boolean }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm text-primary-foreground">
          {message.parts.map((p) => (p.type === "text" ? p.text : "")).join("")}
        </div>
      </div>
    );
  }
  const last = message.parts[message.parts.length - 1];
  const waiting = pending && !message.error && (!last || last.type !== "text");
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
        <Sparkles className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        {message.parts.map((part, index) => (
          <PartView key={index} part={part} />
        ))}
        {waiting && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Думаю…
          </div>
        )}
        {message.error && (
          <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span className="break-words">{message.error}</span>
          </p>
        )}
      </div>
    </div>
  );
}

export default function Assistant(props: V2ServerProps) {
  const initial = typeof props.query?.c === "string" ? props.query.c : null;
  const chat = useAssistantChat(initial);
  const { phase, blocked, schema, messages, live, conversations, activeId } = chat;
  const running = live !== null;

  const [draft, setDraft] = React.useState("");
  const listRef = React.useRef<HTMLDivElement>(null);
  const stick = React.useRef(true);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  // Follow the answer as it arrives, unless the person has scrolled up to read.
  React.useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, live]);

  // The composer is off while a turn runs; when it ends, the cursor goes back to it.
  const wasRunning = React.useRef(false);
  React.useEffect(() => {
    if (wasRunning.current && !running) inputRef.current?.focus();
    wasRunning.current = running;
  }, [running]);

  // The address names the open conversation, so it can be bookmarked or forwarded.
  React.useEffect(() => {
    if (!activeId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("c") !== activeId) {
      url.searchParams.set("c", activeId);
      window.history.replaceState(null, "", url);
    }
  }, [activeId]);

  const submit = React.useCallback(
    (text: string) => {
      const value = text.trim();
      if (!value || running) return;
      setDraft("");
      stick.current = true;
      void chat.send(value);
    },
    [chat, running],
  );

  const guarded = (action: () => Promise<void>) => () => {
    action().catch((error) => toast.error(error instanceof Error ? error.message : "Не удалось выполнить действие"));
  };

  const headerActions = phase === "ready" && (
    <div className="flex items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" aria-label="Диалоги" disabled={running || conversations.length < 2}>
            <History className="h-4 w-4 sm:mr-1.5" aria-hidden />
            <span className="hidden sm:inline">Диалоги</span>
            <ChevronDown className="ml-1 hidden h-3.5 w-3.5 sm:inline" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
          <DropdownMenuLabel>Диалоги</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {conversations.map((c) => (
            <DropdownMenuItem key={c.id} disabled={c.id === activeId} onSelect={guarded(() => chat.open(c.id))}>
              <div className="min-w-0">
                <div className="truncate">{c.title || "Новый диалог"}</div>
                <div className="text-xs text-muted-foreground">{formatShortDateTime(c.updatedAt)}</div>
              </div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button variant="outline" size="sm" aria-label="Новый диалог" disabled={running || messages.length === 0} onClick={guarded(chat.newConversation)}>
        <Plus className="h-4 w-4 sm:mr-1.5" aria-hidden />
        <span className="hidden sm:inline">Новый диалог</span>
      </Button>
    </div>
  );

  return (
    <V2Page server={props} title="Ассистент" headerActions={headerActions || undefined} padded={false}>
      {phase === "loading" && <LoadingState label="Открываю ассистента…" />}

      {phase === "blocked" && blocked && (
        <div className="p-4 md:p-6">
          <EmptyState
            icon={blocked.kind === "error" ? AlertTriangle : Bot}
            title={blocked.title}
            description={blocked.message}
            action={
              blocked.kind === "error" ? (
                <Button variant="outline" size="sm" onClick={chat.reload}>
                  Повторить
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      {phase === "ready" && (
        <div className="mx-auto flex h-full min-h-0 max-w-3xl flex-col">
          <div
            ref={listRef}
            role="log"
            aria-live="polite"
            aria-label="Диалог с ассистентом"
            className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5 md:px-6"
            onScroll={(event) => {
              const el = event.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
          >
            {messages.length === 0 && !live && (
              <div className="flex flex-col items-center gap-4 py-10 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
                  <Sparkles className="h-6 w-6" />
                </span>
                <p className="max-w-md text-sm text-muted-foreground">{schema.welcomeHint ?? FALLBACK_HINT}</p>
                <div className="flex flex-wrap justify-center gap-2">
                  {(schema.suggestions?.length ? schema.suggestions : FALLBACK_SUGGESTIONS).map((text) => (
                    <Button key={text} variant="outline" size="sm" className="h-auto whitespace-normal py-1.5 text-left" onClick={() => submit(text)}>
                      {text}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message) => (
              <MessageView key={message.id} message={message} />
            ))}
            {live && <MessageView message={{ id: "live", role: "assistant", parts: live.parts }} pending />}
          </div>

          <form
            className="border-t bg-background px-4 py-3 md:px-6"
            onSubmit={(event) => {
              event.preventDefault();
              submit(draft);
            }}
          >
            <div className="flex items-end gap-2">
              <label htmlFor="assistant-input" className="sr-only">
                Сообщение ассистенту
              </label>
              <Textarea
                id="assistant-input"
                ref={inputRef}
                value={draft}
                rows={1}
                disabled={running}
                placeholder={schema.composerPlaceholder ?? "Спросите OpenPost…"}
                className={cn("max-h-40 min-h-[40px] resize-none", running && "opacity-60")}
                onChange={(event) => {
                  setDraft(event.target.value);
                  const el = event.target;
                  el.style.height = "auto";
                  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
                }}
                onKeyDown={(event) => {
                  // Enter sends, Shift+Enter breaks the line; never while an IME is composing.
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    submit(draft);
                    event.currentTarget.style.height = "auto";
                  }
                }}
              />
              <Button type="submit" size="icon" disabled={running || !draft.trim()} aria-label="Отправить">
                {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
              </Button>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Ассистент действует с вашими правами. Одобрить, отклонить или ответить за вас он не может — это остаётся за вами в разделе «На согласовании» проекта.
            </p>
          </form>
        </div>
      )}
    </V2Page>
  );
}
