// «Беседы»: ChatGPT's conversations with the project's agent (openpost.consult.*). A person reads them, writes into
// them (the agent answers them like ChatGPT), closes them and turns an answer into a task.
// Route /project/:projectId/consult?thread=<id>&closed=1 — the open conversation is in the address.
import * as React from "react";
import { Bot, Loader2, ListPlus, MessagesSquare, Send, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { ShareButton } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { setUrlParams } from "@/v2/url";
import { formatAgo, formatShortDateTime } from "@/v2/format";
import { gql, useGql } from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, FormError, LoadingState } from "@/v2/g1/ui";

type ConsultState = "answered" | "thinking" | "waiting" | "worker_offline" | "closed";

interface ThreadRow {
  id: string;
  title: string | null;
  status: string;
  state: ConsultState;
  agentName: string | null;
  openedBy: string | null;
  lastSeq: number;
  lastFrom: string | null;
  lastActivityAt: string;
  createdAt: string;
}

interface Message {
  seq: number;
  from: "chatgpt" | "worker" | "human";
  text: string;
  author: string | null;
  createdAt: string;
}

interface ThreadDetail extends Omit<ThreadRow, "lastFrom"> {
  agentsOnline: number;
  closedAt: string | null;
  messages: Message[];
}

const ROW_FIELDS = "id title status state agentName openedBy lastSeq lastFrom lastActivityAt createdAt";
const LIST = `query ConsultThreads($projectId: ID!, $includeClosed: Boolean) {
  consultThreads(projectId: $projectId, includeClosed: $includeClosed) { agentsOnline items { ${ROW_FIELDS} } }
}`;
const DETAIL_FIELDS = `id title status state agentName openedBy agentsOnline lastSeq lastActivityAt createdAt closedAt
  messages { seq from text author createdAt }`;
const ONE = `query ConsultThread($id: ID!) { consultThread(id: $id) { ${DETAIL_FIELDS} } }`;

const STATE_LABELS: Record<ConsultState, string> = {
  answered: "отвечено",
  thinking: "агент отвечает",
  waiting: "ждёт агента",
  worker_offline: "агента нет на связи",
  closed: "закрыта",
};
const STATE_TONES: Record<ConsultState, string> = {
  answered: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  thinking: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  waiting: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  worker_offline: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  closed: "bg-muted text-muted-foreground",
};
/** «Who is online» and lease expiry change without a write, so the page also asks again now and then. */
const REFRESH_MS = 15_000;
/** How much of an answer goes into a new task's brief (the rest is behind the link). */
const BRIEF_LIMIT = 1500;

function StateChip({ state }: { state: ConsultState }) {
  return <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", STATE_TONES[state])}>{STATE_LABELS[state] ?? state}</span>;
}

function useEvery(ms: number, fn: () => void) {
  const ref = React.useRef(fn);
  ref.current = fn;
  React.useEffect(() => {
    const t = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") ref.current();
    }, ms);
    return () => clearInterval(t);
  }, [ms]);
}

function who(m: Message): string {
  if (m.from === "chatgpt") return !m.author ? "ChatGPT" : /chatgpt/i.test(m.author) ? m.author : `ChatGPT · ${m.author}`;
  if (m.from === "worker") return m.author ? `Агент · ${m.author}` : "Агент проекта";
  return m.author ? `${m.author} (в OpenPost)` : "Человек в OpenPost";
}

/** **bold** and `code` inside a line — the agent writes light Markdown; nothing becomes HTML. */
function inline(line: string, key: string): React.ReactNode[] {
  return line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return (
        <code key={`${key}-${i}`} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
          {part.slice(1, -1)}
        </code>
      );
    return part;
  });
}

/** Paragraphs, «- » lists, **bold** and `code`. */
function MessageText({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length)
      blocks.push(
        <p key={`p${blocks.length}`}>
          {para.flatMap((l, i) => (i ? [<br key={`br${i}`} />, ...inline(l, `p${blocks.length}-${i}`)] : inline(l, `p${blocks.length}-${i}`)))}
        </p>,
      );
    if (list.length)
      blocks.push(
        <ul key={`u${blocks.length}`} className="list-disc space-y-0.5 pl-5">
          {list.map((l, i) => (
            <li key={i}>{inline(l, `u${blocks.length}-${i}`)}</li>
          ))}
        </ul>,
      );
    para = [];
    list = [];
  };
  for (const line of text.split("\n")) {
    const item = /^\s*[-*•]\s+(.*)$/.exec(line);
    // a paragraph and a list are never open together: each flushes the other
    if (item) {
      if (para.length) flush();
      list.push(item[1]!);
    } else if (!line.trim()) flush();
    else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  return <div className="space-y-2 break-words text-sm">{blocks}</div>;
}

