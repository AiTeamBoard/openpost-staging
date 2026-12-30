// «Чанки»: ready pieces of the project the agent gets with its tasks. Route /project/:projectId/chunks[/chunk/:id]
import { useUrlEntity } from "@/v2/url";
import * as React from "react";
import { Archive, History, Loader2, Paperclip, Pencil, Plus, Puzzle, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { NetworkIcon, ShareButton, useMediaViewer, type MediaViewerItem } from "@/components/v2";
import { networkMeta } from "@/v2/networks";
import { formatShortDateTime, shortId } from "@/v2/format";
import { errorText, gql, readError, useGql } from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, Field, FormError, LoadingState } from "@/v2/g1/ui";
import { formatBytes, uploadMedia } from "@/v2/g3/api";
import {
  CHUNK_FIELDS,
  CHUNK_KINDS,
  CHUNK_VERSION_FIELDS,
  chunkKind,
  chunkScopeLabel,
  type ChunkBindingsRow,
  type ChunkFile,
  type ChunkRow,
  type ChunkVersionRow,
  CHUNK_FORMAT_LABELS,
  CHUNK_FORMATS,
} from "@/v2/chunks";
import { FORMAT_META } from "@/v2/formats";

const QUERY = `query Chunks($projectId: ID!) {
  chunks(projectId: $projectId, includeInactive: true) { ${CHUNK_FIELDS} }
  topics(projectId: $projectId) { id name }
  postTypes(projectId: $projectId) { id name }
  audiences(projectId: $projectId) { id name }
  accountGroups(projectId: $projectId) { accounts { id name socialNetwork } }
}`;

const VERSIONS = `query ChunkVersions($id: ID!) { chunk(id: $id) { id currentVersion { id } versions { ${CHUNK_VERSION_FIELDS} } } }`;

interface Refs {
  topics: Array<{ id: string; name: string }>;
  postTypes: Array<{ id: string; name: string }>;
  audiences: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; name: string; socialNetwork: string }>;
}

interface Data extends Omit<Refs, "accounts"> {
  chunks: ChunkRow[];
  accountGroups: Array<{ accounts: Refs["accounts"] }>;
}

interface Draft {
  name: string;
  kind: string;
  required: boolean;
  auto: boolean;
  isActive: boolean;
  bindings: ChunkBindingsRow;
  text: string;
  usage: string;
  media: ChunkFile[];
  note: string;
}

const EMPTY_BINDINGS: ChunkBindingsRow = { topicIds: [], postTypeIds: [], audienceIds: [], accountIds: [], networks: [], formats: [] };

function draftOf(c: ChunkRow | null): Draft {
  return {
    name: c?.name ?? "",
    kind: c?.kind ?? "prompt",
    required: c?.required ?? true,
    auto: c?.auto ?? true,
    isActive: c?.isActive ?? true,
    bindings: c?.bindings ? { ...EMPTY_BINDINGS, ...c.bindings, formats: c.bindings.formats ?? [] } : EMPTY_BINDINGS,
    text: c?.currentVersion?.text ?? "",
    usage: c?.currentVersion?.usage ?? "",
    media: c?.currentVersion?.media ?? [],
    note: "",
  };
}

function FormatIcon({ format }: { format: (typeof CHUNK_FORMATS)[number] }) {
  const Icon = FORMAT_META[format].icon;
  return <Icon className="h-3 w-3" aria-hidden />;
}

