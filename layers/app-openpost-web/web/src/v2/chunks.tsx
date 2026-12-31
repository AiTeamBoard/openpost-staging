/*
 * Chunks («Чанки»): ready pieces of a project (prompts, texts, links, logos, stickers, audio, video,
 * project templates) the agent gets with its tasks. Shared shapes and widgets: the picker for plans and
 * new tasks (with a live «агент получит» preview) and the list on the task card.
 * Server: layers/app-openpost/services/chunks.ts, GraphQL graphql/v2/chunks.ts.
 */
import { shortId } from "@/v2/format";
import * as React from "react";
import { FileArchive, FileText, Image as ImageIcon, Link2, Music, Puzzle, Sparkles, Sticker, Type, Video } from "lucide-react";
import { gql, useGql } from "@/v2/g1/api";
import { cn } from "@/lib/utils";
import { routes } from "@/v2/routes";
import { useMediaViewer, type MediaViewerItem } from "@/components/v2/media/context";

export const CHUNK_KINDS = [
  { value: "prompt", label: "Промпт", hint: "Указания агенту", icon: Sparkles },
  { value: "text", label: "Текст", hint: "Вставить как есть: подпись, дисклеймер", icon: Type },
  { value: "link", label: "Ссылки", hint: "Ссылки и контакты для поста", icon: Link2 },
  { value: "logo", label: "Логотип", hint: "Наложить, не перерисовывая", icon: ImageIcon },
  { value: "image", label: "Картинка", hint: "Готовая картинка", icon: ImageIcon },
  { value: "sticker", label: "Стикер", hint: "Стикеры, значки", icon: Sticker },
  { value: "audio", label: "Аудио", hint: "Музыка, джингл, голос", icon: Music },
  { value: "video", label: "Видео", hint: "Заставка, перебивка, концовка", icon: Video },
  { value: "template", label: "Шаблон проекта", hint: "Архив zip: агент каждый раз берёт свежую копию", icon: FileArchive },
  { value: "file", label: "Файл", hint: "Любой другой файл", icon: FileText },
] as const;

export function chunkKind(kind: string | null | undefined) {
  return CHUNK_KINDS.find((k) => k.value === kind) ?? { value: kind ?? "file", label: kind ?? "—", hint: "", icon: Puzzle };
}

export interface ChunkBindingsRow {
  topicIds: string[];
  postTypeIds: string[];
  audienceIds: string[];
  accountIds: string[];
  networks: string[];
  /** post | short | video | story | video_note */
  formats: string[];
}

export interface ChunkFile {
  id: string;
  name: string;
  kind: string;
  mimeType: string;
  size: number;
  url: string;
  previewUrl?: string | null;
}

export interface ChunkVersionRow {
  id: string;
  number: number;
  text: string | null;
  usage: string | null;
  mediaIds: string[];
  media: ChunkFile[];
  note: string | null;
  createdByUserId: number | null;
  createdByWorkerId: string | null;
  createdAt: string;
}

export interface ChunkRow {
  id: string;
  projectId: string;
  name: string;
  kind: string;
  required: boolean;
  auto: boolean;
  isActive: boolean;
  bindings: ChunkBindingsRow;
  currentVersion: ChunkVersionRow | null;
  createdAt: string;
  updatedAt: string;
}

const VERSION_FIELDS = `id number text usage mediaIds media { id name kind mimeType size url previewUrl } note createdByUserId createdByWorkerId createdAt`;
export const CHUNK_VERSION_FIELDS = VERSION_FIELDS;
export const CHUNK_FIELDS = `id projectId name kind required auto isActive bindings { topicIds postTypeIds audienceIds accountIds networks formats }
  currentVersion { ${VERSION_FIELDS} } createdAt updatedAt`;

export interface TaskChunkRow {
  chunkId: string;
  versionId: string;
  version: number | null;
  latestVersion: number | null;
  name: string;
  kind: string | null;
  required: boolean;
  text: string | null;
  usage: string | null;
  media: ChunkFile[];
  forAccountIds: string[] | null;
  /** Only for variants of these formats; null = any. */
  forFormats: string[] | null;
  source: "explicit" | "auto";
  note: string | null;
  deleted: boolean;
}