function MessageBubble({ message, taskHref }: { message: Message; taskHref: string | null }) {
  const Icon = message.from === "worker" ? Bot : message.from === "human" ? User : MessagesSquare;
  return (
    <li className={cn("flex", message.from === "human" ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[min(42rem,100%)] space-y-1 rounded-lg border px-3 py-2",
          message.from === "worker" && "bg-muted/40",
          message.from === "human" && "border-sky-300/60 bg-sky-50 dark:border-sky-800/60 dark:bg-sky-950/40",
        )}
      >
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <Icon className="h-3.5 w-3.5" aria-hidden />
          <span className="font-medium text-foreground">{who(message)}</span>
          <span>{formatShortDateTime(message.createdAt)}</span>
        </div>
        <MessageText text={message.text} />
        {taskHref && (
          <div className="pt-1">
            <a
              href={taskHref}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              <ListPlus className="h-3.5 w-3.5" aria-hidden /> Сделать заданием
            </a>
          </div>
        )}
      </div>
    </li>
  );
}

function ThreadView({ projectId, threadId, onChanged }: { projectId: string; threadId: string; onChanged: () => void }) {
  const { data, error, loading, reload } = useGql<{
    consultThread: ThreadDetail | null;
  }>(ONE, { id: threadId }, [threadId]);
  const [text, setText] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [sendError, setSendError] = React.useState<unknown>(null);
  const [closing, setClosing] = React.useState(false);
  const scroller = React.useRef<HTMLDivElement>(null);
  const thread = data?.consultThread ?? null;
  const lastSeq = thread?.lastSeq ?? 0;

  useEvery(REFRESH_MS, () => {
    if (thread && thread.status === "open") void reload();
  });
  React.useEffect(() => {
    setText("");
    setSendError(null);
  }, [threadId]);
  // New messages: scroll the conversation (not the page) to the end.
  React.useEffect(() => {
    const el = scroller.current;
    if (el && lastSeq) el.scrollTop = el.scrollHeight;
  }, [lastSeq]);

  if (loading && !data) return <LoadingState label="Открываем беседу…" />;
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!thread) return <EmptyState icon={MessagesSquare} title="Такой беседы нет" description="Она удалена или открыта в другом проекте." />;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setSending(true);
    setSendError(null);
    try {
      await gql(`mutation PostConsult($threadId: ID!, $text: String!) { postConsultMessage(threadId: $threadId, text: $text) { id lastSeq } }`, {
        threadId,
        text: text.trim(),
      });
      setText("");
      await reload();
      onChanged();
    } catch (err) {
      setSendError(err);
    } finally {
      setSending(false);
    }
  };

  const link = typeof window !== "undefined" ? `${window.location.origin}${routes.consult(projectId, thread.id)}` : "";
  const taskHrefFor = (m: Message) => {
    const brief =
      `По беседе «${thread.title ?? "без названия"}» (сообщение ${m.seq}): ${link}\n\n` +
      (m.text.length > BRIEF_LIMIT ? `${m.text.slice(0, BRIEF_LIMIT)}…` : m.text);
    return `${routes.newTask(projectId)}?${new URLSearchParams({ title: (thread.title ?? "По беседе").slice(0, 120), instructions: brief })}`;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h2 className="break-words text-lg font-semibold">{thread.title ?? "Беседа"}</h2>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <StateChip state={thread.state} />
            <span>Начал: {thread.openedBy ? (/chatgpt/i.test(thread.openedBy) ? thread.openedBy : `ChatGPT · ${thread.openedBy}`) : "человек"}</span>
            {thread.agentName && <span>Отвечает: {thread.agentName}</span>}
            <span>{formatShortDateTime(thread.createdAt)}</span>
          </p>
        </div>
        {thread.status === "open" && (
          <Button size="sm" variant="outline" onClick={() => setClosing(true)}>
            <X className="mr-1.5 h-4 w-4" aria-hidden /> Закрыть беседу
          </Button>
        )}
      </div>

      <div ref={scroller} className="max-h-[min(36rem,60vh)] space-y-2 overflow-y-auto rounded-lg border bg-background p-2 sm:p-3">
        <ol aria-label="Сообщения" className="space-y-2">
          {thread.messages.map((m) => (
            <MessageBubble key={m.seq} message={m} taskHref={m.from === "worker" ? taskHrefFor(m) : null} />
          ))}
        </ol>
        {(thread.state === "thinking" || thread.state === "waiting") && (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {thread.state === "thinking" ? "Агент смотрит проект и пишет ответ…" : "Агент сейчас возьмёт вопрос…"}
          </p>
        )}
        {thread.state === "worker_offline" && (
          <p className="text-sm text-amber-800 dark:text-amber-200" role="status">
            Агента бесед нет на связи: вопрос ждёт и получит ответ, когда агент запустится.
          </p>
        )}
      </div>

      {thread.status === "open" ? (
        <form onSubmit={(e) => void send(e)} className="space-y-1.5">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send(e);
            }}
            rows={3}
            placeholder="Написать в беседу — агент ответит и вам"
            aria-label="Сообщение в беседу"
          />
          <FormError error={sendError} />
          <Button type="submit" size="sm" disabled={sending || !text.trim()}>
            {sending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Send className="mr-1.5 h-4 w-4" aria-hidden />}
            Отправить
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          Беседа закрыта
          {thread.closedAt ? ` ${formatShortDateTime(thread.closedAt)}` : ""}. ChatGPT начнёт новую.
        </p>
      )}

      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title="Закрыть беседу?"
        description={<p>Агент перестанет на неё отвечать, а ChatGPT начнёт новую. Сообщения останутся.</p>}
        confirmLabel="Закрыть"
        onConfirm={async () => {
          await gql(`mutation CloseConsult($threadId: ID!) { closeConsultThread(threadId: $threadId) { id status } }`, { threadId });
          toast.success("Беседа закрыта");
          await reload();
          onChanged();
        }}
      />
    </div>
  );
}

