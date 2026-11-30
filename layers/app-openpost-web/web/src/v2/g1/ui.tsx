/*
 * Small building blocks shared by the G1 screens: loading / empty / error states, confirmation
 * dialog, copy field, format and account pickers. Local to G1 (src/v2/g1); not a shared component.
 */
import * as React from "react";
import { AlertTriangle, Check, Copy, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/components/ui/sonner";
import { CategoryBadge, NetworkIcon } from "@/components/v2";
import { CONTENT_FORMATS, type AccountCategory } from "@/v2/types";
import { errorText, formatLabel, readError, type AccountGroupRow } from "./api";

// ---- states ------------------------------------------------------------------------------

export function LoadingState({ label = "Загрузка…", className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn("flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground", className)}>
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const e = readError(error);
  return (
    <div role="alert" className={cn("mx-auto max-w-xl rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-4 text-sm text-red-900 dark:text-red-200", className)}>
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium">{e.title}</p>
          <p className="break-words text-red-800/90 dark:text-red-200">
            {e.message}
            {e.code && <span className="ml-1 rounded bg-red-100 dark:bg-red-900/50 px-1 font-mono text-xs">{e.code}</span>}
          </p>
          {e.code === "UNAUTHENTICATED" && (
            <a href="/login" className="inline-block font-medium underline">
              Перейти ко входу
            </a>
          )}
        </div>
        {onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry} className="shrink-0 bg-white dark:bg-card">
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Повторить
          </Button>
        )}
      </div>
    </div>
  );
}

/** Inline error inside forms/dialogs. */
export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const e = readError(error);
  return (
    <p role="alert" className="rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-900 dark:text-red-200">
      <span className="font-medium">{e.title}.</span> {e.message}
      {e.code && <span className="ml-1 font-mono text-xs">({e.code})</span>}
    </p>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card px-6 py-12 text-center", className)}>
      {Icon && <Icon className="h-8 w-8 text-muted-foreground" aria-hidden />}
      <p className="font-medium">{title}</p>
      {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// ---- mutation helper ---------------------------------------------------------------------

/** Wraps an async action: busy flag, error toast, optional success toast. */
export function useAction() {
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const result = await fn();
      if (success) toast.success(success);
      return result;
    } catch (e) {
      toast.error(errorText(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, run };
}

// ---- confirm dialog ----------------------------------------------------------------------

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** The user must type this text to enable the button (project deletion). */
  requireText?: string;
  onConfirm: () => Promise<unknown> | void;
}

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, destructive, requireText, onConfirm }: ConfirmDialogProps) {
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  React.useEffect(() => {
    if (open) {
      setTyped("");
      setError(null);
    }
  }, [open]);
  const blocked = requireText !== undefined && typed.trim() !== requireText.trim();
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && <AlertDialogDescription asChild><div className="space-y-2">{description}</div></AlertDialogDescription>}
        </AlertDialogHeader>
        {requireText !== undefined && (
          <div className="space-y-1.5">
            <Label htmlFor="confirm-text">
              Введите <span className="font-semibold">{requireText}</span>, чтобы подтвердить
            </Label>
            <Input id="confirm-text" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
        )}
        <FormError error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Отмена</AlertDialogCancel>
          <Button variant={destructive ? "destructive" : "default"} disabled={busy || blocked} onClick={confirm}>
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---- copy ------------------------------------------------------------------------------

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for non-secure origins (http://LAN-IP): a hidden textarea + execCommand.
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export function CopyField({ label, value, id }: { label: string; value: string; id: string }) {
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      toast.error("Не удалось скопировать: выделите текст и скопируйте вручную");
    }
  };
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button type="button" variant="outline" onClick={copy} className="shrink-0" aria-label={`Скопировать: ${label}`}>
          {copied ? <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          <span className="ml-1.5 hidden sm:inline">{copied ? "Скопировано" : "Копировать"}</span>
        </Button>
      </div>
    </div>
  );
}

