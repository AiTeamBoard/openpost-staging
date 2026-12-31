// Screen 16 «Настройки проекта» (UI-v2 §16). Agent G1.
import * as React from "react";
import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { navigate } from "@/lib/navigation";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { formatLongDateTime } from "@/v2/format";
import { blankToNull, gql, PROJECT_FIELDS, readError, useGql, type ProjectRow } from "@/v2/g1/api";
import { AGENT_PROMPT_HINT } from "@/v2/g1/ProjectDialog";
import { ConfirmDialog, ErrorState, Field, FormError, LoadingState, TimezoneInput } from "@/v2/g1/ui";
import { G1_ROUTES } from "@/v2/g1/routes";

const QUERY = `query G1ProjectSettings($id: ID!) { project(id: $id) { ${PROJECT_FIELDS} } }`;

interface Draft {
  name: string;
  description: string;
  agentPrompt: string;
  timezone: string;
  chats: string;
  statsEnabled: boolean;
  statsTime: string;
  statsIncludeAccounts: boolean;
  statsAccountFrequency: string;
}

function draftFrom(p: ProjectRow): Draft {
  return {
    name: p.name,
    description: p.description ?? "",
    agentPrompt: p.agentPrompt ?? "",
    timezone: p.timezone,
    chats: (p.notifyTelegramChatIds ?? []).join(", "),
    statsEnabled: p.statsSchedule.enabled,
    statsTime: p.statsSchedule.time,
    statsIncludeAccounts: p.statsSchedule.includeAccounts ?? true,
    statsAccountFrequency: p.statsSchedule.accountFrequency || "daily",
  };
}

