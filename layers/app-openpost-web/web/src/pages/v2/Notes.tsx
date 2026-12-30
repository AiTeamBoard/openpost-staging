// «Заметки»: the project's notes folder — ChatGPT's plans and thoughts (chatgpt/…), agents' and people's notes.
// Route /project/:projectId/notes?path=<file>&version=<n> — the open note and version are in the address.
import * as React from "react";
import { FileText, History, ListPlus, Loader2, NotebookPen, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { ShareButton } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { setUrlParams } from "@/v2/url";
import { formatShortDateTime } from "@/v2/format";
import { gql, useGql } from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, Field, FormError, LoadingState } from "@/v2/g1/ui";
import { formatBytes } from "@/v2/g3/api";

interface NoteRow {
  id: string;
  path: string;
  version: number;
  size: number;
  updatedAt: string;
}

interface NoteVersion {
  number: number;
  size: number;
  mode: string;
  author: { workerId: string | null; userId: number | null; name: string | null };
  createdAt: string;
}

interface NoteDetail extends NoteRow {
  content: string;
  shownVersion: NoteVersion;
  versions: NoteVersion[];
}

const LIST = `query Notes($projectId: ID!) { projectNotes(projectId: $projectId) { id path version size updatedAt } }`;
const VERSION_FIELDS = `number size mode author { workerId userId name } createdAt`;
const ONE = `query Note($projectId: ID!, $path: String!, $version: Int) {
  projectNote(projectId: $projectId, path: $path, version: $version) {
    id path version size updatedAt content shownVersion { ${VERSION_FIELDS} } versions { ${VERSION_FIELDS} }
  }
}`;

const MODE_LABELS: Record<string, string> = { create: "создана", replace: "переписана", append: "дополнена", restore: "возвращена" };
/** How much of a note goes into a new task's brief (the rest is behind the link). */
const BRIEF_LIMIT = 1500;

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const fileOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function authorText(v: NoteVersion): string {
  if (v.author.name) return v.author.name;
  if (v.author.userId != null) return "человек";
  return "агент";
}

