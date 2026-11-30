import * as React from "react";
import { useLiveRefresh } from "@/lib/live";
import { Check, ImagePlus, Loader2, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MediaThumb } from "@/components/v2";
import { toPreviewMedia } from "@/v2/types";
import { errorMessage, fetchMediaLibrary, uploadMedia, type GMedia, type MediaUploadInfo } from "./api";
import { ErrorState, LoadingState, NativeSelect } from "./ui";

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} МБ`;
  if (n >= 1024) return `${Math.round(n / 1024)} КБ`;
  return `${n} Б`;
}

/** Client-side check against mediaUploadInfo before sending the bytes. */
export function validateUpload(file: File, info: MediaUploadInfo | null): string | null {
  if (!info) return null;
  if (info.allowedMimeTypes.length && !info.allowedMimeTypes.includes(file.type)) {
    return `«${file.name}»: формат ${file.type || "неизвестен"} не поддерживается`;
  }
  const max = file.type.startsWith("video/") ? info.maxVideoBytes : info.maxImageBytes;
  if (max && file.size > max) return `«${file.name}»: файл больше ${formatBytes(max)}`;
  return null;
}

/** Upload files one by one; returns the uploaded media and per-file errors. */
export async function uploadFiles(projectId: number, files: File[], info: MediaUploadInfo | null) {
  const uploaded: GMedia[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const invalid = validateUpload(file, info);
    if (invalid) {
      errors.push(invalid);
      continue;
    }
    try {
      uploaded.push(await uploadMedia(projectId, file));
    } catch (e) {
      errors.push(errorMessage(e));
    }
  }
  return { uploaded, errors };
}

export interface MediaPickerProps {
  projectId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Currently attached ids (pre-selected). */
  selectedIds: number[];
  /** New ordered selection + every media object seen (so the caller can render thumbnails). */
  onConfirm: (ids: number[], known: GMedia[]) => void;
}

/** «Медиатека проекта»: pick files to attach or upload new ones. */
export function MediaPicker({ projectId, open, onOpenChange, selectedIds, onConfirm }: MediaPickerProps) {
  const [items, setItems] = React.useState<GMedia[] | null>(null);
  const [info, setInfo] = React.useState<MediaUploadInfo | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [kind, setKind] = React.useState<string>("");
  const [selected, setSelected] = React.useState<number[]>(selectedIds);
  const [uploading, setUploading] = React.useState(false);
  const [uploadErrors, setUploadErrors] = React.useState<string[]>([]);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const load = React.useCallback((silent = false) => {
    if (!silent) {
      setError(null);
      setItems(null);
    }
    fetchMediaLibrary(projectId, kind || null)
      .then((d) => {
        setItems(d.media.items);
        setInfo(d.mediaUploadInfo);
      })
      .catch((e) => !silent && setError(errorMessage(e)));
  }, [projectId, kind]);

  useLiveRefresh(() => load(true), open);

  React.useEffect(() => {
    if (open) {
      setSelected(selectedIds);
      setUploadErrors([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the dialog opens
  }, [open]);
  React.useEffect(() => {
    if (open) load();
  }, [open, load]);

  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    const { uploaded, errors } = await uploadFiles(projectId, Array.from(files), info);
    setUploading(false);
    setUploadErrors(errors);
    if (uploaded.length) {
      setItems((list) => [...uploaded, ...(list ?? [])]);
      setSelected((s) => [...s, ...uploaded.map((m) => m.id)]);
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Медиатека проекта</DialogTitle>
          <DialogDescription>Отметьте файлы, которые нужно прикрепить. Порядок выбора = порядок в посте.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect aria-label="Тип файлов" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Все файлы</option>
            <option value="image">Фото</option>
            <option value="video">Видео</option>
          </NativeSelect>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept={info?.allowedMimeTypes.join(",") || "image/*,video/*"}
            className="sr-only"
            id={`g2-upload-${projectId}`}
            onChange={(e) => void onFiles(e.target.files)}
          />
          <Button variant="outline" size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
            Загрузить файл
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">Выбрано: {selected.length}</span>
        </div>
        {uploadErrors.length > 0 && (
          <ul role="alert" className="space-y-1 text-xs text-red-700 dark:text-red-300">
            {uploadErrors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        )}
        <div className="max-h-[55vh] min-h-[200px] overflow-auto">
          {error ? (
            <ErrorState message={error} onRetry={load} />
          ) : items === null ? (
            <LoadingState />
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
              <ImagePlus className="h-8 w-8" aria-hidden />
              В медиатеке пока пусто. Загрузите фото или видео.
            </div>
          ) : (
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {items.map((m) => {
                const pos = selected.indexOf(m.id);
                const on = pos >= 0;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      title={m.name}
                      onClick={() => toggle(m.id)}
                      className={cn(
                        "relative block w-full overflow-hidden rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on && "ring-2 ring-primary",
                      )}
                    >
                      <MediaThumb media={toPreviewMedia(m)} className="aspect-square w-full" />
                      {on && (
                        <span className="absolute right-1 top-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground">
                          {pos + 1}
                        </span>
                      )}
                      <span className="block truncate px-1 py-0.5 text-left text-[11px] text-muted-foreground">
                        {m.source === "agent" ? "агент · " : ""}
                        {m.name}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button
            onClick={() => {
              onConfirm(selected, items ?? []);
              onOpenChange(false);
            }}
          >
            <Check aria-hidden />
            Прикрепить ({selected.length})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