function parseChats(value: string): string[] {
  return value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

function SettingsForm({ project, onSaved }: { project: ProjectRow; onSaved: (p: ProjectRow) => void }) {
  const [draft, setDraft] = React.useState<Draft>(() => draftFrom(project));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const badField = error ? readError(error).field : null;

  const initial = draftFrom(project);
  const dirty = (Object.keys(initial) as Array<keyof Draft>).some((k) => initial[k] !== draft[k]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await gql<{ updateProject: ProjectRow }>(
        `mutation G1SaveProjectSettings($id: ID!, $input: ProjectInput!) { updateProject(id: $id, input: $input) { ${PROJECT_FIELDS} } }`,
        {
          id: project.id,
          input: {
            name: draft.name.trim(),
            description: blankToNull(draft.description),
            agentPrompt: blankToNull(draft.agentPrompt),
            timezone: draft.timezone.trim() || "UTC",
            notifyTelegramChatIds: parseChats(draft.chats),
            statsSchedule: {
              enabled: draft.statsEnabled,
              ...(draft.statsTime ? { time: draft.statsTime } : {}),
              includeAccounts: draft.statsIncludeAccounts,
              accountFrequency: draft.statsAccountFrequency,
            },
          },
        },
      );
      toast.success("Настройки сохранены");
      onSaved(r.updateProject);
      setDraft(draftFrom(r.updateProject));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <form onSubmit={save} className="space-y-5 rounded-xl border bg-card p-4 md:p-6">
        <h2 className="text-base font-semibold">Проект</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Название" htmlFor="ps-name">
            <Input id="ps-name" value={draft.name} onChange={(e) => set("name", e.target.value)} required aria-invalid={badField === "name" || undefined} />
          </Field>
          <Field label="Таймзона" htmlFor="ps-tz" hint="Смена таймзоны пересчитает ближайшие запуски контент-планов.">
            <TimezoneInput id="ps-tz" value={draft.timezone} onChange={(v) => set("timezone", v)} invalid={badField === "timezone"} />
          </Field>
        </div>
        <Field label="Описание" htmlFor="ps-desc" hint="Коротко о бизнесе: что, где, для кого. Агент получает это вместе с заданием.">
          <Textarea id="ps-desc" rows={3} value={draft.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <Field label="Промпт агента" htmlFor="ps-prompt" hint={AGENT_PROMPT_HINT}>
          <Textarea
            id="ps-prompt"
            rows={12}
            value={draft.agentPrompt}
            onChange={(e) => set("agentPrompt", e.target.value)}
            className="font-mono text-sm"
            placeholder={"Тон: дружелюбный, на «вы».\nАудитория: семьи с детьми, 25–45 лет, центр города.\nНельзя: обещать скидки без акции, упоминать конкурентов, больше 2 эмодзи на пост."}
          />
        </Field>
        <Field
          label="Уведомления в Telegram: ID чатов"
          htmlFor="ps-chats"
          hint="Через запятую: личные чаты, группы (-1001234567890) или @канал. Сюда придут «ждёт согласования», ошибки публикации и напоминания. Пусто — в Telegram владельца проекта. Бот должен быть добавлен в чат."
        >
          <Input
            id="ps-chats"
            value={draft.chats}
            onChange={(e) => set("chats", e.target.value)}
            placeholder="-1001234567890, 123456789"
            aria-invalid={badField === "notifyTelegramChatIds" || undefined}
          />
        </Field>
        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="ps-stats">Сбор статистики по расписанию</Label>
            <Switch id="ps-stats" checked={draft.statsEnabled} onCheckedChange={(v) => set("statsEnabled", v)} />
          </div>
          <p className="text-sm text-muted-foreground">
            Агент снимает цифры каждого поста ежедневно первую неделю после выхода, потом на 30-й и 90-й день — одним заданием
            на площадку в день. Кнопка «Собрать статистику» работает и без расписания.
          </p>
          {draft.statsEnabled && (
            <div className="space-y-3 border-t pt-3">
              <Field label="Время сбора" htmlFor="ps-stats-time" hint="По таймзоне проекта.">
                <Input id="ps-stats-time" type="time" className="w-32" value={draft.statsTime} onChange={(e) => set("statsTime", e.target.value)} />
              </Field>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="ps-stats-accounts" className="text-sm font-normal">
                  Собирать подписчиков и показатели каналов
                </Label>
                <Switch id="ps-stats-accounts" checked={draft.statsIncludeAccounts} onCheckedChange={(v) => set("statsIncludeAccounts", v)} />
              </div>
              {draft.statsIncludeAccounts && (
                <Field label="Частота сбора каналов" htmlFor="ps-stats-freq" hint="Для площадок с URL без созревших постов на сегодня.">
                  <select
                    id="ps-stats-freq"
                    value={draft.statsAccountFrequency}
                    onChange={(e) => set("statsAccountFrequency", e.target.value)}
                    className="h-9 w-48 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="daily">Ежедневно</option>
                    <option value="weekly">Раз в неделю</option>
                  </select>
                </Field>
              )}
            </div>
          )}
        </div>
        <FormError error={error} />
        <div className="flex items-center justify-end gap-2 border-t pt-4">
          {dirty && (
            <Button type="button" variant="ghost" onClick={() => setDraft(initial)} disabled={busy}>
              Сбросить
            </Button>
          )}
          <Button type="submit" disabled={busy || !dirty || !draft.name.trim()}>
            {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
            Сохранить
          </Button>
        </div>
      </form>

      <section aria-labelledby="ps-danger" className="space-y-3 rounded-xl border border-red-200 dark:border-red-800 bg-card p-4 md:p-6">
        <h2 id="ps-danger" className="text-base font-semibold text-red-800 dark:text-red-200">
          Удаление проекта
        </h2>
        <p className="text-sm text-muted-foreground">
          Удалятся площадки, темы, контент-планы, задания, публикации, медиа и журнал согласований. Восстановить проект нельзя.
        </p>
        <p className="text-xs text-muted-foreground">
          Создан {formatLongDateTime(project.createdAt)} · изменён {formatLongDateTime(project.updatedAt)}
        </p>
        <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
          <Trash2 className="mr-1.5 h-4 w-4" aria-hidden /> Удалить проект
        </Button>
      </section>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Удалить проект «${project.name}»?`}
        description={<p>Всё содержимое проекта будет удалено без возможности восстановления.</p>}
        confirmLabel="Удалить навсегда"
        destructive
        requireText={project.name}
        onConfirm={async () => {
          await gql(`mutation G1DeleteProjectFromSettings($id: ID!) { deleteProject(id: $id) }`, { id: project.id });
          toast.success(`Проект «${project.name}» удалён`);
          navigate(G1_ROUTES.projects);
        }}
      />
    </div>
  );
}

export default function ProjectSettingsPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const { data, error, loading, reload, setData } = useGql<{ project: ProjectRow | null }>(QUERY, { id: projectId }, [projectId]);

  return (
    <V2Page server={props} section="settings" title="Настройки проекта">
      {loading && !data ? (
        <LoadingState label="Загружаем настройки…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data?.project ? (
        <ErrorState error={new Error("Проект не найден или нет доступа")} />
      ) : (
        <SettingsForm project={data.project} onSaved={(p) => setData({ project: p })} />
      )}
    </V2Page>
  );
}
