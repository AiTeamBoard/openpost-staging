// Screen 15 «Темы» (UI-v2 §15). Agent G1.
import { useUrlEntity } from "@/v2/url";
import * as React from "react";
import { Loader2, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { ShareButton } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { blankToNull, formatLabel, gql, readError, TOPIC_FIELDS, useGql, type TopicRow } from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, Field, FormatPicker, FormError, LoadingState } from "@/v2/g1/ui";

const QUERY = `query G1Topics($projectId: ID!) { topics(projectId: $projectId) { ${TOPIC_FIELDS} } }`;

const PALETTE = ["#2563EB", "#0EA5E9", "#14B8A6", "#22C55E", "#EAB308", "#F97316", "#EF4444", "#EC4899", "#8B5CF6", "#64748B"];

interface TopicDraft {
  name: string;
  color: string;
  prompt: string;
  expectedOutput: string;
  formats: string[];
}

function draftFrom(t: TopicRow | null, index: number): TopicDraft {
  return {
    name: t?.name ?? "",
    color: t?.color ?? PALETTE[index % PALETTE.length],
    prompt: t?.prompt ?? "",
    expectedOutput: t?.expectedOutput ?? "",
    formats: t?.formats ?? ["text"],
  };
}

function TopicDialog({
  open,
  onOpenChange,
  projectId,
  topic,
  nextIndex,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  topic: TopicRow | null;
  nextIndex: number;
  onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<TopicDraft>(() => draftFrom(topic, nextIndex));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  React.useEffect(() => {
    if (!open) return;
    setDraft(draftFrom(topic, nextIndex));
    setError(null);
    // By id: a live refetch hands in a new `topic` (and maybe nextIndex) and must not wipe the open form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, topic?.id]);
  const set = <K extends keyof TopicDraft>(k: K, v: TopicDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const badField = error ? readError(error).field : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const input = {
      name: draft.name.trim(),
      color: draft.color,
      prompt: blankToNull(draft.prompt),
      expectedOutput: blankToNull(draft.expectedOutput),
      formats: draft.formats,
    };
    try {
      if (topic) {
        await gql(`mutation G1UpdateTopic($id: ID!, $input: TopicInput!) { updateTopic(id: $id, input: $input) { id } }`, { id: topic.id, input });
      } else {
        await gql(`mutation G1CreateTopic($projectId: ID!, $input: TopicInput!) { createTopic(projectId: $projectId, input: $input) { id } }`, { projectId, input });
      }
      toast.success(topic ? "Тема сохранена" : "Тема создана");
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{topic ? "Тема" : "Новая тема"}</DialogTitle>
            <DialogDescription>Тема подставляет агенту промпт и ожидаемый результат в задания и контент-планы.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <Field label="Название" htmlFor="topic-name">
              <Input id="topic-name" value={draft.name} onChange={(e) => set("name", e.target.value)} required placeholder="Анонс акции" aria-invalid={badField === "name" || undefined} />
            </Field>
            <Field label="Цвет" htmlFor="topic-color">
              <div className="flex items-center gap-1.5">
                <input
                  id="topic-color"
                  type="color"
                  value={draft.color}
                  onChange={(e) => set("color", e.target.value)}
                  className="h-10 w-12 cursor-pointer rounded-md border bg-background p-1"
                />
                <div className="hidden gap-1 sm:flex" role="group" aria-label="Готовые цвета">
                  {PALETTE.slice(0, 6).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => set("color", c)}
                      aria-label={`Цвет ${c}`}
                      aria-pressed={draft.color.toLowerCase() === c.toLowerCase()}
                      className="h-6 w-6 rounded-full border-2 border-white ring-1 ring-border aria-pressed:ring-2 aria-pressed:ring-foreground"
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </Field>
          </div>
          <Field label="Промпт" htmlFor="topic-prompt" hint="Что и как писать в рамках темы: структура, акценты, призыв к действию.">
            <Textarea id="topic-prompt" rows={5} value={draft.prompt} onChange={(e) => set("prompt", e.target.value)} placeholder="Расскажи об акции: что, для кого, сроки, условия. Закончи призывом забронировать стол." />
          </Field>
          <Field label="Ожидаемый результат" htmlFor="topic-output" hint="Каким должен быть готовый пост: длина, медиа, заголовок.">
            <Textarea id="topic-output" rows={3} value={draft.expectedOutput} onChange={(e) => set("expectedOutput", e.target.value)} placeholder="Пост до 800 знаков, 1–3 фото блюд" />
          </Field>
          <Field label="Форматы">
            <FormatPicker idPrefix="topic-format" value={draft.formats} onChange={(v) => set("formats", v)} />
          </Field>
          <FormError error={error} />
          <DialogFooter>
            {topic && (
              <ShareButton
                className="mr-auto"
                title={topic.name}
                url={() => new URL(`/project/${projectId}/topics/topic/${topic.id}`, window.location.origin).toString()}
              />
            )}
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !draft.name.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {topic ? "Сохранить" : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function TopicsPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const { data, error, loading, reload } = useGql<{ topics: TopicRow[] }>(QUERY, { projectId }, [projectId]);
  const [dialog, setDialog] = React.useState<{ topic: TopicRow | null } | null>(null);
  const [deleting, setDeleting] = React.useState<TopicRow | null>(null);
  const topics = data?.topics ?? [];
  const openTopic = React.useCallback((topic: TopicRow) => setDialog({ topic }), []);
  useUrlEntity("topic", data?.topics, dialog?.topic?.id ?? null, openTopic);

  return (
    <V2Page
      server={props}
      section="topics"
      title="Темы"
      headerActions={
        <Button size="sm" onClick={() => setDialog({ topic: null })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Тема
        </Button>
      }
    >
      {loading && !data ? (
        <LoadingState label="Загружаем темы…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : topics.length === 0 ? (
        <EmptyState
          icon={Tags}
          title="Тем пока нет"
          description="Темы — повторяющиеся рубрики: «Анонс акции», «Экспертная статья», «Новое блюдо». У каждой свой промпт и ожидаемый результат."
          action={
            <Button onClick={() => setDialog({ topic: null })}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Создать тему
            </Button>
          }
        />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {topics.map((t) => (
            <li key={t.id} className="flex items-start gap-3 p-4">
              <span aria-hidden className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: t.color ?? "#94A3B8" }} />
              <div className="min-w-0 flex-1 space-y-1">
                <button type="button" onClick={() => setDialog({ topic: t })} className="text-left font-medium hover:underline focus-visible:outline-none focus-visible:underline">
                  {t.name}
                </button>
                {t.prompt ? <p className="line-clamp-2 text-sm text-muted-foreground">{t.prompt}</p> : <p className="text-sm italic text-muted-foreground">Без промпта</p>}
                {t.expectedOutput && (
                  <p className="line-clamp-1 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/70">Результат:</span> {t.expectedOutput}
                  </p>
                )}
                {t.formats.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {t.formats.map((f) => (
                      <span key={f} className="rounded-full border bg-muted/50 px-2 py-0.5 text-[11px]">
                        {formatLabel(f)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setDialog({ topic: t })} aria-label={`Изменить тему ${t.name}`}>
                  <Pencil className="h-4 w-4" aria-hidden />
                </Button>
                <Button variant="ghost" size="icon" className="h-8 w-8 text-red-700 dark:text-red-300 hover:text-red-700 dark:hover:text-red-300" onClick={() => setDeleting(t)} aria-label={`Удалить тему ${t.name}`}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <TopicDialog
        open={!!dialog}
        onOpenChange={(o) => !o && setDialog(null)}
        projectId={projectId}
        topic={dialog?.topic ?? null}
        nextIndex={topics.length}
        onSaved={() => void reload()}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить тему «${deleting?.name ?? ""}»?`}
        description={<p>Это действие нельзя отменить. Проверьте, что тема не используется в контент-планах.</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          await gql(`mutation G1DeleteTopic($id: ID!) { deleteTopic(id: $id) }`, { id: deleting.id });
          toast.success("Тема удалена");
          await reload();
        }}
      />
    </V2Page>
  );
}
