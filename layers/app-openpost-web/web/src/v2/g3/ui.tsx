/* Small building blocks shared by the G3 screens (state blocks, sections, filters, pager, confirm). */
import * as React from "react";
import { AlertTriangle, Inbox, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ContentFormat } from "@/v2/types";
import { errorText } from "./api";

// ---- labels -------------------------------------------------------------------------------

export const SOURCE_LABELS: Record<string, string> = {
  plan: "из плана",
  auto: "автоматически",
  human: "человек",
};

export const FORMAT_LABELS: Record<ContentFormat, string> = {
  text: "Текст",
  image: "Картинка",
  video: "Видео",
  carousel: "Карусель",
  article: "Статья",
  story: "Сторис",
  poll: "Опрос",
  thread: "Ветка",
  video_note: "Кружок",
};

export const NOTIFICATION_KIND_LABELS: Record<string, string> = {
  submitted: "Ждёт согласования",
  publish_failed: "Ошибка публикации",
  published: "Опубликовано",
  manual_published: "Опубликовано вручную",
  task_failed: "Задание не выполнено",
  task_error: "Агент не смог",
  task_question: "Агент спрашивает",
};

export const MEDIA_SOURCE_LABELS: Record<string, string> = { agent: "Агент", user: "Человек" };

export const CONNECTION_LABELS: Record<string, string> = { online: "на связи", offline: "не в сети", never: "не подключался" };

// ---- states -------------------------------------------------------------------------------

export function LoadingBlock({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-2", className)} aria-busy="true" aria-label="Загрузка">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

export function ErrorBlock({ message, onRetry, className }: { message: string; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("flex flex-wrap items-center gap-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200", className)}>
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry} className="bg-white dark:bg-card">
          <RefreshCw aria-hidden /> Повторить
        </Button>
      )}
    </div>
  );
}

export function EmptyBlock({ title, children, className }: { title: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground", className)}>
      <Inbox className="h-6 w-6" aria-hidden />
      <p className="font-medium text-foreground">{title}</p>
      {children}
    </div>
  );
}

/** Loading → error → empty → content. */
export function StateSwitch<T>({
  state,
  isEmpty,
  empty,
  rows,
  children,
}: {
  state: { data: T | null; error: string | null; loading: boolean; reload: () => void };
  isEmpty?: (d: T) => boolean;
  empty?: React.ReactNode;
  rows?: number;
  children: (d: T) => React.ReactNode;
}) {
  if (state.error && !state.data) return <ErrorBlock message={state.error} onRetry={state.reload} />;
  if (!state.data) return <LoadingBlock rows={rows} />;
  return (
    <>
      {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
      {isEmpty?.(state.data) ? empty ?? <EmptyBlock title="Пусто" /> : children(state.data)}
    </>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden className={cn("h-4 w-4 animate-spin", className)} />;
}

// ---- layout -------------------------------------------------------------------------------

export function Section({
  title,
  count,
  actions,
  children,
  className,
  tone,
}: {
  title: React.ReactNode;
  count?: number;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  tone?: "danger" | "warning";
}) {
  return (
    <section
      className={cn(
        "rounded-xl border bg-card",
        tone === "danger" && "border-red-200 dark:border-red-800",
        tone === "warning" && "border-amber-200 dark:border-amber-800",
        className,
      )}
    >
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <h2 className="text-sm font-semibold">
          {title}
          {count !== undefined && <span className="ml-1.5 text-muted-foreground">({count})</span>}
        </h2>
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function FilterBar({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("mb-4 flex flex-wrap items-end gap-3", className)}>{children}</div>;
}

/** Native select (Radix Select cannot hold an empty «все» value). */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel = "Все",
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  allLabel?: string | null;
  className?: string;
}) {
  const id = React.useId();
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 min-w-36 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {allLabel !== null && <option value="">{allLabel}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Pager({
  total,
  limit,
  offset,
  onChange,
}: {
  total: number;
  limit: number;
  offset: number;
  onChange: (offset: number) => void;
}) {
  if (total <= limit) return null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <nav aria-label="Страницы" className="mt-4 flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">
        {offset + 1}–{Math.min(offset + limit, total)} из {total}
      </span>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          Назад
        </Button>
        <span>
          {page} / {pages}
        </span>
        <Button size="sm" variant="outline" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
          Дальше
        </Button>
      </div>
    </nav>
  );
}

// ---- confirm ------------------------------------------------------------------------------

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Shows an optional (or required) comment field; the value is passed to onConfirm. */
  comment?: "optional" | "required";
  onConfirm: (comment: string) => Promise<void>;
}

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, destructive, comment, onConfirm }: ConfirmDialogProps) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const id = React.useId();
  React.useEffect(() => {
    if (open) {
      setText("");
      setError(null);
    }
  }, [open]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(text.trim());
      onOpenChange(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {comment && (
          <div className="space-y-1.5">
            <Label htmlFor={id}>Комментарий{comment === "optional" ? " (необязательно)" : ""}</Label>
            <Textarea id={id} value={text} onChange={(e) => setText(e.target.value)} rows={3} />
          </div>
        )}
        {error && <ErrorBlock message={error} />}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Отмена
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            onClick={submit}
            disabled={busy || (comment === "required" && !text.trim())}
          >
            {busy && <Spinner />} {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Wraps a mutation: busy flag + toast-less error string for inline display. */
export function useAction() {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const run = React.useCallback(async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, setError, run };
}

export function A({ href, children, className, external }: { href: string; children: React.ReactNode; className?: string; external?: boolean }) {
  return (
    <a
      href={href}
      className={cn("text-sky-700 dark:text-sky-300 hover:underline", className)}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}
