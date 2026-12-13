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
import { errorText, gql } from "./api";

export interface GTaskQuestion {
  id: string;
  taskId: string;
  projectId: string;
  workerId: string | null;
  header: string | null;
  question: string;
  options: Array<{ label: string; description: string | null }>;
  multiSelect: boolean;
  allowOther: boolean;
  status: "open" | "answered" | "cancelled" | string;
  answer: { selected: string[]; text: string | null } | null;
  answeredByUserId: number | null;
  answeredAt: string | null;
  createdAt: string;
  task?: { id: string; title: string; projectId: string } | null;
}

export const QUESTION_FIELDS = `id taskId projectId workerId header question options { label description } multiSelect allowOther status
  answer { selected text } answeredByUserId answeredAt createdAt`;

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
  const [selected, setSelected] = React.useState<string[]>([]);
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const open = q.status === "open";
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
        <span className="font-medium">{open ? "Агент спрашивает" : q.status === "answered" ? "Вопрос агента · отвечено" : "Вопрос агента · задание закрыто"}</span>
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
            return (
              <button
                key={o.label}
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
                  <span className="block font-medium">{o.label}</span>
                  {o.description && <span className="block text-xs text-muted-foreground">{o.description}</span>}
                </span>
              </button>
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
              placeholder={q.options.length ? "Свой ответ или уточнение к выбранному (необязательно)" : "Ваш ответ"}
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
            Ответить агенту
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
