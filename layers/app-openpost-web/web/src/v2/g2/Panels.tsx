import * as React from "react";
import { AlertTriangle, Ban, Clock, ExternalLink, LifeBuoy, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { checkSender } from "@/v2/sender";
import { ReviewTimeline, useMediaViewer } from "@/components/v2";
import { formatLongDateTime } from "@/v2/format";
import { routes } from "@/v2/routes";
import { errorMessage, type GVariantFull } from "./api";

/** Result of publishing (published / failed / publishing) for the active variant. */
export function PublishResult({ variant, projectId }: { variant: GVariantFull; projectId: string }) {
  const [zoom, setZoom] = React.useState(false);
  const viewer = useMediaViewer();
  if (variant.needsHuman && variant.status !== "failed" && variant.errorReason) {
    return (
      <div role="alert" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
        <p className="font-semibold">Требуется проверка</p>
        <p>{variant.errorReason}</p>
      </div>
    );
  }
  if (variant.status === "publishing") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 px-3 py-2 text-sm text-sky-900 dark:text-sky-200">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Агент публикует вариант…
      </div>
    );
  }
  if (variant.status === "published") {
    return (
      <div className="space-y-2 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-sm text-emerald-950">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold">Опубликовано {formatLongDateTime(variant.publishedAt)}</span>
          {variant.externalUrl && (
            <a href={variant.externalUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline">
              Открыть публикацию <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
          )}
        </div>
        {variant.screenshotUrl && (
          <button
            type="button"
            onClick={() => {
              if (viewer && variant.screenshotUrl) {
                viewer.openMedia({
                  items: [{ url: variant.screenshotUrl, kind: "image", name: "Скриншот опубликованного поста" }],
                  index: 0,
                  publication: null,
                });
              } else {
                setZoom((z) => !z);
              }
            }}
            className="block cursor-zoom-in"
            aria-label="Открыть скриншот публикации на весь экран"
            title="Открыть скриншот на весь экран"
          >
            <img
              src={variant.screenshotUrl}
              alt="Скриншот опубликованного поста"
              className={zoom ? "max-h-[80vh] w-auto rounded border" : "h-28 w-auto rounded border object-cover"}
            />
          </button>
        )}
      </div>
    );
  }
  if (variant.status === "approved" && variant.publishMode === "human") {
    return (
      <div className="space-y-1 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-950">
        <p className="font-semibold">Публикует человек</p>
        <p>Агент сюда не публикует. Опубликуйте пост сами и отметьте «Опубликовал вручную» со ссылкой — тогда он попадёт в учёт.</p>
        <a href={routes.published(projectId)} className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300 hover:underline">
          Отметить в реестре публикаций
        </a>
      </div>
    );
  }
  if (variant.status === "failed" || variant.needsHuman) {
    return (
      <div role="alert" className="space-y-1 rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-900 dark:text-red-200">
        <div className="flex flex-wrap items-center gap-2 font-semibold">
          <LifeBuoy className="h-4 w-4" aria-hidden />
          Требует помощи
        </div>
        <p>{variant.errorReason ? `Причина: ${variant.errorReason}` : "Публикация не удалась, причина не указана."}</p>
        <a href={routes.published(projectId)} className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300 hover:underline">
          Повторить, передать агенту или отметить «опубликовал вручную» — в реестре публикаций
        </a>
      </div>
    );
  }
  return null;
}

/** Bot label of an openpost-mode account («@restoapp_bot»), from checkSender; null while unknown. */
export function useSenderLabel(accountId: string | null, enabled: boolean): string | null {
  const [label, setLabel] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!enabled || accountId === null) return;
    let alive = true;
    checkSender(accountId)
      .then((r) => alive && setLabel(r.ok ? r.label : null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [accountId, enabled]);
  return label;
}

/**
 * v3: a variant queued for a time — on the platform by the agent (`publishMode=agent`) or in
 * OpenPost's own sender (`openpost`). Also the «В очереди OpenPost» note for approved openpost variants.
 * Content is frozen while scheduled; «Отменить» creates an unschedule task for agent-queued posts.
 */
