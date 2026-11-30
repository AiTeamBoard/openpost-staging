/*
 * «Пост вручную» (UI-v2 §8, сценарий 9): createPublication, then the regular editor. One text for
 * all chosen platforms; each platform can be adjusted in its own tab afterwards.
 */
import * as React from "react";
import { Loader2, Save, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LimitWarnings, NetworkBadge, PostPreviewPanel } from "@/components/v2";
import { navigate } from "@/lib/navigation";
import { CATEGORY_LABELS, checkLimits } from "@/v2/networks";
import { routes } from "@/v2/routes";
import { ACCOUNT_CATEGORIES, type AccountCategory, type PreviewMode } from "@/v2/types";
import type { V2ServerProps } from "@/v2/V2Page";
import { errorMessage, fetchProjectRefs, fromLocalInput, mutations, type GAccount, type GMedia, type GTopic } from "./api";
import { ContentEditor, type DraftContent } from "./ContentEditor";
import { G2Page } from "./G2Page";
import { EmptyState, ErrorState, LoadingState, NativeSelect, Segmented, previewAccount, previewMediaList } from "./ui";

export function NewPublicationPage({ server }: { server: V2ServerProps }) {
  return (
    <G2Page server={server} section="content" title="Новый пост вручную">
      {server.projectId ? <NewPublication projectId={server.projectId} /> : <ErrorState message="Проект не найден" />}
    </G2Page>
  );
}