export const TASK_CHUNK_FIELDS = `chunkId versionId version latestVersion name kind required text usage media { id name kind mimeType size url } forAccountIds forFormats source note deleted`;

const hasBindings = (b: ChunkBindingsRow) =>
  b.topicIds.length + b.postTypeIds.length + b.audienceIds.length + b.accountIds.length + b.networks.length + (b.formats?.length ?? 0) > 0;

/** Format names in chunk pickers (across platforms). */
export const CHUNK_FORMAT_LABELS: Record<string, string> = {
  post: "Пост",
  short: "Шортс / Reels / Клип",
  video: "Видео",
  story: "Сторис",
  video_note: "Кружок",
};
export const CHUNK_FORMATS = ["post", "short", "video", "story", "video_note"] as const;
/** «только: Кружок, Шортс / Reels / Клип» */
export function formatsText(formats: string[]): string {
  return `только: ${formats.map((f) => CHUNK_FORMAT_LABELS[f] ?? f).join(", ")}`;
}

/** «везде» / «по привязкам» / «вручную» for a chunk row. */
export function chunkScopeLabel(c: Pick<ChunkRow, "auto" | "bindings">): string {
  if (!c.auto) return "только когда выбран";
  return hasBindings(c.bindings) ? "по привязкам" : "во всех заданиях";
}

function KindIcon({ kind, className }: { kind: string | null; className?: string }) {
  const Icon = chunkKind(kind).icon;
  return <Icon className={cn("h-3.5 w-3.5 shrink-0", className)} aria-hidden />;
}

// ---- picker for plans and new tasks ------------------------------------------------------------

const LIST = `query ChunkList($projectId: ID!) { chunks(projectId: $projectId) { id name kind required auto bindings { topicIds postTypeIds audienceIds accountIds networks formats } } }`;
const PREVIEW = `query ChunkPreview($projectId: ID!, $accountIds: [ID!], $topicId: ID, $postTypeId: ID, $chunkIds: [ID!]) {
  chunkPreview(projectId: $projectId, accountIds: $accountIds, topicId: $topicId, postTypeId: $postTypeId, chunkIds: $chunkIds) { ${TASK_CHUNK_FIELDS} }
}`;

/**
 * Chunks named explicitly (`value`) + what the agent will get with these settings. Chunks with
 * auto bindings come by themselves; picking one adds it for every platform of the task.
 */
