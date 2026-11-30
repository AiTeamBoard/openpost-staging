/*
 * v4 «Отзывы»: the agent's report of a done `check_feedback` task (server-normalized FeedbackReport).
 * The agent never replies itself; a suggested reply is shown for the human to copy.
 */
import * as React from "react";
import { ExternalLink, MessageCircleReply, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatShortDateTime } from "@/v2/format";
import type { FeedbackReport } from "@/v2/types";

const KIND_LABELS: Record<string, string> = {
  comment: "Комментарий",
  review: "Отзыв",
  message: "Сообщение",
  mention: "Упоминание",
};

const TONE_LABELS: Record<string, { label: string; className: string }> = {
  positive: { label: "позитив", className: "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800" },
  neutral: { label: "нейтрально", className: "bg-muted text-muted-foreground" },
  negative: { label: "негатив", className: "bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800" },
  question: { label: "вопрос", className: "bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 border-sky-200 dark:border-sky-800" },
};

function asReport(result: Record<string, unknown>): FeedbackReport {
  return {
    summary: typeof result.summary === "string" ? result.summary : "",
    newCount: Number(result.newCount) || 0,
    needsReplyCount: Number(result.needsReplyCount) || 0,
    items: Array.isArray(result.items) ? (result.items as FeedbackReport["items"]) : [],
  };
}

export function FeedbackReportView({ result }: { result: Record<string, unknown> }) {
  const report = asReport(result);
  return (
    <div className="space-y-2">
      <div className="rounded-md border bg-muted/30 px-3 py-2">
        <p className="font-medium">{report.summary || "Сводки нет"}</p>
        <p className="text-xs text-muted-foreground">
          Новых: {report.newCount}
          {report.needsReplyCount > 0 && <span className="font-medium text-amber-800 dark:text-amber-200"> · ждут ответа: {report.needsReplyCount}</span>}
        </p>
      </div>
      {report.items.length > 0 && (
        <ul className="divide-y rounded-md border">
          {[...report.items]
            .sort((a, b) => Number(b.needsReply) - Number(a.needsReply))
            .map((item, i) => {
              const tone = item.tone ? TONE_LABELS[item.tone] : null;
              return (
                <li key={i} className={cn("space-y-1 px-3 py-2", item.needsReply && "bg-amber-50/60 dark:bg-amber-950/40")}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{KIND_LABELS[item.kind] ?? item.kind}</span>
                    {item.author && <span>{item.author}</span>}
                    {item.rating != null && (
                      <span className="inline-flex items-center gap-0.5" aria-label={`Оценка ${item.rating} из 5`}>
                        <Star className="h-3 w-3 fill-current text-amber-500" aria-hidden />
                        {item.rating}
                      </span>
                    )}
                    {tone && <span className={cn("rounded border px-1", tone.className)}>{tone.label}</span>}
                    {item.postedAt && <span>{formatShortDateTime(item.postedAt)}</span>}
                    {item.needsReply && <span className="font-medium text-amber-800 dark:text-amber-200">ждёт ответа</span>}
                    {item.url && (
                      <a href={item.url} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline">
                        открыть <ExternalLink className="h-3 w-3" aria-hidden />
                        <span className="sr-only">(откроется в новой вкладке)</span>
                      </a>
                    )}
                  </div>
                  {item.text && <p className="whitespace-pre-wrap">{item.text}</p>}
                  {item.suggestedReply && (
                    <p className="flex gap-1.5 rounded bg-background px-2 py-1 text-xs">
                      <MessageCircleReply className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span>
                        <span className="text-muted-foreground">Вариант ответа: </span>
                        {item.suggestedReply}
                      </span>
                    </p>
                  )}
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
}