function NewPublication({ projectId }: { projectId: number }) {
  const [accounts, setAccounts] = React.useState<GAccount[] | null>(null);
  const [topics, setTopics] = React.useState<GTopic[]>([]);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [topicId, setTopicId] = React.useState<number | null>(null);
  const [scheduledAt, setScheduledAt] = React.useState("");
  const [selected, setSelected] = React.useState<number[]>([]);
  const [draft, setDraft] = React.useState<DraftContent>({ title: "", content: "", mediaIds: [] });
  const [mediaById, setMediaById] = React.useState<Record<number, GMedia>>({});
  const [previewId, setPreviewId] = React.useState<number | null>(null);
  const [mode, setMode] = React.useState<PreviewMode>("mobile");
  const [busy, setBusy] = React.useState<"draft" | "submit" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [touched, setTouched] = React.useState(false);

  const load = React.useCallback(() => {
    setLoadError(null);
    fetchProjectRefs(projectId)
      .then((r) => {
        setAccounts(r.accounts.filter((a) => a.isActive));
        setTopics(r.topics);
      })
      .catch((e) => setLoadError(errorMessage(e)));
  }, [projectId]);
  React.useEffect(load, [load]);

  if (loadError) return <ErrorState message={loadError} onRetry={load} />;
  if (!accounts) return <LoadingState />;
  if (accounts.length === 0) {
    return (
      <EmptyState title="В проекте нет активных площадок">
        <a href={routes.accounts(projectId)} className="text-sky-700 dark:text-sky-300 hover:underline">
          Добавьте площадку
        </a>
        , чтобы создать пост.
      </EmptyState>
    );
  }

  const chosen = accounts.filter((a) => selected.includes(a.id));
  const previewAcc = chosen.find((a) => a.id === previewId) ?? chosen[0] ?? null;
  const media = previewMediaList(draft.mediaIds, mediaById);
  const allIssues = chosen.flatMap((a) => checkLimits(a.socialNetwork, { content: draft.content, title: draft.title, media }));
  const issues = allIssues.filter((i, idx) => allIssues.findIndex((j) => j.message === i.message) === idx).map((i, idx) => ({ ...i, code: `${i.code}-${idx}` as typeof i.code }));
  const nameMissing = !name.trim();
  const noAccounts = selected.length === 0;

  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const create = async (submit: boolean) => {
    setTouched(true);
    if (nameMissing || noAccounts) return;
    setBusy(submit ? "submit" : "draft");
    setError(null);
    try {
      const pub = await mutations.createPublication({
        projectId,
        name: name.trim(),
        topicId,
        scheduledAt: fromLocalInput(scheduledAt),
        submit,
        variants: chosen.map((a) => ({
          accountId: a.id,
          content: draft.content,
          title: draft.title.trim() ? draft.title : null,
          mediaIds: draft.mediaIds,
        })),
      });
      navigate(routes.publication(projectId, pub.id, pub.variants[0]?.id));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };

  const grouped = ACCOUNT_CATEGORIES.map((c) => ({ category: c as AccountCategory, list: accounts.filter((a) => a.category === c) })).filter((g) => g.list.length);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void create(true);
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="new-pub-name">Название публикации</Label>
          <Input
            id="new-pub-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Например: Анонс летнего меню"
            aria-invalid={touched && nameMissing}
          />
          {touched && nameMissing && <p className="text-xs text-red-700 dark:text-red-300">Укажите название — так публикацию будет проще найти.</p>}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="new-pub-topic">Тема (необязательно)</Label>
            <NativeSelect id="new-pub-topic" value={topicId ?? ""} onChange={(e) => setTopicId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Без темы</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="new-pub-when">Когда опубликовать</Label>
            <Input id="new-pub-when" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
            <p className="text-xs text-muted-foreground">Пусто — сразу после утверждения.</p>
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Площадки</legend>
          {grouped.map((g) => (
            <div key={g.category} className="space-y-1">
              <div className="text-xs text-muted-foreground">{CATEGORY_LABELS[g.category]}</div>
              <div className="flex flex-wrap gap-1.5">
                {g.list.map((a) => (
                  <button key={a.id} type="button" aria-pressed={selected.includes(a.id)} onClick={() => toggle(a.id)} className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <NetworkBadge network={a.socialNetwork} label={a.name} selected={selected.includes(a.id)} className={cn(!selected.includes(a.id) && "opacity-70")} />
                  </button>
                ))}
              </div>
            </div>
          ))}
          {touched && noAccounts && <p className="text-xs text-red-700 dark:text-red-300">Выберите хотя бы одну площадку.</p>}
        </fieldset>

        <ContentEditor
          idPrefix="new-pub"
          projectId={projectId}
          network={previewAcc?.socialNetwork ?? "other"}
          showWarnings={chosen.length === 1}
          value={draft}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          mediaById={mediaById}
          onKnownMedia={(list) => setMediaById((m) => ({ ...m, ...Object.fromEntries(list.map((x) => [x.id, x])) }))}
        />
        {chosen.length > 1 && issues.length > 0 && (
          <div className="space-y-1">
            <div className="text-xs font-medium text-muted-foreground">По всем выбранным площадкам</div>
            <LimitWarnings issues={issues} />
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" disabled={!!busy} onClick={() => void create(false)}>
            {busy === "draft" ? <Loader2 className="animate-spin" aria-hidden /> : <Save aria-hidden />}
            Сохранить черновик
          </Button>
          <Button type="submit" disabled={!!busy}>
            {busy === "submit" ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
            Отправить на согласование
          </Button>
        </div>
        <p className="text-right text-xs text-muted-foreground">Утвердить можно будет в редакторе — отдельно по каждой площадке.</p>
      </form>

      <div className="space-y-3 rounded-xl bg-muted/30 p-4 lg:sticky lg:top-0 lg:self-start">
        {chosen.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">Выберите площадки, чтобы увидеть предпросмотр.</p>
        ) : (
          <>
            {chosen.length > 1 && (
              <div className="flex justify-center">
                <Segmented
                  label="Предпросмотр площадки"
                  value={String(previewAcc?.id ?? "")}
                  onChange={(v) => setPreviewId(Number(v))}
                  items={chosen.map((a) => ({ value: String(a.id), label: a.name }))}
                />
              </div>
            )}
            {previewAcc && (
              <PostPreviewPanel
                network={previewAcc.socialNetwork}
                content={draft.content}
                title={draft.title}
                media={media}
                account={previewAccount(previewAcc, previewAcc.name)}
                date={fromLocalInput(scheduledAt)}
                mode={mode}
                onModeChange={setMode}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
