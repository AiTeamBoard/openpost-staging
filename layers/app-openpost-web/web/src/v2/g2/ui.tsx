import * as React from "react";
import { AlertTriangle, Inbox, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { toPreviewMedia, type PreviewAccount, type PreviewMedia } from "@/v2/types";
import type { GAccount, GMedia, GVariant } from "./api";

export function LoadingState({ label = "Загрузка…", className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn("flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground", className)}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function ErrorState({ message, onRetry, className }: { message: string; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center", className)}>
      <AlertTriangle className="h-8 w-8 text-red-600 dark:text-red-400" aria-hidden />
      <p className="text-sm">{message}</p>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw aria-hidden />
          Повторить
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ title, children, className }: { title: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mx-auto flex max-w-md flex-col items-center gap-2 py-16 text-center", className)}>
      <Inbox className="h-8 w-8 text-muted-foreground" aria-hidden />
      <p className="font-medium">{title}</p>
      {children && <div className="text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function previewMediaList(ids: string[], byId: Record<string, GMedia>): PreviewMedia[] {
  return ids.map((id) => byId[id]).filter((m): m is GMedia => !!m).map(toPreviewMedia);
}

export function previewAccount(account: GAccount | null | undefined, fallback: string): PreviewAccount {
  return { name: account?.name ?? fallback, url: account?.url ?? null };
}

export function networkOf(v: Pick<GVariant, "account">): string {
  return v.account?.socialNetwork ?? "other";
}

/** Native select styled like the inputs (keeps filters simple and keyboard friendly). */
export function NativeSelect({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "h-9 rounded-md border border-input bg-background px-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

/** Segmented tabs (role=tablist) used for the right panel and the variant tabs. */
export function Segmented<T extends string>({
  value,
  onChange,
  items,
  label,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  items: Array<{ value: T; label: React.ReactNode }>;
  label: string;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn("inline-flex rounded-lg bg-muted p-0.5", className)}>
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          role="tab"
          aria-selected={value === it.value}
          onClick={() => onChange(it.value)}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === it.value ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