export function ScheduledBanner({
  variant,
  onCancel,
}: {
  variant: GVariantFull;
  onCancel?: (comment: string | undefined) => Promise<void>;
}) {
  const openpost = variant.publishMode === "openpost";
  const show = variant.status === "scheduled" || (variant.status === "approved" && openpost);
  const botLabel = useSenderLabel(variant.accountId, show && openpost);
  const [open, setOpen] = React.useState(false);
  const [comment, setComment] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  if (!show) return null;

  const at = variant.platformScheduledAt ?? variant.effectiveScheduledAt;
  const bot = botLabel ? `бот ${botLabel}` : "бот";
  const who = openpost ? `отправит OpenPost (${bot})` : "на площадке агентом";

  return (
    <div className="space-y-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-sm text-blue-950 dark:text-blue-100">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Clock className="h-4 w-4 text-blue-700 dark:text-blue-300" aria-hidden />
        {variant.status === "scheduled" ? (
          <span className="font-semibold">
            Запланировано на {at ? formatLongDateTime(at) : "—"} — {who}
          </span>
        ) : (
          <span className="font-semibold">
            В очереди OpenPost, отправится {at && new Date(at).getTime() > Date.now() ? formatLongDateTime(at) : "в ближайшие минуты"}
          </span>
        )}
        {variant.externalUrl && (
          <a href={variant.externalUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline">
            Открыть на площадке <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        )}
        {onCancel && variant.status === "scheduled" && (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto h-7 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-800 dark:hover:text-red-200"
            onClick={() => {
              setComment("");
              setError(null);
              setOpen(true);
            }}
          >
            <Ban aria-hidden />
            Отменить
          </Button>
        )}
      </div>
      {variant.status === "scheduled" && (
        <p className="text-xs text-blue-900/80 dark:text-blue-200">
          Текст зафиксирован. Чтобы изменить пост, отзовите утверждение
          {openpost ? "." : " — агент получит задание «Снять с площадки»."}
          {!openpost && " После времени выхода агент проверит пост и пришлёт ссылку."}
        </p>
      )}

      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!onCancel) return;
              setBusy(true);
              setError(null);
              try {
                await onCancel(comment.trim() || undefined);
                setOpen(false);
              } catch (err) {
                setError(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>Отменить запланированный пост?</DialogTitle>
              <DialogDescription>
                {openpost
                  ? "Пост будет убран из очереди OpenPost и не отправится. Вариант будет отменён."
                  : "Пост уже стоит в отложенных на площадке. Агент получит задание «Снять с площадки» и удалит его. Вариант будет отменён."}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`cancel-comment-${variant.id}`}>Комментарий (необязательно)</Label>
              <Textarea id={`cancel-comment-${variant.id}`} rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
            )}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={busy}>
                Не отменять
              </Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy && <Loader2 className="animate-spin" aria-hidden />}
                Отменить пост
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** «Время публикации прошло» hint in the editor (UI-v2 «Время публикации»). */
export function SchedulePassedNote({ variant, now }: { variant: GVariantFull; now: Date }) {
  const at = variant.effectiveScheduledAt;
  if (!at || new Date(at).getTime() >= now.getTime()) return null;
  if (!["draft", "pending_review", "changes_requested", "generating"].includes(variant.status)) return null;
  return (
    <p className="flex items-start gap-1.5 rounded-md bg-amber-50 dark:bg-amber-950/40 px-2 py-1.5 text-xs text-amber-900 dark:text-amber-200">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      Время публикации ({formatLongDateTime(at)}) уже прошло: после утверждения вариант опубликуется сразу. Можно выбрать новое время.
    </p>
  );
}

/** «Обсуждение»: comments of the variant (the agent reads them via review.feedback). */
export function DiscussionPanel({
  variant,
  userNames,
  workerNames,
  onComment,
}: {
  variant: GVariantFull;
  userNames?: Record<string, string>;
  workerNames?: Record<string, string>;
  onComment: (text: string) => Promise<void>;
}) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const withComments = variant.events.filter((e) => e.comment && e.comment.trim());

  return (
    <div className="space-y-4">
      <form
        className="space-y-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim()) return;
          setBusy(true);
          setError(null);
          try {
            await onComment(text.trim());
            setText("");
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor={`comment-${variant.id}`} className="text-sm font-medium">
          Комментарий к варианту
        </label>
        <Textarea
          id={`comment-${variant.id}`}
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Агент увидит комментарий при следующей доработке. Статус варианта не меняется."
        />
        {error && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy || !text.trim()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
            Добавить комментарий
          </Button>
        </div>
      </form>
      {withComments.length === 0 ? (
        <p className="text-sm text-muted-foreground">Комментариев пока нет.</p>
      ) : (
        <ReviewTimeline events={withComments} revisions={variant.revisions} userNames={userNames} workerNames={workerNames} newestFirst />
      )}
    </div>
  );
}