export function ChunkPicker({
  projectId,
  value,
  onChange,
  target,
  accountNames,
  note,
}: {
  projectId: string;
  value: string[];
  onChange: (ids: string[]) => void;
  /** The task the preview is for. */
  target: { accountIds: string[]; topicId: string | null; postTypeId: string | null };
  accountNames?: Record<string, string>;
  /** A line under the preview (e.g. «для прототипа»). */
  note?: React.ReactNode;
}) {
  const list = useGql<{ chunks: Array<Pick<ChunkRow, "id" | "name" | "kind" | "required" | "auto" | "bindings">> }>(LIST, { projectId }, [projectId]);
  const [preview, setPreview] = React.useState<TaskChunkRow[] | null>(null);
  const key = JSON.stringify([projectId, target.accountIds, target.topicId, target.postTypeId, value]);
  React.useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      gql<{ chunkPreview: TaskChunkRow[] }>(PREVIEW, { projectId, ...target, chunkIds: value })
        .then((d) => live && setPreview(d.chunkPreview))
        .catch(() => live && setPreview(null));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const [search, setSearch] = React.useState("");
  const [kindFilter, setKindFilter] = React.useState("");
  const [scopeFilter, setScopeFilter] = React.useState<"" | "auto" | "manual">("");
  const [requiredOnly, setRequiredOnly] = React.useState(false);
  const [inspectedId, setInspectedId] = React.useState<string | null>(null);

  const chunks = list.data?.chunks ?? [];
  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return chunks.filter((c) => {
      if (q && !c.name.toLowerCase().includes(q) && !chunkKind(c.kind).label.toLowerCase().includes(q)) return false;
      if (kindFilter && c.kind !== kindFilter) return false;
      if (scopeFilter === "auto" && !c.auto) return false;
      if (scopeFilter === "manual" && c.auto) return false;
      if (requiredOnly && !c.required) return false;
      return true;
    });
  }, [chunks, search, kindFilter, scopeFilter, requiredOnly]);

  if (list.data && chunks.length === 0) {
    return <p className="text-xs text-muted-foreground">В проекте нет чанков. Заготовки (логотипы, ссылки, шаблоны, промпты) заводятся в разделе «Чанки».</p>;
  }
  const hiddenSelectedCount = value.filter((id) => !filtered.some((c) => c.id === id)).length;
  const inspected = chunks.find((c) => c.id === inspectedId) ?? null;
  const inspectedPreview = inspected ? preview?.find((p) => p.chunkId === inspected.id) ?? null : null;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
        <input
          type="search"
          aria-label="Поиск чанков"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск чанка по названию или виду…"
          className="h-8 rounded-md border bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <select
          aria-label="Вид чанка"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
          className="h-8 rounded-md border bg-background px-2 text-xs"
        >
          <option value="">Все виды</option>
          {CHUNK_KINDS.map((k) => (
            <option key={k.value} value={k.value}>{k.label}</option>
          ))}
        </select>
        <select
          aria-label="Способ подключения чанка"
          value={scopeFilter}
          onChange={(e) => setScopeFilter(e.target.value as "" | "auto" | "manual")}
          className="h-8 rounded-md border bg-background px-2 text-xs"
        >
          <option value="">Все</option>
          <option value="auto">Авто</option>
          <option value="manual">Вручную</option>
        </select>
        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs">
          <input type="checkbox" checked={requiredOnly} onChange={(e) => setRequiredOnly(e.target.checked)} />
          Обяз.
        </label>
      </div>
      {hiddenSelectedCount > 0 && (
        <p className="text-[11px] text-amber-800 dark:text-amber-200">
          Скрыто фильтром выбранных: {hiddenSelectedCount} (отметки сохраняются).
        </p>
      )}
      <div className={cn("grid gap-2", inspected ? "md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]" : "")}>
        <div className="flex flex-wrap content-start gap-1.5" role="group" aria-label="Добавить чанки">
          {filtered.map((c) => {
            const on = value.includes(c.id);
            return (
              <div key={c.id} className="inline-flex items-center overflow-hidden rounded-full border text-xs">
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(c.id)}
                  title={c.auto ? `Подключается сам (${chunkScopeLabel(c)}). Отметить — для всех площадок задания.` : "Подключается только если выбран"}
                  className={cn(
                    "inline-flex items-center gap-1 px-2.5 py-1 transition-colors",
                    on ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                  )}
                >
                  <KindIcon kind={c.kind} />
                  {c.name}
                  {c.auto && !on && <span className="text-[10px] opacity-60">авто</span>}
                </button>
                <button
                  type="button"
                  aria-label={`Подробнее о чанке ${c.name}`}
                  title="Просмотр без изменения выбора"
                  onClick={() => setInspectedId((cur) => (cur === c.id ? null : c.id))}
                  className={cn(
                    "border-l px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-muted",
                    inspectedId === c.id && "bg-muted text-foreground",
                  )}
                >
                  ?
                </button>
              </div>
            );
          })}
          {filtered.length === 0 && <span className="text-xs text-muted-foreground">По фильтрам чанки не найдены.</span>}
        </div>
        {inspected && (
          <div className="space-y-1 rounded-md border bg-card p-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-medium">
              <KindIcon kind={inspected.kind} className="text-muted-foreground" />
              <span>{inspected.name}</span>
              <span className="ml-auto text-muted-foreground">{chunkKind(inspected.kind).label}</span>
            </div>
            <p className="text-muted-foreground">
              {inspected.required ? "Обязательный" : "По желанию"} · {chunkScopeLabel(inspected)}
              {inspectedPreview ? ` · v${inspectedPreview.version}` : ""}
            </p>
            {inspectedPreview?.usage && <p className="whitespace-pre-wrap">{inspectedPreview.usage}</p>}
            {inspectedPreview?.text && <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">{inspectedPreview.text}</p>}
            {!inspectedPreview && <p className="text-muted-foreground">Просмотр не меняет галочку выбора.</p>}
          </div>
        )}
      </div>
      {preview && (
        <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs">
          <div className="mb-1 font-medium">Агент получит{preview.length ? ` (${preview.length})` : ": ничего"}</div>
          {preview.length > 0 && (
            <ul className="space-y-0.5">
              {preview.map((c) => (
                <li key={c.chunkId} className="flex flex-wrap items-center gap-1.5">
                  <KindIcon kind={c.kind} className="text-muted-foreground" />
                  <span>{c.name}</span>
                  <span className="text-muted-foreground">v{c.version}</span>
                  <span className={c.required ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>
                    {c.required ? "обязательно" : "по желанию"}
                  </span>
                  {c.forAccountIds && (
                    <span className="text-muted-foreground">· для {c.forAccountIds.map((id) => accountNames?.[id] ?? `#${shortId(id)}`).join(", ")}</span>
                  )}
                  {c.forFormats && <span className="text-muted-foreground">· {formatsText(c.forFormats)}</span>}
                </li>
              ))}
            </ul>
          )}
          {note && <p className="mt-1 text-muted-foreground">{note}</p>}
        </div>
      )}
    </div>
  );
}

