/*
 * «Требует помощи» actions on a variant (UI-v2 «Процесс согласования», сценарий 7):
 * Повторить → retryPublish, Опубликовал вручную → markPublishedManually (ссылка, дата, скриншот),
 * Передать → retryPublish(workerId), Отменить → cancelVariant.
 */
import * as React from "react";
import { Ban, ChevronDown, Hand, RotateCcw, Shuffle, Upload, X } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useMediaViewer } from "@/components/v2";
import { errorText, gql, uploadMedia, VARIANT_FIELDS, type GVariant, type GWorker } from "./api";
import { CONNECTION_LABELS, ConfirmDialog, ErrorBlock, Spinner } from "./ui";

const RETRY = `mutation G3Retry($variantId: ID!, $workerId: ID) { retryPublish(variantId: $variantId, workerId: $workerId) { ${VARIANT_FIELDS} } }`;
const MANUAL = `mutation G3Manual($variantId: ID!, $externalUrl: String!, $screenshotMediaId: ID, $publishedAt: String) {
  markPublishedManually(variantId: $variantId, externalUrl: $externalUrl, screenshotMediaId: $screenshotMediaId, publishedAt: $publishedAt) { ${VARIANT_FIELDS} } }`;
const CANCEL = `mutation G3CancelVariant($variantId: ID!, $comment: String) { cancelVariant(variantId: $variantId, comment: $comment) { ${VARIANT_FIELDS} } }`;

export interface FailureActionsProps {
  variant: Pick<GVariant, "id" | "status" | "publicationId" | "account"> & Partial<Pick<GVariant, "publishMode">>;
  projectId: string;
  workers: GWorker[];
  /** Called with the updated variant after a successful action. */
  onChanged: (v: GVariant) => void;
  size?: "sm" | "xs";
  className?: string;
}

