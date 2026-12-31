/*
 * Editor: what the variant is on its platform (Пост / Shorts / Сторис / Кружок…) and «Можно отправить?»
 * — the content against the format plus the sender's rights (Telegram bot in the channel or group,
 * business connection for stories). Server: setVariantFormat, publishReadiness.
 */
import * as React from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, RefreshCw, Send, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { FORMAT_META, formatLabel, formatsOfNetwork, type VariantFormat } from "@/v2/formats";
import { routes } from "@/v2/routes";
import { errorMessage, fetchReadiness, mutations, type GReadiness, type GVariantFull } from "./api";
import { networkOf } from "./ui";

const FORMAT_EDITABLE = new Set(["draft", "generating", "pending_review", "changes_requested"]);

export function FormatPicker({
  variant,
  occupiedFormats,
  dirty,
  act,
}: {
  variant: GVariantFull;
  occupiedFormats: VariantFormat[];
  dirty: boolean;
  act: (fn: () => Promise<unknown>, opts?: { success?: string }) => Promise<void>;
}) {
  const network = networkOf(variant);
  const formats = formatsOfNetwork(network, variant.account?.formats);
  const [busy, setBusy] = React.useState<VariantFormat | null>(null);
  const editable = !dirty && FORMAT_EDITABLE.has(variant.status);
  const lockedHint = dirty ? "Сохраните правки перед сменой формата." : editable ? undefined : "Формат меняется до утверждения. Отзовите утверждение, чтобы сменить.";

  const pick = async (f: VariantFormat) => {
    if (f === variant.format || occupiedFormats.includes(f) || !editable || busy) return;
    setBusy(f);
    try {
      await act(() => mutations.setFormat(variant.id, f), { success: `Формат: ${formatLabel(network, f)}` });
    } catch {
      // act() already toasted
    } finally {
      setBusy(null);
    }
  };

  if (formats.length <= 1) {
    const only = formats[0] ?? "post";
    const meta = FORMAT_META[only];
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>Формат:</span>
        <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium", meta.tone)}>
          <meta.icon className="h-3.5 w-3.5" aria-hidden />
          {formatLabel(network, only)}
        </span>
        <span>— другого на этой площадке нет</span>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div role="radiogroup" aria-label="Формат публикации" className="flex flex-wrap items-center gap-1.5" title={lockedHint}>
        <span className="mr-1 text-xs text-muted-foreground">Формат:</span>
        {formats.map((f) => {
          const meta = FORMAT_META[f];
          const active = f === variant.format;
          const occupied = !active && occupiedFormats.includes(f);
          return (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={busy != null || (!active && (!editable || occupied))}
              onClick={() => void pick(f)}
              title={occupied ? "Вариант этого формата уже добавлен" : meta.hint}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40",
                active ? cn(meta.tone, "ring-1 ring-current") : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {busy === f ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <meta.icon className="h-3.5 w-3.5" aria-hidden />}
              {formatLabel(network, f)}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{lockedHint ?? FORMAT_META[variant.format].hint}</p>
    </div>
  );
}

const ICONS = {
  ok: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
};

/** «Можно отправить?»: loads on open and whenever the revision or format changes. */
export function ReadinessPanel({ variant, projectId, dirty, onReviewTarget }: {
  variant: GVariantFull;
  projectId: string;
  dirty: boolean;
  onReviewTarget?: (version: string) => Promise<void>;
}) {
  const [saving, setSaving] = React.useState(false);
  const request = React.useRef(0);
  const [data, setData] = React.useState<GReadiness | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const closed = ["published", "cancelled", "rejected"].includes(variant.status);

  const load = React.useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setData(null);
    try {
      const result = await fetchReadiness(variant.id);
      if (current !== request.current) return;
      setData(result);
      setError(null);
    } catch (e) {
      if (current === request.current) setError(errorMessage(e));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [variant.id]);

  React.useEffect(() => {
    if (!closed) void load();
    return () => { request.current++; };
  }, [load, closed, variant.currentRevisionId, variant.format, variant.publishMode, variant.account?.audience?.id,
    variant.account?.language, variant.account?.isActive, variant.account?.url, variant.openTaskId, variant.errorReason]);

  if (closed) return null;
  const failing = data?.checks.filter((c) => !c.ok && c.level === "error") ?? [];
  const warnings = data?.checks.filter((c) => !c.ok && c.level === "warning") ?? [];
  const tone = !data ? "border-border" : failing.length ? "border-red-300 dark:border-red-800" : warnings.length ? "border-amber-300 dark:border-amber-800" : "border-emerald-300 dark:border-emerald-800";
  const delivery = data?.checks.filter((c) => c.group === "delivery") ?? [];
  const content = data?.checks.filter((c) => c.group === "content") ?? [];
  const botProblem = data?.publishMode === "openpost" && delivery.some((c) => !c.ok);

  return (
    <section aria-label="Готовность к отправке" className={cn("rounded-lg border bg-card text-sm", tone)}>
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <Send className="h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="font-medium">
          {!data ? loading ? "Проверяем, можно ли отправить…" : "Не удалось проверить отправку" : failing.length ? "Не уйдёт в таком виде" : warnings.length ? "Уйдёт, но есть замечания" : "Можно отправлять"}
        </span>
        {data?.sender && <span className="truncate text-xs text-muted-foreground">· {data.sender}</span>}
        <button
          type="button"
          onClick={() => void load()}
          className="ml-auto rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          title="Проверить снова"
          aria-label="Проверить снова"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </header>
      {error && <p className="px-3 py-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
      {data && (
        <div className="space-y-2 px-3 py-2">
          {dirty && <p className="text-xs text-amber-800 dark:text-amber-200">Проверено по сохранённой ревизии — несохранённая правка не учтена.</p>}
          {data.targetReview && (
            <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-950 dark:bg-amber-950 dark:text-amber-50" role="alert">
              <p className="break-words font-medium">{data.targetReview.label}</p>
              <p>Проверьте площадку, язык, текст и чанки. После сохранения нужно будет отдельно утвердить версию.</p>
              {onReviewTarget && (
                <button
                  type="button"
                  className="rounded-md border border-current px-3 py-2 font-medium disabled:opacity-50"
                  disabled={saving || loading}
                  onClick={async () => {
                    if (!data.targetReview || saving) return;
                    setSaving(true);
                    try {
                      await onReviewTarget(data.targetReview.version);
                    } catch (e) {
                      await load();
                      setError(errorMessage(e));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving ? "Сохраняем…" : dirty ? "Подтвердить адресата и сохранить правки" : "Подтвердить адресата и сохранить версию"}
                </button>
              )}
            </div>
          )}
          <CheckList title="Содержимое" checks={content} />
          <CheckList title="Отправка" checks={delivery} />
          {botProblem && (
            <a href={routes.accounts(projectId)} className="inline-block text-xs text-sky-700 hover:underline dark:text-sky-300">
              Настроить бота площадки →
            </a>
          )}
        </div>
      )}
    </section>
  );
}

function CheckList({ title, checks }: { title: string; checks: GReadiness["checks"] }) {
  if (!checks.length) return null;
  return (
    <div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</div>
      <ul className="mt-1 space-y-1">
        {checks.map((c, i) => {
          const Icon = c.ok ? ICONS.ok : ICONS[c.level];
          return (
            <li key={i} className="flex items-start gap-1.5 text-xs">
              <Icon
                aria-hidden
                className={cn(
                  "mt-px h-3.5 w-3.5 shrink-0",
                  c.ok ? "text-emerald-600" : c.level === "error" ? "text-red-600" : c.level === "warning" ? "text-amber-600" : "text-muted-foreground",
                )}
              />
              <span>{c.text}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
