import * as React from "react";
import { shortId } from "@/v2/format";
import { Bold, ChevronLeft, ChevronRight, Code, FolderOpen, Heading3, Italic, Link, List, ListOrdered, Loader2, Quote, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CharCounter, LimitWarnings, MediaGalleryContext, MediaThumb } from "@/components/v2";
import { checkLimits, effectiveTextLimit, networkMeta, plainText } from "@/v2/networks";
import { formatLimits, textLabel, type VariantFormat } from "@/v2/formats";
import { toPreviewMedia } from "@/v2/types";
import type { GMedia } from "./api";
import { MediaPicker, uploadFiles } from "./MediaPicker";
import { previewMediaList } from "./ui";
import { formatMarkdown, supportsMarkdown, type MarkdownAction } from "@/v2/markdown";

const MARKDOWN_TOOLS: Array<{ action: MarkdownAction; label: string; icon: React.ElementType }> = [
  { action: "bold", label: "Жирный", icon: Bold },
  { action: "italic", label: "Курсив", icon: Italic },
  { action: "heading", label: "Заголовок", icon: Heading3 },
  { action: "link", label: "Ссылка", icon: Link },
  { action: "quote", label: "Цитата", icon: Quote },
  { action: "bullet", label: "Маркированный список", icon: List },
  { action: "numbered", label: "Нумерованный список", icon: ListOrdered },
  { action: "code", label: "Код", icon: Code },
];

export interface DraftContent {
  title: string;
  content: string;
  mediaIds: string[];
}

export interface ContentEditorProps {
  idPrefix: string;
  projectId: string;
  network: string;
  /** post (default) | short | video | story | video_note: limits and field names. */
  format?: VariantFormat;
  value: DraftContent;
  onChange: (patch: Partial<DraftContent>) => void;
  mediaById: Record<string, GMedia>;
  /** New media objects learned from the library / uploads (for thumbnails and previews). */
  onKnownMedia: (media: GMedia[]) => void;
  readOnly?: boolean;
  /** Extra controls under the text (e.g. «Взять текст из…»). */
  textTools?: React.ReactNode;
  /** Limit warnings under the text (default true). */
  showWarnings?: boolean;
}