// ---- pickers -----------------------------------------------------------------------------

export function FormatPicker({ value, onChange, idPrefix }: { value: string[]; onChange: (v: string[]) => void; idPrefix: string }) {
  const toggle = (f: string, on: boolean) => onChange(on ? [...value.filter((x) => x !== f), f] : value.filter((x) => x !== f));
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {CONTENT_FORMATS.map((f) => (
        <label key={f} htmlFor={`${idPrefix}-${f}`} className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox id={`${idPrefix}-${f}`} checked={value.includes(f)} onCheckedChange={(c) => toggle(f, c === true)} />
          {formatLabel(f)}
        </label>
      ))}
    </div>
  );
}

/** Account chips grouped by category (listing / social / blog); toggles ids. */
export function AccountMultiSelect({
  groups,
  value,
  onChange,
  emptyHint,
}: {
  groups: AccountGroupRow[];
  value: number[];
  onChange: (ids: number[]) => void;
  emptyHint?: React.ReactNode;
}) {
  const nonEmpty = groups.filter((g) => g.accounts.length > 0);
  if (nonEmpty.length === 0) return <p className="text-sm text-muted-foreground">{emptyHint ?? "В проекте нет площадок"}</p>;
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="space-y-3">
      {nonEmpty.map((g) => (
        <div key={g.category} className="space-y-1.5">
          <CategoryBadge category={g.category as AccountCategory} plural size="sm" />
          <div className="flex flex-wrap gap-2">
            {g.accounts.map((a) => {
              const on = value.includes(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(a.id)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full border bg-card pl-1 pr-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
                    !a.isActive && "opacity-60",
                  )}
                  title={a.isActive ? a.name : `${a.name} (выключена)`}
                >
                  <NetworkIcon network={a.socialNetwork} size="sm" decorative className="rounded-full" />
                  <span className="max-w-[12rem] truncate">{a.name}</span>
                  {on && <Check className="h-3.5 w-3.5 text-primary" aria-hidden />}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---- timezone ----------------------------------------------------------------------------

const FALLBACK_TIMEZONES = [
  "Europe/Moscow",
  "Europe/Kaliningrad",
  "Europe/Samara",
  "Asia/Yekaterinburg",
  "Asia/Omsk",
  "Asia/Novosibirsk",
  "Asia/Krasnoyarsk",
  "Asia/Irkutsk",
  "Asia/Yakutsk",
  "Asia/Vladivostok",
  "Asia/Magadan",
  "Asia/Kamchatka",
  "Europe/Minsk",
  "Europe/Kyiv",
  "Asia/Almaty",
  "Asia/Tashkent",
  "Asia/Tbilisi",
  "Asia/Yerevan",
  "Asia/Dubai",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "UTC",
];

export function timezoneList(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    const all = intl.supportedValuesOf?.("timeZone");
    if (all && all.length) return Array.from(new Set([...FALLBACK_TIMEZONES, ...all]));
  } catch {
    // older browsers
  }
  return FALLBACK_TIMEZONES;
}

/** Timezone input with suggestions (any IANA name is accepted; the server validates). */
export function TimezoneInput({ id, value, onChange, invalid }: { id: string; value: string; onChange: (v: string) => void; invalid?: boolean }) {
  const [options, setOptions] = React.useState<string[]>(FALLBACK_TIMEZONES);
  React.useEffect(() => setOptions(timezoneList()), []);
  return (
    <>
      <Input id={id} list={`${id}-list`} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Europe/Moscow" aria-invalid={invalid || undefined} />
      <datalist id={`${id}-list`}>
        {options.map((tz) => (
          <option key={tz} value={tz} />
        ))}
      </datalist>
    </>
  );
}

/** Small labelled field wrapper. */
export function Field({
  label,
  htmlFor,
  hint,
  children,
  className,
}: {
  label: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