export default function ConsultPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const [threadId, setThreadId] = React.useState<string | null>(
    typeof props.query.thread === "string" && props.query.thread ? props.query.thread : null,
  );
  const [showClosed, setShowClosed] = React.useState(props.query.closed === "1");
  const { data, error, loading, reload } = useGql<{
    consultThreads: { agentsOnline: number; items: ThreadRow[] };
  }>(LIST, { projectId, includeClosed: showClosed }, [projectId, showClosed]);
  const items = data?.consultThreads.items ?? [];
  const online = data?.consultThreads.agentsOnline ?? 0;

  useEvery(REFRESH_MS, () => void reload());
  // The open conversation stays in the address, so a copied link opens the same one.
  React.useEffect(() => setUrlParams({ thread: threadId, closed: showClosed ? 1 : null }), [threadId, showClosed]);
  React.useEffect(() => {
    if (!threadId && items.length) setThreadId(items[0]!.id);
  }, [threadId, items]);

  return (
    <V2Page server={props} section="consult" title="Беседы" headerActions={<ShareButton title="Беседы" />}>
      <div className="space-y-4">
        <p className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
          Беседа — разговор, а не задание. Агент здесь только читает проект и отвечает; файлы, контент и задания он не меняет. Менять проект — через
          OpenPost или задание, с вашего согласия.
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className={cn("flex items-center gap-1.5", online ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")}>
            <Bot className="h-4 w-4" aria-hidden />
            {online ? `Агентов бесед на связи: ${online}` : "Агента бесед сейчас нет на связи"}
            {!online && (
              <a href={routes.agents()} className="underline underline-offset-2 hover:text-foreground">
                — ключ «только беседы» на странице «Агенты»
              </a>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Switch id="consult-closed" checked={showClosed} onCheckedChange={(v) => setShowClosed(Boolean(v))} />
            <Label htmlFor="consult-closed" className="text-sm font-normal">
              Показать закрытые
            </Label>
          </div>
        </div>

        {loading && !data ? (
          <LoadingState label="Загружаем беседы…" />
        ) : error && !data ? (
          <ErrorState error={error} onRetry={reload} />
        ) : items.length === 0 && !threadId ? (
          <EmptyState
            icon={MessagesSquare}
            title="Бесед пока нет"
            description="Здесь появятся вопросы ChatGPT к агенту проекта (инструмент consult_ask) и ответы агента. Вы можете читать их и писать в них."
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-[minmax(14rem,20rem)_1fr]">
            <nav aria-label="Беседы" className="space-y-1">
              {items.length === 0 && <p className="px-2 text-sm text-muted-foreground">Открытых бесед нет.</p>}
              <ul className="space-y-0.5">
                {items.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setThreadId(t.id)}
                      aria-current={t.id === threadId ? "page" : undefined}
                      className={cn("w-full space-y-1 rounded-md px-2 py-1.5 text-left hover:bg-muted", t.id === threadId && "bg-muted")}
                    >
                      <div className={cn("line-clamp-2 text-sm", t.id === threadId && "font-medium")}>{t.title ?? "Беседа"}</div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <StateChip state={t.state} />
                        <span>{formatAgo(t.lastActivityAt)}</span>
                        <span>· {t.lastSeq} сообщ.</span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="min-w-0">
              {threadId && <ThreadView key={threadId} projectId={projectId} threadId={threadId} onChanged={() => void reload()} />}
            </div>
          </div>
        )}
      </div>
    </V2Page>
  );
}
