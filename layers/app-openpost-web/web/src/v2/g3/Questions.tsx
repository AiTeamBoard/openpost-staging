/*
 * Questions the agent asks a human while working on a task (openpost.tasks.ask): shown on the task
 * card, the project home, the publication editor and in the bell; answered here with the options
 * and / or free text. The agent lets go of the task and gets the answer with the next claim (or waits with release:false via openpost.tasks.question).
 */
import * as React from "react";
import { CheckCircle2, HelpCircle, Loader2, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatAgo } from "@/v2/format";
import { routes } from "@/v2/routes";
import { errorText, gql, useGql } from "./api";

export interface GTaskQuestion {
  id: string;
  taskId: string;
  projectId: string;
  workerId: string | null;
  header: string | null;
  question: string;
  /** "ideas" — which ideas of a content plan run to write. */
  kind?: string | null;
  options: Array<{ label: string; description: string | null; recommended?: boolean | null }>;
  multiSelect: boolean;
  allowOther: boolean;
  status: "open" | "answered" | "cancelled" | string;
  answer: { selected: string[]; text: string | null } | null;
  answeredByUserId: number | null;
  answeredAt: string | null;
  createdAt: string;
  task?: { id: string; title: string; projectId: string } | null;
}

export const QUESTION_FIELDS = `id taskId projectId workerId header question kind options { label description recommended } multiSelect allowOther status
  answer { selected text } answeredByUserId answeredAt createdAt`;