function NoteView({
  projectId,
  path,
  version,
  onVersion,
  onChanged,
  onDeleted,
}: {
  projectId: string;
  path: string;
  version: number | null;
  onVersion: (v: number | null) => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const { data, error, loading, reload } = useGql<{ projectNote: NoteDetail | null }>(ONE, { projectId, path, version }, [projectId, path, version]);
  const [editing, setEditing] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<unknown>(null);
  const [deleting, setDeleting] = React.useState(false);
  const note = data?.projectNote ?? null;
  const isOld = !!note && note.shownVersion.number !== note.version;

  React.useEffect(() => {
    setEditing(null);
    setSaveError(null);
  }, [path]);

  if (loading && !data) return <LoadingState label="Открываем заметку…" />;
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!note) return <EmptyState icon={FileText} title="Такой заметки нет" description={`«${path}» удалена или ещё не создана.`} />;

  const save = async () => {
    if (editing === null) return;
    setSaving(true);
    setSaveError(null);
    try {
      await gql(
        `mutation WriteNote($projectId: ID!, $path: String!, $content: String!, $expectedVersion: Int) {
          writeProjectNote(projectId: $projectId, path: $path, content: $content, mode: "replace", expectedVersion: $expectedVersion) { id version }
        }`,
        { projectId, path, content: editing, expectedVersion: note.version },
      );
      toast.success("Сохранено — новая версия");
      setEditing(null);
      onVersion(null);
      await reload();
      onChanged();
    } catch (e) {
      setSaveError(e);
    } finally {
      setSaving(false);
    }
  };

  const restore = async () => {
    await gql(
      `mutation RestoreNote($projectId: ID!, $path: String!, $version: Int!) { restoreProjectNote(projectId: $projectId, path: $path, version: $version) { id version } }`,
      { projectId, path, version: note.shownVersion.number },
    );
    toast.success(`Версия ${note.shownVersion.number} снова текущая`);
    onVersion(null);
    await reload();
    onChanged();
  };

  // Readable in the brief (Cyrillic as is), still a working address: only spaces are encoded.
  const link =
    typeof window !== "undefined"
      ? `${window.location.origin}${routes.notes(projectId)}?path=${note.path.replaceAll(" ", "%20")}${isOld ? `&version=${note.shownVersion.number}` : ""}`
      : "";
  const brief =
    `По заметке «${note.path}» (версия ${note.shownVersion.number}): ${link}\n\n` +
    (note.content.length > BRIEF_LIMIT ? `${note.content.slice(0, BRIEF_LIMIT)}…` : note.content);
  const taskHref = `${routes.newTask(projectId)}?${new URLSearchParams({ title: fileOf(note.path).replace(/\.(md|txt)$/i, ""), instructions: brief })}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="break-all text-lg font-semibold">{note.path}</h2>
          <p className="text-xs text-muted-foreground">
            Версия {note.shownVersion.number}
            {isOld ? ` из ${note.version}` : ""} · {MODE_LABELS[note.shownVersion.mode] ?? note.shownVersion.mode} ·{" "}
            {authorText(note.shownVersion)} · {formatShortDateTime(note.shownVersion.createdAt)} · {formatBytes(note.shownVersion.size)}
          </p>
        </div>
        {editing === null && (
          <div className="flex flex-wrap gap-1.5">
            {isOld ? (
              <Button size="sm" variant="outline" onClick={() => void restore().catch((e) => toast.error(String((e as Error).message ?? e)))}>
                <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden /> Вернуть эту версию
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setEditing(note.content)}>
                <Pencil className="mr-1.5 h-4 w-4" aria-hidden /> Изменить
              </Button>
            )}
            <Button size="sm" variant="outline" asChild>
              <a href={taskHref}>
                <ListPlus className="mr-1.5 h-4 w-4" aria-hidden /> Сделать заданием
              </a>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-red-700 hover:text-red-700 dark:text-red-300 dark:hover:text-red-300"
              onClick={() => setDeleting(true)}
              aria-label={`Удалить заметку ${note.path}`}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        )}
      </div>

      <p className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
        Заметка — мнение, а не задание: агенты её не выполняют. Чтобы сделать что-то по ней, поставьте задание.
      </p>

      {editing !== null ? (
        <div className="space-y-2">
          <Field label="Текст" htmlFor="note-text" hint="Сохранится как новая версия; прежние останутся в истории.">
            <Textarea id="note-text" value={editing} onChange={(e) => setEditing(e.target.value)} rows={18} className="font-mono text-sm" />
          </Field>
          <FormError error={saveError} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Сохранить
            </Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(null)} disabled={saving}>
              Отмена
            </Button>
          </div>
        </div>
      ) : (
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-4 font-sans text-sm">{note.content}</pre>
      )}

      <section aria-label="Версии" className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <History className="h-4 w-4" aria-hidden /> Версии
        </h3>
        <ul className="divide-y rounded-lg border text-sm">
          {note.versions.map((v) => {
            const shown = v.number === note.shownVersion.number;
            return (
              <li key={v.number}>
                <button
                  type="button"
                  onClick={() => onVersion(v.number === note.version ? null : v.number)}
                  aria-current={shown ? "true" : undefined}
                  className={cn("flex w-full flex-wrap items-center gap-x-2 px-3 py-1.5 text-left hover:bg-muted", shown && "bg-muted font-medium")}
                >
                  <span>v{v.number}</span>
                  <span className="text-muted-foreground">{MODE_LABELS[v.mode] ?? v.mode}</span>
                  <span className="text-muted-foreground">{authorText(v)}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {formatShortDateTime(v.createdAt)} · {formatBytes(v.size)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Удалить заметку «${note.path}»?`}
        description={<p>Удалятся все её версии. Вернуть будет нельзя.</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          await gql(`mutation DeleteNote($projectId: ID!, $path: String!) { deleteProjectNote(projectId: $projectId, path: $path) }`, { projectId, path });
          toast.success("Заметка удалена");
          onDeleted();
        }}
      />
    </div>
  );
}

