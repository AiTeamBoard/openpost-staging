/* 12. Медиатека (UI-v2 §12). Route /p/:projectId/media */
import { useUrlEntity } from "@/v2/url";
import * as React from "react";
import { Bot, FileIcon, Play, Trash2, Upload, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MediaLightbox, ShareButton, type MediaViewerItem } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { formatShortDateTime, shortId } from "@/v2/format";
import { plural } from "@/v2/networks";
import {
  checkUpload,
  formatBytes,
  gql,
  MEDIA_FIELDS,
  qStr,
  syncQuery,
  uploadMedia,
  useGql,
  type GMedia,
  type GMediaUploadInfo,
} from "@/v2/g3/api";
import { ConfirmDialog, EmptyBlock, ErrorBlock, LoadingBlock, MEDIA_SOURCE_LABELS, Pager, Spinner } from "@/v2/g3/ui";

const PAGE = 60;
const KINDS = [
  { value: "", label: "Все" },
  { value: "image", label: "Фото" },
  { value: "video", label: "Видео" },
  { value: "other", label: "Прочее" },
];

const QUERY = `query G3Media($projectId: ID!, $kind: String, $limit: Int, $offset: Int) {
  media(projectId: $projectId, kind: $kind, limit: $limit, offset: $offset) { total items { ${MEDIA_FIELDS} } }
}`;
const INFO = `query G3MediaInfo($projectId: ID!) { mediaUploadInfo(projectId: $projectId) { url method maxImageBytes maxVideoBytes allowedMimeTypes } }`;
const DELETE = `mutation G3DeleteMedia($id: ID!) { deleteMedia(id: $id) }`;