export function FailureActions({ variant, projectId, workers, onChanged, size = "sm", className }: FailureActionsProps) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);

  const canRetry = variant.status === "failed";
  const canManual = variant.status === "failed" || variant.status === "approved" || variant.status === "scheduled";
  const canCancel = !["published", "rejected", "cancelled"].includes(variant.status);
  const usable = workers.filter((w) => w.status === "active" && (!w.allowedProjectIds.length || w.allowedProjectIds.includes(projectId)));

  const retry = async (workerId: string | null, key: string) => {
    setBusy(key);
    setError(null);
    try {
      const r = await gql<{ retryPublish: GVariant }>(RETRY, { variantId: variant.id, workerId });
      onChanged(r.retryPublish);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const btn = size === "xs" ? "h-7 px-2 text-xs" : "h-8 px-2.5";
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex flex-wrap gap-1.5">
        {canRetry && (
          <Button size="sm" variant="outline" className={btn} disabled={!!busy} onClick={() => retry(null, "retry")}>
            {busy === "retry" ? <Spinner /> : <RotateCcw aria-hidden />} Повторить
          </Button>
        )}
        {canManual && (
          <Button size="sm" variant="outline" className={btn} disabled={!!busy} onClick={() => setManualOpen(true)}>
            <Hand aria-hidden /> Опубликовал вручную
          </Button>
        )}
        {canRetry && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" className={btn} disabled={!!busy}>
                {busy === "transfer" ? <Spinner /> : <Shuffle aria-hidden />} Передать <ChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              <DropdownMenuLabel>Передать другому агенту</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {usable.length === 0 ? (
                <div className="px-2 py-1.5 text-sm text-muted-foreground">Нет активных агентов с доступом к проекту</div>
              ) : (
                usable.map((w) => (
                  <DropdownMenuItem key={w.id} onSelect={() => retry(w.id, "transfer")}>
                    <span className="truncate">{w.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{CONNECTION_LABELS[w.connection] ?? w.connection}</span>
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {canCancel && (
          <Button size="sm" variant="ghost" className={cn(btn, "text-red-700 dark:text-red-300 hover:text-red-800 dark:hover:text-red-200")} disabled={!!busy} onClick={() => setCancelOpen(true)}>
            <Ban aria-hidden /> Отменить
          </Button>
        )}
      </div>
      {error && <ErrorBlock message={error} />}
      <ManualPublishDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        projectId={projectId}
        variantId={variant.id}
        accountName={variant.account?.name}
        onDone={onChanged}
      />
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Отменить публикацию на площадке?"
        description={`Вариант${variant.account ? ` для «${variant.account.name}»` : ""} будет снят с публикации, открытые задания по нему отменятся.${
          variant.status === "scheduled"
            ? variant.publishMode === "openpost"
              ? " Пост будет убран из очереди OpenPost."
              : " Пост уже запланирован на площадке: агент получит задание «Снять с площадки»."
            : ""
        }`}
        confirmLabel="Отменить вариант"
        destructive
        comment="optional"
        onConfirm={async (comment) => {
          const r = await gql<{ cancelVariant: GVariant }>(CANCEL, { variantId: variant.id, comment: comment || null });
          onChanged(r.cancelVariant);
        }}
      />
    </div>
  );
}

function toLocalInput(d: Date): string {
  return format(d, "yyyy-MM-dd'T'HH:mm");
}

export function ManualPublishDialog({
  open,
  onOpenChange,
  projectId,
  variantId,
  accountName,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  variantId: string;
  accountName?: string;
  onDone: (v: GVariant) => void;
}) {
  const [url, setUrl] = React.useState("");
  const [when, setWhen] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [preview, setPreview] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ids = { url: React.useId(), when: React.useId(), file: React.useId() };
  const fileRef = React.useRef<HTMLInputElement>(null);
  const viewer = useMediaViewer();

  React.useEffect(() => {
    if (open) {
      setUrl("");
      setWhen(toLocalInput(new Date()));
      setFile(null);
      setError(null);
    }
  }, [open]);
  React.useEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const validUrl = /^https?:\/\/\S+$/i.test(url.trim());
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validUrl) {
      setError("Укажите ссылку на опубликованный пост (http:// или https://)");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let screenshotMediaId: string | null = null;
      if (file) screenshotMediaId = (await uploadMedia(projectId, file)).id;
      const publishedAt = when ? new Date(when).toISOString() : null;
      const r = await gql<{ markPublishedManually: GVariant }>(MANUAL, { variantId, externalUrl: url.trim(), screenshotMediaId, publishedAt });
      onDone(r.markPublishedManually);
      onOpenChange(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Опубликовал вручную</DialogTitle>
            <DialogDescription>
              {accountName ? `«${accountName}»: ` : ""}укажите ссылку на пост. Открытое задание публикации будет отменено.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={ids.url}>Ссылка на пост *</Label>
            <Input id={ids.url} type="url" required placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={ids.when}>Дата и время публикации</Label>
            <Input id={ids.when} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={ids.file}>Скриншот (необязательно)</Label>
            <input
              ref={fileRef}
              id={ids.file}
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {file ? (
              <div className="flex items-center gap-3 rounded-md border p-2">
                {preview && (
                  <button
                    type="button"
                    onClick={() => viewer?.openMedia({ items: [{ url: preview, kind: "image", name: file.name }], index: 0 })}
                    aria-label="Открыть скриншот на весь экран"
                    className="h-14 w-14 shrink-0 cursor-zoom-in overflow-hidden rounded"
                  >
                    <img src={preview} alt="" className="h-full w-full object-cover" />
                  </button>
                )}
                <span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
                <Button type="button" size="icon" variant="ghost" aria-label="Убрать скриншот" onClick={() => setFile(null)}>
                  <X aria-hidden />
                </Button>
              </div>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden /> Выбрать файл
              </Button>
            )}
          </div>
          {error && <ErrorBlock message={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />} Сохранить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