/** Left half of the editor: title, text, counter and limit warnings, media attach/detach/upload. */
export function ContentEditor({
  idPrefix,
  projectId,
  network,
  format = "post",
  value,
  onChange,
  mediaById,
  onKnownMedia,
  readOnly,
  textTools,
  showWarnings = true,
}: ContentEditorProps) {
  const meta = { ...networkMeta(network), limits: formatLimits(network, format) };
  const media = React.useMemo(() => previewMediaList(value.mediaIds, mediaById), [value.mediaIds, mediaById]);
  const issues = React.useMemo(
    () => checkLimits(network, { content: value.content, title: value.title, media }, format),
    [network, value.content, value.title, media, format],
  );
  const limit = effectiveTextLimit(network, media.length > 0, format);
  const showTitle = meta.limits.title !== undefined || value.title.trim().length > 0;
  const fieldLabel = textLabel(format);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [uploadErrors, setUploadErrors] = React.useState<string[]>([]);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const textRef = React.useRef<HTMLTextAreaElement>(null);
  const markdown = supportsMarkdown(network);

  const applyMarkdown = (action: MarkdownAction) => {
    const field = textRef.current;
    if (!field) return;
    const result = formatMarkdown(value.content, field.selectionStart, field.selectionEnd, action);
    onChange({ content: result.text });
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(result.start, result.end);
    });
  };

  const move = (idx: number, dir: -1 | 1) => {
    const ids = [...value.mediaIds];
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    onChange({ mediaIds: ids });
  };

  const onFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    const { uploaded, errors } = await uploadFiles(projectId, Array.from(files), null);
    setUploading(false);
    setUploadErrors(errors);
    if (uploaded.length) {
      onKnownMedia(uploaded);
      onChange({ mediaIds: [...value.mediaIds, ...uploaded.map((m) => m.id)] });
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <div className="space-y-4">
      {showTitle && (
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor={`${idPrefix}-title`}>Заголовок{meta.limits.titleRequired ? "" : " (необязательно)"}</Label>
            {meta.limits.title !== undefined && <CharCounter text={value.title} limit={meta.limits.title} label="Символов в заголовке" />}
          </div>
          <Input
            id={`${idPrefix}-title`}
            value={value.title}
            readOnly={readOnly}
            onChange={(e) => onChange({ title: e.target.value })}
            placeholder={format === "post" ? "Заголовок статьи" : "Заголовок видео"}
          />
        </div>
      )}

      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor={`${idPrefix}-content`}>{fieldLabel}</Label>
          <CharCounter text={markdown ? value.content : plainText(value.content)} limit={limit} />
        </div>
        {markdown && (
          <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Форматирование Markdown">
            {MARKDOWN_TOOLS.map(({ action, label, icon: Icon }) => (
              <button key={action} type="button" disabled={readOnly} aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={() => applyMarkdown(action)} className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                <Icon className="h-4 w-4" aria-hidden />
              </button>
            ))}
            <span className="ml-1 text-xs text-muted-foreground">Markdown · результат в предпросмотре</span>
          </div>
        )}
        <Textarea
          ref={textRef}
          id={`${idPrefix}-content`}
          value={value.content}
          readOnly={readOnly}
          onChange={(e) => onChange({ content: e.target.value })}
          rows={14}
          className="min-h-[240px] font-[inherit] leading-relaxed"
          placeholder={`${fieldLabel}…`}
        />
        {textTools}
        {showWarnings && <LimitWarnings issues={issues} />}
      </div>

      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Медиа</span>
          <span className="text-xs text-muted-foreground">
            {value.mediaIds.length}
            {meta.limits.media !== undefined ? ` / ${meta.limits.media}` : ""}
          </span>
          {!readOnly && (
            <div className="ml-auto flex gap-2">
              <input
                ref={fileRef}
                type="file"
                multiple
                accept="image/*,video/*"
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => void onFiles(e.target.files)}
              />
              <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
                {uploading ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
                Файл
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setPickerOpen(true)}>
                <FolderOpen aria-hidden />
                Из медиатеки
              </Button>
            </div>
          )}
        </div>
        {uploadErrors.length > 0 && (
          <ul role="alert" className="space-y-1 text-xs text-red-700 dark:text-red-300">
            {uploadErrors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        )}
        {value.mediaIds.length === 0 ? (
          <p className="text-xs text-muted-foreground">Без медиа.</p>
        ) : (
          <MediaGalleryContext.Provider value={media}>
            <ul className="flex flex-wrap gap-2" aria-label="Прикреплённые медиа">
              {value.mediaIds.map((id, idx) => {
                const m = mediaById[id];
                return (
                  <li key={`${id}-${idx}`} className="group relative">
                    {m ? (
                      <MediaThumb media={toPreviewMedia(m)} index={idx} zoomable className="h-20 w-20 rounded-md border" />
                    ) : (
                      <span className="flex h-20 w-20 items-center justify-center rounded-md border bg-muted text-xs">#{shortId(id)}</span>
                    )}
                    {!readOnly && (
                      <div className="absolute inset-x-0 bottom-0 z-10 flex justify-between bg-black/50 p-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                        <button type="button" className="rounded p-0.5 text-white disabled:opacity-30" disabled={idx === 0} onClick={(e) => { e.stopPropagation(); move(idx, -1); }} aria-label="Сдвинуть левее">
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className="rounded p-0.5 text-white"
                          onClick={(e) => { e.stopPropagation(); onChange({ mediaIds: value.mediaIds.filter((_, i) => i !== idx) }); }}
                          aria-label={`Открепить ${m?.name ?? `#${shortId(id)}`}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" className="rounded p-0.5 text-white disabled:opacity-30" disabled={idx === value.mediaIds.length - 1} onClick={(e) => { e.stopPropagation(); move(idx, 1); }} aria-label="Сдвинуть правее">
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </MediaGalleryContext.Provider>
        )}
      </div>

      <MediaPicker
        projectId={projectId}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        selectedIds={value.mediaIds}
        onConfirm={(ids, known) => {
          onKnownMedia(known);
          onChange({ mediaIds: ids });
        }}
      />
    </div>
  );
}