function NewNote({ projectId, onCreated }: { projectId: string; onCreated: (path: string) => void }) {
  const [path, setPath] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const name = /\.(md|txt)$/i.test(path.trim()) ? path.trim() : `${path.trim()}.md`;
      const res = await gql<{ writeProjectNote: { path: string } }>(
        `mutation CreateNote($projectId: ID!, $path: String!) { writeProjectNote(projectId: $projectId, path: $path, content: "", mode: "create") { path } }`,
        { projectId, path: name },
      );
      setPath("");
      onCreated(res.writeProjectNote.path);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void create(e)} className="space-y-1.5">
      <div className="flex gap-1.5">
        <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="планы/январь.md" aria-label="Путь новой заметки" className="h-8 text-sm" />
        <Button type="submit" size="sm" disabled={busy || !path.trim()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Создать"}
        </Button>
      </div>
      <FormError error={error} />
    </form>
  );
}

export default function NotesPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const { data, error, loading, reload } = useGql<{ projectNotes: NoteRow[] }>(LIST, { projectId }, [projectId]);
  const [path, setPath] = React.useState<string | null>(str(props.query.path));
  const [version, setVersion] = React.useState<number | null>(Number(props.query.version) > 0 ? Number(props.query.version) : null);
  const notes = data?.projectNotes ?? [];

  // The open note and version stay in the address, so a copied link opens the same text.
  React.useEffect(() => setUrlParams({ path, version }), [path, version]);
  React.useEffect(() => {
    if (!path && notes.length) setPath(notes[0]!.path);
  }, [path, notes]);

  const folders = React.useMemo(() => {
    const groups = new Map<string, NoteRow[]>();
    for (const note of notes) groups.set(folderOf(note.path), [...(groups.get(folderOf(note.path)) ?? []), note]);
    return [...groups.entries()];
  }, [notes]);

  const open = (next: string) => {
    setPath(next);
    setVersion(null);
  };

  return (
    <V2Page server={props} section="notes" title="Заметки" headerActions={<ShareButton title="Заметки" />}>
      {loading && !data ? (
        <LoadingState label="Загружаем заметки…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : notes.length === 0 ? (
        <div className="space-y-4">
          <EmptyState
            icon={NotebookPen}
            title="Заметок пока нет"
            description="Здесь ChatGPT записывает свои планы и мысли по проекту (папка chatgpt/), а агенты и вы — свои. У каждой заметки есть версии. Заметка ничего не меняет в проекте: чтобы сделать что-то по ней, поставьте задание."
          />
          <div className="mx-auto max-w-md">
            <NewNote projectId={projectId} onCreated={(p) => void reload().then(() => open(p))} />
          </div>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(14rem,18rem)_1fr]">
          <nav aria-label="Файлы заметок" className="space-y-3">
            <NewNote projectId={projectId} onCreated={(p) => void reload().then(() => open(p))} />
            {folders.map(([folder, items]) => (
              <div key={folder || "/"} className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">{folder ? `${folder}/` : "Без папки"}</div>
                <ul className="space-y-0.5">
                  {items.map((note) => (
                    <li key={note.id}>
                      <button
                        type="button"
                        onClick={() => open(note.path)}
                        aria-current={note.path === path ? "page" : undefined}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
                          note.path === path && "bg-muted font-medium",
                        )}
                      >
                        <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{fileOf(note.path)}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">v{note.version}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div className="min-w-0">
            {path && (
              <NoteView
                key={path}
                projectId={projectId}
                path={path}
                version={version}
                onVersion={setVersion}
                onChanged={() => void reload()}
                onDeleted={() => {
                  setPath(null);
                  setVersion(null);
                  void reload();
                }}
              />
            )}
          </div>
        </div>
      )}
    </V2Page>
  );
}