export default function MediaPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const [kind, setKind] = React.useState(KINDS.some((k) => k.value === qStr(props.query, "kind")) ? qStr(props.query, "kind") : "");
  const [offset, setOffset] = React.useState(0);
  const [open, setOpen] = React.useState<GMedia | null>(null);
  const [toDelete, setToDelete] = React.useState<GMedia | null>(null);
  const [uploads, setUploads] = React.useState<{ name: string; done: number; total: number } | null>(null);
  const [uploadErrors, setUploadErrors] = React.useState<string[]>([]);
  const [dragOver, setDragOver] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const info = useGql<{ mediaUploadInfo: GMediaUploadInfo }>(INFO, { projectId });
  const state = useGql<{ media: { items: GMedia[]; total: number } }>(QUERY, { projectId, kind: kind || null, limit: PAGE, offset });
  React.useEffect(() => syncQuery({ kind }), [kind]);
  useUrlEntity<GMedia>("media-file", state.data?.media.items, open?.id ?? null, setOpen, async (id) =>
    (await gql<{ mediaItem: GMedia }>(`query G3MediaItem($id: ID!) { mediaItem(id: $id) { ${MEDIA_FIELDS} } }`, { id })).mediaItem,
  );

  const limits = info.data?.mediaUploadInfo ?? null;

  const upload = async (files: FileList | File[] | null) => {
    if (!files || !files.length) return;
    const list = Array.from(files);
    const errs: string[] = [];
    const ok = list.filter((f) => {
      const e = checkUpload(f, limits);
      if (e) errs.push(e);
      return !e;
    });
    setUploadErrors(errs);
    let done = 0;
    for (const f of ok) {
      setUploads({ name: f.name, done, total: ok.length });
      try {
        await uploadMedia(projectId, f);
      } catch (e) {
        errs.push(e instanceof Error ? e.message : String(e));
        setUploadErrors([...errs]);
      }
      done++;
    }
    setUploads(null);
    if (fileRef.current) fileRef.current.value = "";
    if (ok.length) {
      setOffset(0);
      state.reload();
    }
  };

  const data = state.data?.media;
  const userNames = React.useMemo<Record<string, string>>(() => {
    const id = Number(props.user.id);
    return Number.isFinite(id) ? { [id]: props.user.name || props.user.email || "Вы" } : {};
  }, [props.user]);

  const toItem = React.useCallback(
    (m: GMedia): MediaViewerItem => ({
      id: m.id,
      url: m.url,
      downloadUrl: `${m.url}${m.url.includes("?") ? "&" : "?"}download=1`,
      previewUrl: m.previewUrl,
      kind: m.kind === "video" ? "video" : "image",
      name: m.name,
      size: m.size,
      variantId: m.variantId,
      projectId,
      meta: {
        description: `${MEDIA_SOURCE_LABELS[m.source] ?? m.source} · ${formatBytes(m.size)} · ${m.mimeType} · ${formatShortDateTime(m.createdAt)}${
          m.variantId != null ? ` · вариант #${shortId(m.variantId)}` : " · не привязан к публикации"
        }`,
        generationPrompt: m.generationPrompt,
        onDelete: () => setToDelete(m),
        deleteDisabled: m.variantId != null,
        deleteDisabledTitle: m.variantId != null ? "Файл используется в публикации" : undefined,
      },
    }),
    [projectId],
  );

  const openViewable = !!open && (open.kind === "image" || open.kind === "video");
  const viewableMedia = React.useMemo(() => {
    const pageList = (data?.items ?? []).filter((m) => m.kind === "image" || m.kind === "video");
    if (open && openViewable && !pageList.some((m) => m.id === open.id)) return [open, ...pageList];
    return pageList;
  }, [data?.items, open, openViewable]);
  const lightboxItems = React.useMemo(() => viewableMedia.map(toItem), [viewableMedia, toItem]);
  const lightboxIndex = open && openViewable ? Math.max(0, viewableMedia.findIndex((m) => m.id === open.id)) : 0;

  return (
    <V2Page
      server={props}
      section="media"
      title="Медиатека"
      headerActions={
        <Button size="sm" onClick={() => fileRef.current?.click()} disabled={!!uploads}>
          {uploads ? <Spinner /> : <Upload aria-hidden />} Загрузить
        </Button>
      }
    >
      <input
        ref={fileRef}
        type="file"
        multiple
        className="sr-only"
        accept={limits?.allowedMimeTypes.join(",") || "image/*,video/*"}
        onChange={(e) => upload(e.target.files)}
        aria-label="Выбрать файлы для загрузки"
      />
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          upload(e.dataTransfer.files);
        }}
        className={cn("min-h-[60vh] rounded-xl", dragOver && "outline-dashed outline-2 outline-primary")}
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div role="tablist" aria-label="Тип файлов" className="inline-flex rounded-md border p-0.5">
            {KINDS.map((k) => (
              <button
                key={k.value}
                role="tab"
                aria-selected={kind === k.value}
                onClick={() => {
                  setKind(k.value);
                  setOffset(0);
                }}
                className={cn("h-8 rounded px-3 text-sm", kind === k.value ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
              >
                {k.label}
              </button>
            ))}
          </div>
          {data && <span className="text-sm text-muted-foreground">{data.total} {plural(data.total, "файл", "файла", "файлов")}</span>}
          {limits && (
            <span className="ml-auto text-xs text-muted-foreground">
              Перетащите файлы сюда · фото до {formatBytes(limits.maxImageBytes)}, видео до {formatBytes(limits.maxVideoBytes)}
            </span>
          )}
        </div>
        {uploads && (
          <p className="mb-3 flex items-center gap-2 text-sm" role="status">
            <Spinner /> Загрузка {uploads.done + 1} из {uploads.total}: {uploads.name}
          </p>
        )}
        {uploadErrors.length > 0 && <ErrorBlock message={uploadErrors.join(" · ")} className="mb-3" />}
        {info.error && <ErrorBlock message={`Лимиты загрузки: ${info.error}`} onRetry={info.reload} className="mb-3" />}
        {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
        {!data ? (
          !state.error && <LoadingBlock rows={4} />
        ) : data.total === 0 ? (
          <EmptyBlock title="Файлов нет">
            <p>Загрузите фото или видео — или их пришлёт агент вместе с публикацией.</p>
          </EmptyBlock>
        ) : (
          <>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {data.items.map((m) => (
                <li key={m.id}>
                  <MediaTile m={m} onOpen={() => setOpen(m)} />
                </li>
              ))}
            </ul>
            <Pager total={data.total} limit={PAGE} offset={offset} onChange={setOffset} />
          </>
        )}
      </div>

      {open && openViewable && (
        <MediaLightbox
          open
          items={lightboxItems}
          index={lightboxIndex}
          onIndexChange={(idx) => {
            const next = viewableMedia[idx];
            if (next) setOpen(next);
          }}
          onClose={() => setOpen(null)}
          publication={
            open.variantId != null
              ? {
                  projectId,
                  variantId: open.variantId,
                  onMutated: () => state.reload(),
                  userNames,
                }
              : null
          }
          defaultUserNames={userNames}
        />
      )}

      <Dialog open={!!open && !openViewable} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-h-[95vh] overflow-auto sm:max-w-3xl">
          {open && !openViewable && (
            <>
              <DialogHeader>
                <DialogTitle className="truncate pr-6">{open.name}</DialogTitle>
                <DialogDescription>
                  {MEDIA_SOURCE_LABELS[open.source] ?? open.source} · {formatBytes(open.size)} · {open.mimeType} · {formatShortDateTime(open.createdAt)}
                </DialogDescription>
              </DialogHeader>
              <div className="flex justify-center rounded-md bg-muted">
                <a href={open.url} target="_blank" rel="noopener noreferrer" className="flex flex-col items-center gap-2 p-10 text-sky-700 dark:text-sky-300 hover:underline">
                  <FileIcon className="h-10 w-10" aria-hidden /> Открыть файл
                </a>
              </div>
              {open.generationPrompt && (
                <div className="text-sm">
                  <div className="mb-1 font-medium">Промпт генерации</div>
                  <p className="whitespace-pre-wrap rounded-md bg-muted p-2 text-xs">{open.generationPrompt}</p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {open.variantId != null ? (
                  <span className="text-muted-foreground">Используется в варианте #{shortId(open.variantId)}</span>
                ) : (
                  <span className="text-muted-foreground">Не привязан к публикации</span>
                )}
                <ShareButton
                  className="ml-auto"
                  title={open.name}
                  url={() => new URL(`/project/${projectId}/media/media-file/${open.id}`, window.location.origin).toString()}
                />
                <Button variant="outline" size="sm" asChild>
                  <a href={open.url} target="_blank" rel="noopener noreferrer" download={open.name}>
                    Скачать
                  </a>
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={open.variantId != null}
                  title={open.variantId != null ? "Файл используется в публикации" : undefined}
                  onClick={() => setToDelete(open)}
                >
                  <Trash2 aria-hidden /> Удалить
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Удалить файл?"
        description={toDelete ? `«${toDelete.name}» будет удалён без возможности восстановления. Если он вставлен в ревизию поста, в предпросмотре он пропадёт.` : undefined}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!toDelete) return;
          await gql(DELETE, { id: toDelete.id });
          setOpen(null);
          state.reload();
        }}
      />
    </V2Page>
  );
}

function MediaTile({ m, onOpen }: { m: GMedia; onOpen: () => void }) {
  const thumb = m.kind === "image" ? m.previewUrl || m.url : m.previewUrl;
  const SourceIcon = m.source === "agent" ? Bot : User;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full flex-col overflow-hidden rounded-lg border bg-card text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="relative aspect-square w-full bg-muted">
        {thumb ? (
          <img src={thumb} alt={m.name} loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]" />
        ) : m.kind === "video" ? (
          <video src={`${m.url}#t=0.1`} preload="metadata" muted className="h-full w-full object-cover" aria-label={m.name} />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <FileIcon className="h-8 w-8" aria-hidden />
          </div>
        )}
        {m.kind === "video" && (
          <span aria-hidden className="absolute inset-0 flex items-center justify-center">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white">
              <Play className="h-4 w-4 translate-x-px fill-current" />
            </span>
          </span>
        )}
        <span
          className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[11px] text-white"
          title={`Источник: ${MEDIA_SOURCE_LABELS[m.source] ?? m.source}`}
        >
          <SourceIcon className="h-3 w-3" aria-hidden /> {MEDIA_SOURCE_LABELS[m.source] ?? m.source}
        </span>
      </div>
      <div className="space-y-0.5 p-2 text-xs">
        <div className="truncate font-medium" title={m.name}>
          {m.name}
        </div>
        <div className="text-muted-foreground">
          {formatBytes(m.size)} · {formatShortDateTime(m.createdAt)}
        </div>
        {m.generationPrompt && (
          <div className="line-clamp-2 text-muted-foreground" title={m.generationPrompt}>
            ✦ {m.generationPrompt}
          </div>
        )}
      </div>
    </button>
  );
}