/** Addresses in an option's text: sources a human opens to judge an idea. */
function linksIn(text: string | null): string[] {
  return [...new Set((text ?? "").match(/https?:\/\/[^\s<>()"«»]+[^\s<>()"«».,;:!?]/g) ?? [])];
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const ANSWER = `mutation G3AnswerQuestion($id: ID!, $selected: [String!], $text: String) {
  answerTaskQuestion(id: $id, selected: $selected, text: $text) { id status } }`;

/** One question: open → the answer form; answered → what was answered. */
export function QuestionCard({
  q,
  onAnswered,
  showTask,
  className,
}: {
  q: GTaskQuestion;
  onAnswered?: () => void;
  /** Show the task title with a link (lists outside the task card). */
  showTask?: boolean;
  className?: string;
}) {
  // The agent's guess arrives ticked; the human unticks and adds.
  const [selected, setSelected] = React.useState<string[]>(() => (q.status === "open" ? q.options.filter((o) => o.recommended).map((o) => o.label) : []));
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const open = q.status === "open";
  const ideas = q.kind === "ideas";
  const toggle = (label: string) =>
    setSelected((s) => (q.multiSelect ? (s.includes(label) ? s.filter((x) => x !== label) : [...s, label]) : s[0] === label ? [] : [label]));
  const canSend = selected.length > 0 || (q.allowOther && text.trim().length > 0);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await gql(ANSWER, { id: q.id, selected, text: text.trim() || null });
      onAnswered?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={cn(
        "space-y-2 rounded-lg border p-3 text-sm",
        open ? "border-amber-300 bg-amber-50/70 dark:border-amber-700 dark:bg-amber-950/30" : "bg-card",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        {open ? <HelpCircle className="h-4 w-4 text-amber-700 dark:text-amber-300" aria-hidden /> : <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden />}
        <span className="font-medium">
          {open
            ? ideas
              ? "Агент предлагает идеи — отметьте, какие взять"
              : "Агент спрашивает"
            : q.status === "answered"
              ? ideas
                ? "Идеи · выбрано"
                : "Вопрос агента · отвечено"
              : "Вопрос агента · задание закрыто"}
        </span>
        {q.header && <span className="rounded bg-muted px-1.5 text-xs">{q.header}</span>}
        <span className="text-xs text-muted-foreground">{formatAgo(q.createdAt, new Date())}</span>
        {showTask && q.task && (
          <a href={routes.task(q.task.projectId, q.task.id)} className="ml-auto truncate text-xs text-sky-700 hover:underline dark:text-sky-300">
            {q.task.title} →
          </a>
        )}
      </div>
      <p className="whitespace-pre-wrap">{q.question}</p>

      {q.options.length > 0 && (
        <div role={q.multiSelect ? "group" : "radiogroup"} className="space-y-1.5">
          {q.options.map((o) => {
            const chosen = open ? selected.includes(o.label) : !!q.answer?.selected.includes(o.label);
            const links = linksIn(o.description);
            return (
              <div key={o.label}>
                <button
                  type="button"
                  role={q.multiSelect ? "checkbox" : "radio"}
                  aria-checked={chosen}
                  disabled={!open || busy}
                  onClick={() => toggle(o.label)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md border px-3 py-2 text-left",
                    chosen ? "border-primary bg-primary/5 ring-1 ring-primary" : open ? "bg-card hover:bg-accent" : "bg-card opacity-60",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border",
                      q.multiSelect ? "rounded" : "rounded-full",
                      chosen && "border-primary bg-primary text-primary-foreground",
                    )}
                  >
                    {chosen && <span className={cn("bg-current", q.multiSelect ? "h-2 w-2 rounded-sm" : "h-1.5 w-1.5 rounded-full")} />}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {o.label}
                      {o.recommended && <span className="ml-1.5 rounded bg-muted px-1.5 text-xs font-normal text-muted-foreground">агент советует</span>}
                    </span>
                    {o.description && <span className="block break-words text-xs text-muted-foreground">{o.description}</span>}
                  </span>
                </button>
                {links.length > 0 && (
                  <p className="flex flex-wrap gap-x-3 px-3 pt-0.5 text-xs">
                    {links.map((url) => (
                      <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="text-sky-700 hover:underline dark:text-sky-300">
                        {hostOf(url)} ↗
                      </a>
                    ))}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {open ? (
        <>
          {q.allowOther && (
            <Textarea
              rows={2}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={ideas ? "Своя идея или пожелание (необязательно)" : q.options.length ? "Свой ответ или уточнение к выбранному (необязательно)" : "Ваш ответ"}
              className="bg-card text-sm"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canSend) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
          )}
          {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
          <Button size="sm" disabled={!canSend || busy} onClick={() => void send()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
            {ideas && selected.length > 0 ? `Взять в работу (${selected.length})` : "Ответить агенту"}
          </Button>
        </>
      ) : (
        q.answer?.text && (
          <p className="rounded-md bg-muted px-3 py-2 text-xs">
            <span className="font-medium">Ответ: </span>
            {q.answer.text}
          </p>
        )
      )}
    </div>
  );
}

const OPEN_QUESTIONS = `query G3OpenQuestions($projectId: ID!) {
  taskQuestions(projectId: $projectId) { ${QUESTION_FIELDS} task { id title projectId } } }`;

/**
 * The open questions of a project's agents, answered in place: a block of its own above a screen where the human
 * decides. Nothing is drawn while there is nothing to answer. `data-questions` keeps the screen's hotkeys off it.
 */
export function ProjectQuestions({ projectId }: { projectId: string }) {
  const state = useGql<{ taskQuestions: GTaskQuestion[] }>(OPEN_QUESTIONS, { projectId });
  const list = state.data?.taskQuestions ?? [];
  if (state.error && !state.data) {
    return (
      <p role="alert" className="text-sm text-red-700 dark:text-red-300">
        Не удалось загрузить вопросы агентов: {state.error}{" "}
        <button type="button" className="underline" onClick={state.reload}>
          Повторить
        </button>
      </p>
    );
  }
  if (list.length === 0) return null;
  return (
    <section aria-label="Вопросы агентов" data-questions className="space-y-2">
      <h2 className="text-sm font-semibold">
        Вопросы агентов <span className="font-normal text-muted-foreground">{list.length}</span>
      </h2>
      {list.map((q) => (
        <QuestionCard key={q.id} q={q} showTask onAnswered={state.reload} />
      ))}
    </section>
  );
}