// ---- task card ------------------------------------------------------------------------------------

function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

/** The chunks a task pinned, as the agent gets them. */
export function TaskChunkList({ projectId, chunks, accounts }: { projectId: string; chunks: TaskChunkRow[]; accounts: Array<{ id: string; name: string }> }) {
  const names = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  const viewer = useMediaViewer();
  return (
    <ul className="space-y-2">
      {chunks.map((c) => (
        <li key={c.chunkId} className="rounded-md border px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <KindIcon kind={c.kind} className="text-muted-foreground" />
            <a href={`${routes.chunks(projectId)}/chunk/${c.chunkId}`} className="font-medium hover:underline">
              {c.name}
            </a>
            <span className="text-xs text-muted-foreground">{chunkKind(c.kind).label}</span>
            {c.version != null && <span className="text-xs text-muted-foreground">v{c.version}</span>}
            {c.latestVersion != null && c.version != null && c.latestVersion > c.version && (
              <span className="text-xs text-muted-foreground">(сейчас v{c.latestVersion}; задание осталось на v{c.version})</span>
            )}
            <span className={cn("text-xs", c.required ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
              {c.required ? "обязательно" : "по желанию"}
            </span>
            {c.forAccountIds && <span className="text-xs text-muted-foreground">· для {c.forAccountIds.map((id) => names[id] ?? `#${shortId(id)}`).join(", ")}</span>}
            {c.forFormats && <span className="text-xs text-muted-foreground">· {formatsText(c.forFormats)}</span>}
            {c.deleted && <span className="text-xs text-red-700 dark:text-red-300">удалён</span>}
          </div>
          {c.note && (
            <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
              <span className="font-medium">Что сделать:</span> {c.note}
            </p>
          )}
          {c.usage && <p className="mt-1 text-xs"><span className="text-muted-foreground">Как использовать:</span> {c.usage}</p>}
          {c.text && <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">{c.text}</p>}
          {c.media.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {c.media.map((m) => {
                const viewable = m.kind === "image" || m.kind === "video";
                if (viewable && viewer) {
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        const list: MediaViewerItem[] = c.media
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
                      }}
                      className="inline-flex cursor-zoom-in items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {m.kind === "image" ? <img src={m.url} alt="" className="h-6 w-6 rounded object-cover" loading="lazy" /> : <Video className="h-3.5 w-3.5" aria-hidden />}
                      <span className="max-w-[12rem] truncate">{m.name}</span>
                      <span className="text-muted-foreground">{fileSize(m.size)}</span>
                    </button>
                  );
                }
                return (
                  <a
                    key={m.id}
                    href={m.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-xs hover:bg-muted"
                  >
                    {m.kind === "image" ? <img src={m.url} alt="" className="h-6 w-6 rounded object-cover" loading="lazy" /> : <FileText className="h-3.5 w-3.5" aria-hidden />}
                    <span className="max-w-[12rem] truncate">{m.name}</span>
                    <span className="text-muted-foreground">{fileSize(m.size)}</span>
                  </a>
                );
              })}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

// ---- «На доработку»: attach a chunk and say what to do with it ----------------------------------

export interface ChunkRequestDraft {
  chunkId: string;
  note: string;
}

export const NOTE_PLACEHOLDER: Record<string, string> = {
  logo: "Поставь логотип в правый верхний угол на обложке",
  sticker: "Добавь стикер рядом с ценой",
  video: "Вставь перебивку в конец ролика",
  audio: "Положи этот трек фоном, тише голоса",
  link: "Добавь ссылки в конец поста",
  text: "Вставь подпись в конце",
  template: "Пересобери ролик по этому шаблону",
  prompt: "Перепиши текст по этим правилам",
};

/** A list of chunks to send with the change request, each with what to do with it. */
export function ChunkRequestEditor({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: ChunkRequestDraft[];
  onChange: (v: ChunkRequestDraft[]) => void;
}) {
  const list = useGql<{ chunks: Array<Pick<ChunkRow, "id" | "name" | "kind">> }>(
    `query ChunkRequestList($projectId: ID!) { chunks(projectId: $projectId) { id name kind } }`,
    { projectId },
    [projectId],
  );
  const chunks = list.data?.chunks ?? [];
  if (list.data && !chunks.length) return null;
  const free = chunks.filter((c) => !value.some((v) => v.chunkId === c.id));
  const byId = new Map(chunks.map((c) => [c.id, c]));
  return (
    <div className="grid gap-2">
      <div className="text-sm font-medium">Чанки</div>
      {value.map((v) => {
        const c = byId.get(v.chunkId);
        return (
          <div key={v.chunkId} className="grid gap-1 rounded-md border p-2">
            <div className="flex items-center gap-1.5 text-sm">
              <KindIcon kind={c?.kind ?? null} className="text-muted-foreground" />
              <span className="font-medium">{c?.name ?? `#${shortId(v.chunkId)}`}</span>
              <span className="text-xs text-muted-foreground">{chunkKind(c?.kind).label}</span>
              <button
                type="button"
                className="ml-auto text-xs text-muted-foreground hover:text-foreground"
                onClick={() => onChange(value.filter((x) => x.chunkId !== v.chunkId))}
                aria-label={`Убрать чанк ${c?.name ?? v.chunkId}`}
              >
                убрать
              </button>
            </div>
            <textarea
              rows={2}
              value={v.note}
              aria-label={`Что сделать с чанком ${c?.name ?? v.chunkId}`}
              placeholder={NOTE_PLACEHOLDER[c?.kind ?? ""] ?? "Что с ним сделать"}
              onChange={(e) => onChange(value.map((x) => (x.chunkId === v.chunkId ? { ...x, note: e.target.value } : x)))}
              className="w-full rounded-md border bg-background px-2 py-1.5 text-sm"
            />
          </div>
        );
      })}
      {free.length > 0 && (
        <select
          aria-label="Добавить чанк"
          value=""
          onChange={(e) => e.target.value && onChange([...value, { chunkId: e.target.value, note: "" }])}
          className="h-9 rounded-md border bg-background px-2 text-sm"
        >
          <option value="">+ Добавить чанк (логотип, перебивку, ссылки…)</option>
          {free.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {chunkKind(c.kind).label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/** Drafts → the mutation input (blank notes dropped). */
export function chunkRequestsInput(drafts: ChunkRequestDraft[]) {
  return drafts.map((d) => ({ chunkId: d.chunkId, note: d.note.trim() || null }));
}
