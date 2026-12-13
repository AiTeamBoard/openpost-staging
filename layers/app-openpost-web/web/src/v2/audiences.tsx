/*
 * Audiences («Аудитории»): who a group of the project's platforms speaks to, e.g. «Англоговорящие
 * рестораторы», «Интеграторы». The audience owns the language: every platform of it posts in it.
 * - AudiencesSection: the list + dialog on the «Площадки» page (pick the platforms right there).
 * - useAudiences / AudienceSelect: the account form's picker.
 * Schema: layers/app-openpost/graphql/v2/schema.ts (Audience).
 */
import * as React from "react";
import { Loader2, Pencil, Plus, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { NetworkIcon } from "@/components/v2";
import { cn } from "@/lib/utils";
import { LANGUAGE_OPTIONS, languageLabel } from "@/v2/networks";
import { blankToNull, errorText, gql, readError, useGql } from "@/v2/g1/api";
import { ConfirmDialog, Field, FormError } from "@/v2/g1/ui";

// ---- data --------------------------------------------------------------------------------

export interface AudienceRow {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  language: string | null;
}

export const AUDIENCE_FIELDS = `id projectId name description language`;

/** What the section needs of an account. */
export interface AudienceAccount {
  id: string;
  name: string;
  socialNetwork: string;
  url?: string | null;
  isActive?: boolean | null;
  audienceId?: string | null;
}

export function useAudiences(projectId: string) {
  const q = useGql<{ audiences: AudienceRow[] }>(`query Audiences($projectId: ID!) { audiences(projectId: $projectId) { ${AUDIENCE_FIELDS} } }`, { projectId }, [
    projectId,
  ]);
  return { audiences: q.data?.audiences ?? [], loading: q.loading && !q.data, error: q.error, reload: q.reload };
}

/** «Англоговорящие рестораторы · EN». */
export function audienceLabel(a: Pick<AudienceRow, "name" | "language">): string {
  return a.language && a.name.trim().toLowerCase() !== a.language ? `${a.name} · ${a.language.toUpperCase()}` : a.name;
}

const NO_AUDIENCE = "__none";
const NO_LANGUAGE = "__none";

/** The account form's audience picker. value: audience id or null. */
export function AudienceSelect({
  id,
  audiences,
  value,
  onChange,
  invalid,
}: {
  id: string;
  audiences: AudienceRow[];
  value: string | null;
  onChange: (next: string | null) => void;
  invalid?: boolean;
}) {
  return (
    <Select value={value == null ? NO_AUDIENCE : String(value)} onValueChange={(v) => onChange(v === NO_AUDIENCE ? null : v)}>
      <SelectTrigger id={id} aria-invalid={invalid || undefined}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_AUDIENCE}>Без аудитории</SelectItem>
        {audiences.map((a) => (
          <SelectItem key={a.id} value={String(a.id)}>
            {audienceLabel(a)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---- dialog ------------------------------------------------------------------------------

interface Draft {
  name: string;
  description: string;
  language: string;
  accountIds: string[];
}

function draftOf(a: AudienceRow | null, accounts: AudienceAccount[]): Draft {
  return a
    ? { name: a.name, description: a.description ?? "", language: a.language ?? "", accountIds: accounts.filter((x) => x.audienceId === a.id).map((x) => x.id) }
    : { name: "", description: "", language: "", accountIds: [] };
}

function AudienceDialog({
  open,
  onOpenChange,
  projectId,
  audience,
  audiences,
  accounts,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  audience: AudienceRow | null;
  audiences: AudienceRow[];
  accounts: AudienceAccount[];
  onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(audience, accounts));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  React.useEffect(() => {
    if (open) {
      setDraft(draftOf(audience, accounts));
      setError(null);
    }
    // By id: a refetch must not wipe the open form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, audience?.id]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const badField = error ? readError(error).field : null;
  const nameOf = new Map(audiences.map((a) => [a.id, a.name]));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) return;
    setBusy(true);
    setError(null);
    const input = { name: draft.name.trim(), description: blankToNull(draft.description), language: blankToNull(draft.language) };
    try {
      let id = audience?.id;
      if (id != null) {
        await gql(`mutation SaveAudience($id: ID!, $input: AudienceInput!) { updateAudience(id: $id, input: $input) { id } }`, { id, input });
      } else {
        const r = await gql<{ createAudience: { id: string } }>(
          `mutation CreateAudience($projectId: ID!, $input: AudienceInput!) { createAudience(projectId: $projectId, input: $input) { id } }`,
          { projectId, input },
        );
        id = r.createAudience.id;
      }
      // Platforms: an account has one audience — picking it here moves it from another one.
      const before = new Set(accounts.filter((a) => a.audienceId === id).map((a) => a.id));
      const after = new Set(draft.accountIds);
      const changes = [
        ...[...after].filter((a) => !before.has(a)).map((accountId) => ({ accountId, audienceId: id as string | null })),
        ...[...before].filter((a) => !after.has(a)).map((accountId) => ({ accountId, audienceId: null })),
      ];
      for (const c of changes) {
        await gql(`mutation SetAccountAudience($id: ID!, $input: AccountInput!) { updateAccount(id: $id, input: $input) { id } }`, {
          id: c.accountId,
          input: { audienceId: c.audienceId },
        });
      }
      toast.success(audience ? "Аудитория сохранена" : "Аудитория создана");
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{audience ? "Аудитория" : "Новая аудитория"}</DialogTitle>
            <DialogDescription>
              Для кого пишем на этих площадках. Язык аудитории — язык всех её площадок, а описание агент получает в задании вместе с площадкой.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <Field label="Название" htmlFor="au-name">
              <Input
                id="au-name"
                value={draft.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder="Англоговорящие рестораторы"
                required
                autoFocus
                aria-invalid={badField === "name" || undefined}
              />
            </Field>
            <Field label="Язык" htmlFor="au-language">
              <Select value={draft.language || NO_LANGUAGE} onValueChange={(v) => set("language", v === NO_LANGUAGE ? "" : v)}>
                <SelectTrigger id="au-language" aria-invalid={badField === "language" || undefined}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_LANGUAGE}>Не задан</SelectItem>
                  {LANGUAGE_OPTIONS.map((l) => (
                    <SelectItem key={l.code} value={l.code}>
                      {l.label} ({l.code})
                    </SelectItem>
                  ))}
                  {draft.language && !LANGUAGE_OPTIONS.some((l) => l.code === draft.language) && (
                    <SelectItem value={draft.language}>{draft.language}</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field label="Кто это" htmlFor="au-description" hint="Агент пишет для этих людей: кто они, что им важно, каким тоном говорить.">
            <Textarea
              id="au-description"
              rows={3}
              value={draft.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder="Владельцы и управляющие ресторанов: польза, а не технологии"
            />
          </Field>
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">Площадки</span>
              <span className="text-xs text-muted-foreground">{draft.accountIds.length} выбрано · у площадки одна аудитория</span>
            </div>
            {accounts.length ? (
              <div className="flex flex-wrap gap-2">
                {accounts.map((a) => {
                  const on = draft.accountIds.includes(a.id);
                  const elsewhere = !on && a.audienceId != null && a.audienceId !== audience?.id ? nameOf.get(a.audienceId) : undefined;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set("accountIds", on ? draft.accountIds.filter((x) => x !== a.id) : [...draft.accountIds, a.id])}
                      title={elsewhere ? `${a.name} — сейчас в «${elsewhere}», перейдёт сюда` : a.name}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-full border bg-card pl-1 pr-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
                        a.isActive === false && "opacity-60",
                      )}
                    >
                      <NetworkIcon network={a.socialNetwork} url={a.url} size="sm" decorative className="rounded-full" />
                      <span className="max-w-[12rem] truncate">{a.name}</span>
                      {elsewhere && <span className="max-w-[8rem] truncate text-xs text-muted-foreground">· {elsewhere}</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Сначала добавьте площадки проекта.</p>
            )}
          </div>
          <FormError error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !draft.name.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {audience ? "Сохранить" : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---- section (page «Площадки») -------------------------------------------------------------

/** «Аудитории» block of the «Площадки» page. `onChanged` reloads the accounts (their language changes). */
export function AudiencesSection({
  projectId,
  accounts,
  onChanged,
}: {
  projectId: string;
  accounts: AudienceAccount[];
  onChanged: () => void;
}) {
  const { audiences, loading, reload } = useAudiences(projectId);
  const [dialog, setDialog] = React.useState<{ audience: AudienceRow | null } | null>(null);
  const [deleting, setDeleting] = React.useState<AudienceRow | null>(null);
  const without = accounts.filter((a) => a.audienceId == null);
  const changed = async () => {
    await reload();
    onChanged();
  };

  return (
    <section aria-labelledby="audiences" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="audiences" className="text-base font-semibold">
          Аудитории
        </h2>
        <span className="text-sm text-muted-foreground">для кого пишем: язык площадки берётся из её аудитории</span>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setDialog({ audience: null })}>
          <Plus className="mr-1 h-4 w-4" aria-hidden /> Аудитория
        </Button>
      </div>
      {loading ? null : audiences.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-4 text-sm text-muted-foreground">
          Например, «Англоговорящие рестораторы» (английский) или «Интеграторы» — разработчики, которые ставят систему у себя. Площадки
          аудитории пишут на её языке, а агент знает, для кого пост.
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {audiences.map((au) => {
            const list = accounts.filter((a) => a.audienceId === au.id);
            return (
              <article key={au.id} className="space-y-2 rounded-lg border bg-card p-3">
                <div className="flex items-start gap-2">
                  <Users className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <h3 className="flex items-center gap-1.5 font-medium">
                      <span className="truncate">{au.name}</span>
                      {au.language && au.name.trim().toLowerCase() !== au.language && (
                        <span className="rounded border px-1 py-px text-xs font-medium uppercase" title={languageLabel(au.language)}>
                          {au.language}
                        </span>
                      )}
                    </h3>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{au.description || (au.language ? languageLabel(au.language) : "Язык не задан")}</p>
                  </div>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Изменить «${au.name}»`} onClick={() => setDialog({ audience: au })}>
                    <Pencil className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Удалить «${au.name}»`} onClick={() => setDeleting(au)}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </div>
                {list.length ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {list.map((a) => (
                      <li
                        key={a.id}
                        className={cn("inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs", a.isActive === false && "opacity-60")}
                        title={a.isActive === false ? `${a.name} (выключена)` : a.name}
                      >
                        <NetworkIcon network={a.socialNetwork} url={a.url} size="xs" decorative />
                        <span className="max-w-[9rem] truncate">{a.name}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-amber-700 dark:text-amber-300">Нет площадок</p>
                )}
              </article>
            );
          })}
        </div>
      )}
      {audiences.length > 0 && without.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Без аудитории ({without.length}): {without.map((a) => a.name).join(", ")} — агент не знает их языка.
        </p>
      )}

      <AudienceDialog
        open={!!dialog}
        onOpenChange={(o) => !o && setDialog(null)}
        projectId={projectId}
        audience={dialog?.audience ?? null}
        audiences={audiences}
        accounts={accounts}
        onSaved={() => void changed()}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить аудиторию «${deleting?.name ?? ""}»?`}
        description={<p>Площадки останутся, но без аудитории и без языка.</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await gql(`mutation DeleteAudience($id: ID!) { deleteAudience(id: $id) }`, { id: deleting.id });
            toast.success("Аудитория удалена");
            await changed();
          } catch (e) {
            toast.error(errorText(e));
          }
        }}
      />
    </section>
  );
}