function Chips<T extends string | number>({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: Array<{ id: T; name: string; icon?: React.ReactNode }>;
  value: T[];
  onChange: (v: T[]) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="space-y-1">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {items.map((it) => {
          const on = value.includes(it.id);
          return (
            <button
              key={String(it.id)}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== it.id) : [...value, it.id])}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs",
                on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
              )}
            >
              {it.icon}
              {it.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function chunkFileToViewerItem(f: ChunkFile): MediaViewerItem | null {
  if (f.kind !== "image" && f.kind !== "video") return null;
  return {
    id: f.id,
    url: f.url,
    downloadUrl: `${f.url}${f.url.includes("?") ? "&" : "?"}download=1`,
    previewUrl: f.previewUrl,
    kind: f.kind,
    name: f.name,
    size: f.size,
  };
}

function FileChip({ file, siblings, onRemove }: { file: ChunkFile; siblings?: ChunkFile[]; onRemove?: () => void }) {
  const viewer = useMediaViewer();
  const viewable = file.kind === "image" || file.kind === "video";
  const openInViewer = () => {
    if (!viewer || !viewable) return;
    const list = (siblings ?? [file]).map(chunkFileToViewerItem).filter((x): x is MediaViewerItem => x !== null);
    const idx = Math.max(0, list.findIndex((x) => x.id === file.id));
    viewer.openMedia({ items: list, index: idx });
  };
  return (
    <span className="inline-flex items-center gap-1.5 rounded border bg-muted/40 px-1.5 py-1 text-xs">
      {viewable && viewer ? (
        <button
          type="button"
          onClick={openInViewer}
          className="inline-flex items-center gap-1.5 text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={`Открыть ${file.name} на весь экран`}
        >
          {file.kind === "image" ? (
            <img src={file.previewUrl || file.url} alt="" className="h-8 w-8 cursor-zoom-in rounded object-contain" loading="lazy" />
          ) : (
            <Paperclip className="h-3.5 w-3.5" aria-hidden />
          )}
          <span className="max-w-[14rem] truncate">{file.name}</span>
        </button>
      ) : (
        <>
          {file.kind === "image" ? (
            <img src={file.url} alt="" className="h-8 w-8 rounded object-contain" loading="lazy" />
          ) : (
            <Paperclip className="h-3.5 w-3.5" aria-hidden />
          )}
          <a href={file.url} target="_blank" rel="noopener noreferrer" className="max-w-[14rem] truncate hover:underline">
            {file.name}
          </a>
        </>
      )}
      <span className="text-muted-foreground">{formatBytes(file.size)}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Убрать ${file.name}`} className="rounded p-0.5 hover:bg-muted">
          <X className="h-3 w-3" aria-hidden />
        </button>
      )}
    </span>
  );
}

function Versions({ chunkId, onChanged }: { chunkId: string; onChanged: () => void }) {
  const state = useGql<{ chunk: { id: string; currentVersion: { id: string } | null; versions: ChunkVersionRow[] } | null }>(VERSIONS, { id: chunkId }, [chunkId]);
  const [open, setOpen] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const versions = state.data?.chunk?.versions ?? [];
  const current = state.data?.chunk?.currentVersion?.id ?? null;
  if (!versions.length) return null;
  const makeCurrent = async (v: ChunkVersionRow) => {
    setBusy(v.id);
    try {
      await gql(`mutation SetChunkVersion($id: ID!, $version: Int!) { setChunkVersion(id: $id, version: $version) { id } }`, { id: chunkId, version: v.number });
      toast.success(`Текущая версия: v${v.number}`);
      await state.reload();
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-sm font-medium">
        <History className="h-4 w-4" aria-hidden /> Версии
      </div>
      <ul className="divide-y rounded-md border text-sm">
        {versions.map((v) => (
          <li key={v.id} className="px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="font-medium hover:underline" onClick={() => setOpen(open === v.id ? null : v.id)}>
                v{v.number}
              </button>
              {v.id === current && <span className="rounded-full bg-emerald-100 px-2 text-xs text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200">текущая</span>}
              <span className="text-xs text-muted-foreground">
                {formatShortDateTime(v.createdAt)} · {v.createdByWorkerId ? "агент" : "человек"}
              </span>
              {v.note && <span className="text-xs">{v.note}</span>}
              {v.id !== current && (
                <Button type="button" size="sm" variant="outline" className="ml-auto h-7" disabled={busy != null} onClick={() => makeCurrent(v)}>
                  {busy === v.id && <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />}
                  Сделать текущей
                </Button>
              )}
            </div>
            {open === v.id && (
              <div className="mt-2 space-y-1.5 text-xs">
                {v.usage && <p><span className="text-muted-foreground">Как использовать:</span> {v.usage}</p>}
                {v.text && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted p-2">{v.text}</pre>}
                {v.media.length > 0 && <div className="flex flex-wrap gap-1.5">{v.media.map((m) => <FileChip key={m.id} file={m} siblings={v.media} />)}</div>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChunkDialog({
  open,
  onOpenChange,
  projectId,
  chunk,
  refs,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  chunk: ChunkRow | null;
  refs: Refs;
  onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(chunk));
  const [busy, setBusy] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!open) return;
    setDraft(draftOf(chunk));
    setError(null);
    // By id: a live refetch must not wipe the open form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, chunk?.id]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setBinding = <K extends keyof ChunkBindingsRow>(k: K, v: ChunkBindingsRow[K]) => setDraft((d) => ({ ...d, bindings: { ...d.bindings, [k]: v } }));
  const badField = error ? readError(error).field : null;
  const kind = chunkKind(draft.kind);
  const networks = [...new Set(refs.accounts.map((a) => a.socialNetwork))];

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const added: ChunkFile[] = [];
      for (const file of Array.from(files)) added.push(await uploadMedia(projectId, file));
      setDraft((d) => ({ ...d, media: [...d.media, ...added] }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const contentChanged =
    !!chunk &&
    (draft.text !== (chunk.currentVersion?.text ?? "") ||
      draft.usage !== (chunk.currentVersion?.usage ?? "") ||
      JSON.stringify(draft.media.map((m) => m.id)) !== JSON.stringify(chunk.currentVersion?.mediaIds ?? []));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const input = {
      name: draft.name.trim(),
      kind: draft.kind,
      required: draft.required,
      auto: draft.auto,
      isActive: draft.isActive,
      bindings: draft.bindings,
      text: draft.text.trim() ? draft.text : null,
      usage: draft.usage.trim() || null,
      mediaIds: draft.media.map((m) => m.id),
      note: draft.note.trim() || null,
    };
    try {
      if (chunk) {
        await gql(`mutation UpdateChunk($id: ID!, $input: ChunkInput!) { updateChunk(id: $id, input: $input) { id } }`, { id: chunk.id, input });
      } else {
        await gql(`mutation CreateChunk($projectId: ID!, $input: ChunkInput!) { createChunk(projectId: $projectId, input: $input) { id } }`, { projectId, input });
      }
      toast.success(chunk ? (contentChanged ? "Сохранено: новая версия" : "Сохранено") : "Чанк создан");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{chunk ? `Чанк «${chunk.name}»` : "Новый чанк"}</DialogTitle>
            <DialogDescription>
              Заготовка, которую агент получает вместе с заданием: промпт, текст, ссылки, логотип, звук, видео или целый шаблон проекта.
              Изменение содержимого создаёт новую версию; уже созданные задания остаются на своей.
            </DialogDescription>
          </DialogHeader>

          <Field label="Название" htmlFor="chunk-name">
            <Input id="chunk-name" value={draft.name} onChange={(e) => set("name", e.target.value)} required placeholder="Логотип, Ссылки VK, Шаблон анонса…" aria-invalid={badField === "name" || undefined} />
          </Field>

          <Field label="Что это" hint={kind.hint}>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Что это">
              {CHUNK_KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  role="radio"
                  aria-checked={draft.kind === k.value}
                  onClick={() => set("kind", k.value)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs",
                    draft.kind === k.value ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                  )}
                >
                  <k.icon className="h-3.5 w-3.5" aria-hidden />
                  {k.label}
                </button>
              ))}
            </div>
          </Field>

          <Field
            label={draft.kind === "prompt" ? "Промпт" : draft.kind === "text" || draft.kind === "link" ? "Текст (вставляется как есть)" : "Описание"}
            htmlFor="chunk-text"
            hint={draft.kind === "template" ? "Что внутри архива, какие файлы менять, как собрать результат." : undefined}
          >
            <Textarea id="chunk-text" rows={5} value={draft.text} onChange={(e) => set("text", e.target.value)} aria-invalid={badField === "text" || undefined} />
          </Field>

          <Field label="Как использовать" htmlFor="chunk-usage" hint="Где и как применять: «логотип в правом нижнем углу, 10% ширины», «перебивка в конце каждого ролика».">
            <Textarea id="chunk-usage" rows={2} value={draft.usage} onChange={(e) => set("usage", e.target.value)} />
          </Field>

          <Field label="Файлы" hint="Картинки, звук, видео, PDF или zip-архив с проектом. Хранятся в «Медиа» проекта.">
            <div className="space-y-2">
              {draft.media.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {draft.media.map((m) => (
                    <FileChip key={m.id} file={m} siblings={draft.media} onRemove={() => set("media", draft.media.filter((x) => x.id !== m.id))} />
                  ))}
                </div>
              )}
              <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => void upload(e.target.files)} />
              <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={uploading}>
                {uploading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Upload className="mr-1.5 h-4 w-4" aria-hidden />}
                Загрузить файлы
              </Button>
            </div>
          </Field>

          <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
            <label className="flex items-start gap-2 text-sm">
              <Switch checked={draft.required} onCheckedChange={(v) => set("required", v)} />
              <span>
                Обязательно
                <span className="block text-xs text-muted-foreground">{draft.required ? "Агент должен использовать его" : "Агент использует, если подходит"}</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <Switch checked={draft.auto} onCheckedChange={(v) => set("auto", v)} />
              <span>
                Подключать само
                <span className="block text-xs text-muted-foreground">
                  {draft.auto ? "К заданиям по привязкам ниже" : "Только если выбран в плане или задании"}
                </span>
              </span>
            </label>
          </div>

          {draft.auto && (
            <div className="space-y-2 rounded-md border p-3">
              <div className="text-sm font-medium">Куда подключать</div>
              <p className="text-xs text-muted-foreground">
                Ничего не выбрано — во все задания проекта. Выбранные условия должны совпасть все. Темы и типы постов — для задания целиком;
                аудитории, площадки, сети и форматы — только для этих площадок задания. В каждой строке можно выбрать несколько.
              </p>
              <Chips label="Темы" items={refs.topics} value={draft.bindings.topicIds} onChange={(v) => setBinding("topicIds", v)} />
              <Chips label="Типы постов" items={refs.postTypes} value={draft.bindings.postTypeIds} onChange={(v) => setBinding("postTypeIds", v)} />
              <Chips label="Аудитории" items={refs.audiences} value={draft.bindings.audienceIds} onChange={(v) => setBinding("audienceIds", v)} />
              <Chips
                label="Сети"
                items={networks.map((n) => ({ id: n, name: networkMeta(n).label, icon: <NetworkIcon network={n} size="sm" decorative /> }))}
                value={draft.bindings.networks}
                onChange={(v) => setBinding("networks", v)}
              />
              <Chips
                label="Форматы"
                items={CHUNK_FORMATS.map((f) => ({ id: f as string, name: CHUNK_FORMAT_LABELS[f], icon: <FormatIcon format={f} /> }))}
                value={draft.bindings.formats}
                onChange={(v) => setBinding("formats", v)}
              />
              <Chips
                label="Площадки"
                items={refs.accounts.map((a) => ({ id: a.id, name: a.name, icon: <NetworkIcon network={a.socialNetwork} size="sm" decorative /> }))}
                value={draft.bindings.accountIds}
                onChange={(v) => setBinding("accountIds", v)}
              />
            </div>
          )}

          {chunk && (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={!draft.isActive} onCheckedChange={(v) => set("isActive", !v)} />
              В архиве (не подключается)
            </label>
          )}

          {chunk && contentChanged && (
            <Field label="Что изменилось" htmlFor="chunk-note" hint="Содержимое изменено — сохранится новая версия.">
              <Input id="chunk-note" value={draft.note} onChange={(e) => set("note", e.target.value)} placeholder="Новый шаблон концовки" />
            </Field>
          )}

          {chunk && <Versions chunkId={chunk.id} onChanged={onSaved} />}

          <FormError error={error} />
          <DialogFooter>
            {chunk && (
              <ShareButton
                className="mr-auto"
                title={chunk.name}
                url={() => new URL(`/project/${projectId}/chunks/chunk/${chunk.id}`, window.location.origin).toString()}
              />
            )}
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || uploading || !draft.name.trim() || (!draft.text.trim() && !draft.media.length)}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {chunk ? "Сохранить" : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function scopeText(c: ChunkRow, refs: Refs): string {
  if (!c.auto) return "только когда выбран в плане или задании";
  const b = c.bindings;
  const name = (list: Array<{ id: string; name: string }>, ids: string[]) => ids.map((id) => list.find((x) => x.id === id)?.name ?? `#${shortId(id)}`);
  const parts = [
    ...name(refs.topics, b.topicIds).map((n) => `тема «${n}»`),
    ...name(refs.postTypes, b.postTypeIds).map((n) => `тип «${n}»`),
    ...name(refs.audiences, b.audienceIds).map((n) => `аудитория «${n}»`),
    ...b.networks.map((n) => networkMeta(n).label),
    ...(b.formats ?? []).map((f) => CHUNK_FORMAT_LABELS[f] ?? f),
    ...name(refs.accounts, b.accountIds),
  ];
  return parts.length ? parts.join(", ") : chunkScopeLabel(c);
}

export default function ChunksPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const { data, error, loading, reload } = useGql<Data>(QUERY, { projectId }, [projectId]);
  const [dialog, setDialog] = React.useState<{ chunk: ChunkRow | null } | null>(null);
  const [deleting, setDeleting] = React.useState<ChunkRow | null>(null);
  const [showArchive, setShowArchive] = React.useState(false);
  const refs: Refs = React.useMemo(
    () => ({
      topics: data?.topics ?? [],
      postTypes: data?.postTypes ?? [],
      audiences: data?.audiences ?? [],
      accounts: (data?.accountGroups ?? []).flatMap((g) => g.accounts),
    }),
    [data],
  );
  const all = data?.chunks ?? [];
  const chunks = all.filter((c) => showArchive || c.isActive);
  const archived = all.length - all.filter((c) => c.isActive).length;

  // …/chunk/ID: the open chunk is addressable (links from task cards and from people).
  const openChunk = React.useCallback((chunk: ChunkRow) => {
    if (!chunk.isActive) setShowArchive(true);
    setDialog({ chunk });
  }, []);
  useUrlEntity("chunk", data?.chunks, dialog?.chunk?.id ?? null, openChunk);

  return (
    <V2Page
      server={props}
      section="chunks"
      title="Чанки"
      headerActions={
        <Button size="sm" onClick={() => setDialog({ chunk: null })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Чанк
        </Button>
      }
    >
      {loading && !data ? (
        <LoadingState label="Загружаем чанки…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : all.length === 0 ? (
        <EmptyState
          icon={Puzzle}
          title="Чанков пока нет"
          description="Чанки — заготовки проекта, которые агент получает с заданиями: логотипы, стикеры, ссылки на площадки, подписи, промпты, музыка, перебивки, целые шаблоны проектов. Так посты получаются одинаковыми из раза в раз."
          action={
            <Button onClick={() => setDialog({ chunk: null })}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Создать чанк
            </Button>
          }
        />
      ) : (
        <div className="space-y-2">
          {archived > 0 && (
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Switch checked={showArchive} onCheckedChange={setShowArchive} /> Показать архив ({archived})
            </label>
          )}
          <ul className="divide-y rounded-xl border bg-card">
            {chunks.map((c) => {
              const k = chunkKind(c.kind);
              const v = c.currentVersion;
              return (
                <li key={c.id} className={cn("flex items-start gap-3 p-4", !c.isActive && "opacity-60")}>
                  <k.icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => setDialog({ chunk: c })} className="text-left font-medium hover:underline">
                        {c.name}
                      </button>
                      <span className="text-xs text-muted-foreground">{k.label}</span>
                      {v && <span className="text-xs text-muted-foreground">v{v.number}</span>}
                      <span className={cn("rounded-full px-2 text-xs", c.required ? "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200" : "bg-muted text-muted-foreground")}>
                        {c.required ? "обязательно" : "по желанию"}
                      </span>
                      {!c.isActive && (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <Archive className="h-3 w-3" aria-hidden /> архив
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">Подключается: {scopeText(c, refs)}</p>
                    {v?.usage && <p className="line-clamp-1 text-sm">{v.usage}</p>}
                    {v?.text && <p className="line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">{v.text}</p>}
                    {v && v.media.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {v.media.map((m) => (
                          <FileChip key={m.id} file={m} siblings={v.media} />
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setDialog({ chunk: c })} aria-label={`Изменить чанк ${c.name}`}>
                      <Pencil className="h-4 w-4" aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-red-700 hover:text-red-700 dark:text-red-300 dark:hover:text-red-300"
                      onClick={() => setDeleting(c)}
                      aria-label={`Удалить чанк ${c.name}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ChunkDialog
        open={!!dialog}
        onOpenChange={(o) => !o && setDialog(null)}
        projectId={projectId}
        chunk={dialog?.chunk ? (all.find((c) => c.id === dialog.chunk!.id) ?? dialog.chunk) : null}
        refs={refs}
        onSaved={() => void reload()}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить чанк «${deleting?.name ?? ""}»?`}
        description={
          <p>
            Удалятся все версии. Задания, которые его уже получили, увидят только название. Файлы останутся в «Медиа». Чтобы просто перестать
            подключать, отправьте чанк в архив.
          </p>
        }
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          await gql(`mutation DeleteChunk($id: ID!) { deleteChunk(id: $id) }`, { id: deleting.id });
          toast.success("Чанк удалён");
          await reload();
        }}
      />
    </V2Page>
  );
}
