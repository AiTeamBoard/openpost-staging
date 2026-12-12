import * as React from "react";
import { AlertCircle, Check, ChevronRight, Loader2, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import { previewJson, toolFailure, toolLabel, type Part } from "./protocol";

type Tool = Extract<Part, { type: "tool" }>;

/** One tool call of the assistant: a quiet line («Вызвал openpost.projects.list»), the details a click away. */
export function ToolChip({ part }: { part: Tool }) {
  const failure = toolFailure(part);
  const running = part.status === "running";
  const Icon = running ? Loader2 : failure ? AlertCircle : Check;
  return (
    <details className="group rounded-lg border bg-muted/30 text-xs" data-status={failure ? "error" : part.status}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3 w-3 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
        <Wrench className="h-3 w-3 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono">{toolLabel(part)}</span>
        <Icon
          className={cn("h-3.5 w-3.5 shrink-0", running && "animate-spin", failure && "text-red-600 dark:text-red-400", !running && !failure && "text-emerald-600 dark:text-emerald-400")}
          aria-label={running ? "Выполняется" : failure ? "Ошибка" : "Готово"}
        />
      </summary>
      <div className="space-y-2 border-t px-2.5 py-2">
        {failure && <p className="break-words text-red-700 dark:text-red-300">{failure}</p>}
        <div>
          <div className="mb-0.5 text-[11px] uppercase tracking-wide text-muted-foreground">Параметры</div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-background p-2 font-mono">{previewJson(part.input)}</pre>
        </div>
        {part.status === "done" && (
          <div>
            <div className="mb-0.5 text-[11px] uppercase tracking-wide text-muted-foreground">Ответ</div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-background p-2 font-mono">{previewJson(part.output)}</pre>
          </div>
        )}
      </div>
    </details>
  );
}
