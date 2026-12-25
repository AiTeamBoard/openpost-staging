/* Form pickers: platforms grouped by category, formats, uploaded reference files. */
import * as React from "react";
import { FileIcon, Paperclip, Play, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CategoryBadge, NetworkBadge, useMediaViewer, type MediaViewerItem } from "@/components/v2";
import { CATEGORY_LABELS } from "@/v2/networks";
import { AudienceFilter, inAudience } from "@/v2/postTypes";
import { CONTENT_FORMATS, type AccountCategory, type ContentFormat } from "@/v2/types";
import { checkUpload, formatBytes, uploadMedia, type GAccount, type GMedia, type GMediaUploadInfo } from "./api";
import { FORMAT_LABELS, Spinner } from "./ui";

export interface AccountGroupData {
  category: string;
  accounts: GAccount[];
}

export function AccountPicker({
  groups,
  value,
  onChange,
  compact,
}: {
  groups: AccountGroupData[];
  value: string[];
  onChange: (ids: string[]) => void;
  compact?: boolean;
}) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const [audienceId, setAudienceId] = React.useState<string | null>(null);
  const all = groups.flatMap((g) => g.accounts);
  const pickAudience = (next: string | null) => {
    setAudienceId(next);
    const ids = new Set(inAudience(all, next).map((a) => a.id));
    onChange(value.filter((x) => ids.has(x)));
  };
  const nonEmpty = groups.map((g) => ({ ...g, accounts: inAudience(g.accounts, audienceId) })).filter((g) => g.accounts.length);
  if (!all.length) return <p className="text-sm text-muted-foreground">В проекте нет площадок.</p>;
  return (
    <div className={cn("flex flex-col", compact ? "gap-1.5" : "gap-3")}>
      <AudienceFilter accounts={all} value={audienceId} onChange={pickAudience} />
      {nonEmpty.map((g) => (
        <div key={g.category} className={cn("flex flex-wrap items-center gap-1.5", !compact && "flex-col items-start")}>
          {compact ? (
            <CategoryBadge category={g.category as AccountCategory} size="sm" className="mr-1" />
          ) : (
            <span className="text-xs font-medium text-muted-foreground">{CATEGORY_LABELS[g.category as AccountCategory] ?? g.category}</span>
          )}
          <div className="flex flex-wrap gap-1.5">
            {g.accounts.map((a) => {
              const on = value.includes(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(a.id)}
                  className={cn("rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", a.isActive === false && "opacity-60")}
                  title={a.isActive === false ? `${a.name} (неактивна)` : a.name}
                >
                  <NetworkBadge network={a.socialNetwork} label={a.name} size="sm" selected={on} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export function FormatPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Форматы">
      {CONTENT_FORMATS.map((f: ContentFormat) => {
        const on = value.includes(f);
        return (
          <button
            key={f}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((x) => x !== f) : [...value, f])}
            className={cn(
              "h-7 rounded-full border px-3 text-sm",
              on ? "border-primary bg-primary/5 font-medium ring-1 ring-primary" : "bg-card hover:bg-muted",
            )}
          >
            {FORMAT_LABELS[f]}
          </button>
        );
      })}
    </div>
  );
}

/** Uploads files right away (POST /api/media/upload) and keeps the resulting Media list. */
export function ReferenceUploader({
  projectId,
  info,
  value,
  onChange,
  onBusy,
}: {
  projectId: string;
  info: GMediaUploadInfo | null;
  value: GMedia[];
  onChange: (m: GMedia[]) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  const viewer = useMediaViewer();
  const [uploading, setUploading] = React.useState<string[]>([]);
  const [errors, setErrors] = React.useState<string[]>([]);
  const latest = React.useRef(value);
  latest.current = value;

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    const errs: string[] = [];
    const ok = list.filter((f) => {
      const e = checkUpload(f, info);
      if (e) errs.push(e);
      return !e;
    });
    setErrors(errs);
    if (!ok.length) return;
    setUploading(ok.map((f) => f.name));
    onBusy?.(true);
    for (const f of ok) {
      try {
        const m = await uploadMedia(projectId, f);
        latest.current = [...latest.current, m];
        onChange(latest.current);
      } catch (e) {
        errs.push(e instanceof Error ? e.message : String(e));
        setErrors([...errs]);
      }
      setUploading((u) => u.filter((n) => n !== f.name));
    }
    onBusy?.(false);
    if (ref.current) ref.current.value = "";
  };

  return (
    <div className="space-y-2">
      <input
        ref={ref}
        type="file"
        multiple
        className="sr-only"
        accept={info?.allowedMimeTypes.join(",") || "image/*,video/*"}
        onChange={(e) => pick(e.target.files)}
        aria-label="Файлы-референсы"
      />
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {value.map((m) => {
            const viewable = m.kind === "image" || m.kind === "video";
            const openInViewer = () => {
              if (!viewer || !viewable) return;
              const list: MediaViewerItem[] = value
                .filter((x) => x.kind === "image" || x.kind === "video")
                .map((x) => ({
                  id: x.id,
                  url: x.url,
                  downloadUrl: `${x.url}${x.url.includes("?") ? "&" : "?"}download=1`,
                  previewUrl: x.previewUrl,
                  kind: x.kind as "image" | "video",
                  name: x.name,
                  size: x.size,
                }));
              const idx = Math.max(0, list.findIndex((x) => x.id === m.id));
              viewer.openMedia({ items: list, index: idx });
            };
            return (
              <li key={m.id} className="relative flex w-28 flex-col overflow-hidden rounded-md border bg-card text-xs">
                {m.kind === "image" ? (
                  <button
                    type="button"
                    onClick={openInViewer}
                    aria-label={`Открыть ${m.name} на весь экран`}
                    className="block h-20 w-full cursor-zoom-in overflow-hidden bg-muted"
                  >
                    <img src={m.previewUrl || m.url} alt={m.name} className="h-full w-full object-cover" />
                  </button>
                ) : m.kind === "video" ? (
                  <button
                    type="button"
                    onClick={openInViewer}
                    aria-label={`Открыть ${m.name} на весь экран`}
                    className="relative flex h-20 w-full cursor-pointer items-center justify-center bg-muted"
                  >
                    {m.previewUrl ? (
                      <img src={m.previewUrl} alt={m.name} className="h-full w-full object-cover" />
                    ) : (
                      <video src={`${m.url}#t=0.1`} preload="metadata" muted className="h-full w-full object-cover" />
                    )}
                    <span className="absolute flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white">
                      <Play className="h-3.5 w-3.5 translate-x-px fill-current" aria-hidden />
                    </span>
                  </button>
                ) : (
                  <div className="flex h-20 items-center justify-center bg-muted">
                    <FileIcon className="h-6 w-6 text-muted-foreground" aria-hidden />
                  </div>
                )}
                <span className="truncate px-1.5 py-1" title={m.name}>
                  {m.name}
                </span>
                <button
                  type="button"
                  className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white"
                  aria-label={`Убрать ${m.name}`}
                  onClick={() => onChange(value.filter((x) => x.id !== m.id))}
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => ref.current?.click()} disabled={uploading.length > 0}>
          {uploading.length ? <Spinner /> : <Paperclip aria-hidden />} {uploading.length ? `Загрузка: ${uploading[0]}…` : "Прикрепить файлы"}
        </Button>
        {info && (
          <span className="text-xs text-muted-foreground">
            фото до {formatBytes(info.maxImageBytes)}, видео до {formatBytes(info.maxVideoBytes)}
          </span>
        )}
      </div>
      {errors.length > 0 && (
        <ul className="space-y-0.5 text-xs text-red-700 dark:text-red-300" role="alert">
          {errors.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
