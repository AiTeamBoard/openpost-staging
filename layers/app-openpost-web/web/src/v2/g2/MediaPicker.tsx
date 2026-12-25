import * as React from "react";
import { useLiveRefresh } from "@/lib/live";
import { Check, ImagePlus, Loader2, Maximize2, Music, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MediaThumb } from "@/components/v2/preview/parts";
import { useMediaViewer } from "@/components/v2/media/context";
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
  const max = file.type.startsWith("video/") || file.type.startsWith("audio/") ? info.maxVideoBytes : info.maxImageBytes;
  if (max && file.size > max) return `«${file.name}»: файл больше ${formatBytes(max)}`;
  return null;
}

/** Upload files one by one; returns the uploaded media and per-file errors. */
export async function uploadFiles(projectId: string, files: File[], info: MediaUploadInfo | null) {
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
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Currently attached ids (pre-selected). */
  selectedIds: string[];
  /** New ordered selection + every media object seen (so the caller can render thumbnails). */
  onConfirm: (ids: string[], known: GMedia[]) => void;
  /** Only this kind of file (image / video / audio): the filter is fixed and uploads are limited to it. */
  kind?: "image" | "video" | "audio";
  /** Pick exactly one file (video review inserts). */
  single?: boolean;
  title?: string;
}

const KIND_ACCEPT: Record<string, string> = { image: "image/", video: "video/", audio: "audio/" };

/** «Медиатека проекта»: pick files to attach or upload new ones. */
export function MediaPicker({ projectId, open, onOpenChange, selectedIds, onConfirm, kind: fixedKind, single, title }: MediaPickerProps) {
  const [items, setItems] = React.useState<GMedia[] | null>(null);
  const [info, setInfo] = React.useState<MediaUploadInfo | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pickedKind, setKind] = React.useState<string>("");
  const kind = fixedKind ?? pickedKind;
  const [selected, setSelected] = React.useState<string[]>(selectedIds);
  const [uploading, setUploading] = React.useState(false);
  const [uploadErrors, setUploadErrors] = React.useState<string[]>([]);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const viewer = useMediaViewer();
  const viewableItems = React.useMemo(
    () =>
      (items ?? [])
        .filter((m) => m.kind === "image" || m.kind === "video")
        .map((m) => {
          const pm = toPreviewMedia(m);
          return {
            id: m.id,
            url: pm.url,
            playUrl: pm.playUrl,
            downloadUrl: pm.downloadUrl,
            previewUrl: pm.previewUrl,
            kind: m.kind as "image" | "video",
            name: m.name,
            size: m.size,
            width: pm.width,
            height: pm.height,
          };
        }),
    [items],
  );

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

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : single ? [id] : [...s, id]));
  const accept = fixedKind
    ? (info?.allowedMimeTypes.filter((m) => m.startsWith(KIND_ACCEPT[fixedKind])).join(",") || `${KIND_ACCEPT[fixedKind]}*`)
    : info?.allowedMimeTypes.join(",") || "image/*,video/*";

  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    const { uploaded, errors } = await uploadFiles(projectId, Array.from(files), info);
    setUploading(false);
    setUploadErrors(errors);
    if (uploaded.length) {
      setItems((list) => [...uploaded, ...(list ?? [])]);
      setSelected((s) => (single ? [uploaded[0].id] : [...s, ...uploaded.map((m) => m.id)]));
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title ?? "Медиатека проекта"}</DialogTitle>
          <DialogDescription>
            {single ? "Выберите файл из медиатеки или загрузите новый." : "Отметьте файлы, которые нужно прикрепить. Порядок выбора = порядок в посте."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          {!fixedKind && (
            <NativeSelect aria-label="Тип файлов" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Все файлы</option>
              <option value="image">Фото</option>
              <option value="video">Видео</option>
              <option value="audio">Аудио</option>
            </NativeSelect>
          )}
          <input
            ref={fileRef}
            type="file"
            multiple={!single}
            accept={accept}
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
                  <li key={m.id} className="group relative">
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
                      {m.kind === "audio" ? (
                        <span className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-muted text-muted-foreground">
                          <Music className="h-6 w-6" aria-hidden />
                          {m.av?.durationSec ? <span className="text-[11px]">{Math.round(m.av.durationSec)} с</span> : null}
                        </span>
                      ) : (
                        <MediaThumb media={toPreviewMedia(m)} zoomable={false} className="aspect-square w-full" />
                      )}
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
                    {viewer && (m.kind === "image" || m.kind === "video") && (
                      <button
                        type="button"
                        aria-label={`Открыть ${m.name} на весь экран`}
                        title="Открыть на весь экран"
                        onClick={(e) => {
                          e.stopPropagation();
                          const idx = viewableItems.findIndex((x) => x.id === m.id);
                          viewer.openMedia({ items: viewableItems, index: idx >= 0 ? idx : 0 });
                        }}
                        className="absolute left-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white opacity-0 shadow transition-opacity hover:bg-black/85 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white group-hover:opacity-100"
                      >
                        <Maximize2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    )}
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
            disabled={single && selected.length === 0}
            onClick={() => {
              onConfirm(selected, items ?? []);
              onOpenChange(false);
            }}
          >
            <Check aria-hidden />
            {single ? "Выбрать" : `Прикрепить (${selected.length})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
