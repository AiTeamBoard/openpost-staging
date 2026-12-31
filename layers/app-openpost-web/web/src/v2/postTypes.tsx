/*
 * Post types («Типы постов»): named, pre-configured platform sets of a project (e.g. «Анонс»). A type
 * has no language: each platform writes in its audience's (v2/audiences.tsx).
 * - PlatformChooser: the one platform picker of the forms (new publication, task, plan, quick task).
 *   AudienceFilter narrows it to one audience. A post type fills the platforms; a single post can switch some off or add others. Platforms are
 *   grouped by audience when the project has audiences, else by category.
 * - PostTypesSection: the list + dialog on the «Площадки» page.
 * Schema: layers/app-openpost/graphql/v2/schema.ts (PostType).
 */
import * as React from "react";
import { Check, ChevronDown, Layers, Loader2, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { CategoryBadge, NetworkIcon } from "@/components/v2";
import { cn } from "@/lib/utils";
import { routes } from "@/v2/routes";
import { ACCOUNT_CATEGORIES, type AccountCategory } from "@/v2/types";
import { audienceLabel } from "@/v2/audiences";
import { blankToNull, errorText, gql, readError, useGql } from "@/v2/g1/api";
import { formatLabel, formatsOfNetwork, type VariantFormat } from "@/v2/formats";
import { ConfirmDialog, Field, FormError } from "@/v2/g1/ui";

// ---- data --------------------------------------------------------------------------------

export interface AudienceRuleInput {
  audienceIds?: string[];
  categories?: string[];
  networks?: string[];
}

export interface PostTypeRow {
  id: string;
  projectId: string;
  name: string;
  color?: string | null;
  prompt?: string | null;
  description: string | null;
  expectedOutput?: string | null;
  formats?: string[];
  accountIds: string[];
  excludedAccountIds?: string[];
  selectionMode?: "accounts" | "rules";
  audienceRules?: AudienceRuleInput[];
  networkFormats?: Record<string, VariantFormat[]>;
  variantFormats: Record<string, VariantFormat[]>;
  mediaPresets?: string[];
  isDefault: boolean;
}

export const POST_TYPE_FIELDS = `id projectId name color prompt description expectedOutput formats accountIds excludedAccountIds selectionMode audienceRules networkFormats variantFormats mediaPresets isDefault`;

/** The minimum a platform chip needs (GAccount, AccountRow and friends all fit). */
export interface ChoiceAccount {
  id: string;
  name: string;
  socialNetwork: string;
  url?: string | null;
  category: string;
  isActive?: boolean | null;
  language?: string | null;
  publishMode?: string | null;
  formats?: string[] | null;
  audience?: { id: string; name: string; language: string | null } | null;
}

const CHOICES_QUERY = `query TopicPlatformChoices($projectId: ID!) {
  topics(projectId: $projectId) { ${POST_TYPE_FIELDS} }
  accounts(projectId: $projectId) { id name socialNetwork category url isActive language publishMode formats audience { id name language } }
}`;

/** Unified topics + the project's accounts for PlatformChooser. */
export function usePlatformChoices(projectId: string) {
  const q = useGql<{ topics: PostTypeRow[]; accounts: ChoiceAccount[] }>(CHOICES_QUERY, { projectId }, [projectId]);
  return {
    postTypes: q.data?.topics ?? [],
    accounts: q.data?.accounts ?? [],
    loading: q.loading && !q.data,
    error: q.error,
    reload: q.reload,
  };
}

export function defaultPostType(types: PostTypeRow[]): PostTypeRow | null {
  return types.find((t) => t.isDefault) ?? null;
}

/** The type's platforms that can take new posts (deleted and switched-off ones dropped). */
export function typeAccountIds(type: PostTypeRow, accounts: ChoiceAccount[], opts: { activeOnly?: boolean } = {}): string[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return type.accountIds.filter((id) => byId.has(id) && (!opts.activeOnly || byId.get(id)!.isActive !== false));
}

/** Audience groups in first-seen order, then the platforms without one; null when nobody has an audience. */
export function audienceGroups(accounts: ChoiceAccount[]): Array<{ key: string; label: string; accounts: ChoiceAccount[] }> | null {
  if (!accounts.some((a) => a.audience)) return null;
  const groups = new Map<string, { key: string; label: string; accounts: ChoiceAccount[] }>();
  for (const a of accounts) {
    const key = a.audience ? `a${a.audience.id}` : "none";
    if (!groups.has(key)) groups.set(key, { key, label: a.audience ? audienceLabel(a.audience) : "Без аудитории", accounts: [] });
    groups.get(key)!.accounts.push(a);
  }
  const none = groups.get("none");
  groups.delete("none");
  return [...groups.values(), ...(none ? [none] : [])];
}

// ---- chips -------------------------------------------------------------------------------

function PlatformChip({ account, on, onClick, muted }: { account: ChoiceAccount; on: boolean; onClick: () => void; muted?: boolean }) {
  const off = account.isActive === false;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={off ? `${account.name} (выключена)` : account.name}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full border bg-card pl-1 pr-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
        !on && muted && "text-muted-foreground line-through decoration-muted-foreground/60",
        off && "opacity-60",
      )}
    >
      <NetworkIcon network={account.socialNetwork} size="sm" decorative className="rounded-full" />
      <span className="max-w-[12rem] truncate">{account.name}</span>
      {on && <Check className="h-3.5 w-3.5 text-primary" aria-hidden />}
    </button>
  );
}

export function GroupedChips({ accounts, value, onToggle }: { accounts: ChoiceAccount[]; value: string[]; onToggle: (id: string) => void }) {
  const byAudience = audienceGroups(accounts);
  if (byAudience) {
    return (
      <div className="space-y-2.5">
        {byAudience.map((g) => (
          <div key={g.key} className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">{g.label}</div>
            <div className="flex flex-wrap gap-2">
              {g.accounts.map((a) => (
                <PlatformChip key={a.id} account={a} on={value.includes(a.id)} onClick={() => onToggle(a.id)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-2.5">
      {ACCOUNT_CATEGORIES.map((category) => {
        const list = accounts.filter((a) => a.category === category);
        if (!list.length) return null;
        return (
          <div key={category} className="space-y-1.5">
            <CategoryBadge category={category as AccountCategory} plural size="sm" />
            <div className="flex flex-wrap gap-2">
              {list.map((a) => (
                <PlatformChip key={a.id} account={a} on={value.includes(a.id)} onClick={() => onToggle(a.id)} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---- audience & prototype ----------------------------------------------------------------

export const inAudience = <T extends Pick<ChoiceAccount, "audience">>(accounts: T[], audienceId: string | null): T[] =>
  audienceId == null ? accounts : accounts.filter((a) => a.audience?.id === audienceId);

/** «Аудитория: Все · …» over a platform list; nothing when no platform has an audience. */
export function AudienceFilter({
  accounts,
  value,
  onChange,
}: {
  accounts: Array<Pick<ChoiceAccount, "audience">>;
  value: string | null;
  onChange: (audienceId: string | null) => void;
}) {
  const audiences = [...new Map(accounts.flatMap((a) => (a.audience ? [[a.audience.id, a.audience] as const] : []))).values()];
  if (!audiences.length) return null;
  const options = [{ id: null as string | null, label: "Все" }, ...audiences.map((a) => ({ id: a.id as string | null, label: audienceLabel(a) }))];
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Аудитория">
      <span className="mr-1 text-xs font-medium text-muted-foreground">Аудитория</span>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id ?? "all"}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.id)}
            className={cn(
              "inline-flex h-7 items-center rounded-full border px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "border-primary bg-primary/10 font-medium ring-1 ring-primary" : "bg-card hover:bg-accent",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** The prototype among the selected platforms: the picked one, else the first; null with fewer than two. */
export function prototypeInput(prototypeId: string | null, selected: string[], accounts: ChoiceAccount[]): string | null {
  const options = accounts.filter((a) => selected.includes(a.id) && a.publishMode !== "human");
  if (options.length < 2) return null;
  return (options.find((a) => a.id === prototypeId) ?? options[0]).id;
}

/** «Прототип»: the platform made first; after its approval the human picks the next ones. */
export function PrototypeSelect({
  accounts,
  selected,
  value,
  onChange,
}: {
  accounts: ChoiceAccount[];
  selected: string[];
  value: string | null;
  onChange: (accountId: string | null) => void;
}) {
  const id = React.useId();
  const current = prototypeInput(value, selected, accounts);
  if (current == null) return null;
  const options = accounts.filter((a) => selected.includes(a.id) && a.publishMode !== "human");
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor={id} className="font-medium">
          Прототип
        </label>
        <select
          id={id}
          value={current}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 max-w-full rounded-md border border-input bg-background px-2 text-sm"
        >
          {options.map((a) => (
            <option key={a.id} value={a.id}>
              {a.audience ? `${a.name} · ${audienceLabel(a.audience)}` : a.name}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-muted-foreground">
        Сначала делается только эта площадка. Когда вы её утвердите, выберете, какие из остальных ({options.length - 1}) делать следующими.
      </p>
    </div>
  );
}

// ---- chooser -----------------------------------------------------------------------------

export interface PlatformChooserProps {
  projectId: string;
  postTypes: PostTypeRow[];
  accounts: ChoiceAccount[];
  /** null = «Свой набор». */
  postTypeId: string | null;
  /** Selected account ids. */
  value: string[];
  onChange: (next: { postTypeId: string | null; accountIds: string[] }) => void;
  /** Content plans follow the type: only its own platforms can be switched off, no extra ones. */
  typeOnly?: boolean;
  requirePostType?: boolean;
  /** Offer switched-off platforms too (plans may list them; they are skipped while off). */
  includeInactive?: boolean;
  compact?: boolean;
}

/**
 * «Тип поста» chips on top; the chosen type's platforms below (click one to skip it for this post);
 * the rest of the project's platforms behind «Другие площадки». Without post types it is the plain
 * grouped list, with a hint to set types up.
 */
export function PlatformChooser({
  projectId,
  postTypes,
  accounts: allAccounts,
  postTypeId,
  value,
  onChange,
  typeOnly,
  requirePostType,
  includeInactive,
  compact,
}: PlatformChooserProps) {
  const [audienceId, setAudienceId] = React.useState<string | null>(null);
  const everyAccount = includeInactive ? allAccounts : allAccounts.filter((a) => a.isActive !== false || value.includes(a.id));
  const accounts = inAudience(everyAccount, audienceId);
  const type = postTypeId != null ? postTypes.find((t) => t.id === postTypeId) ?? null : null;
  const typeDefinesAccounts = type != null && (type.accountIds.length > 0 || type.selectionMode === "rules");
  const inType = typeDefinesAccounts ? typeAccountIds(type, accounts) : [];
  const others = typeDefinesAccounts ? accounts.filter((a) => !inType.includes(a.id)) : [];
  const extraSelected = others.filter((a) => value.includes(a.id)).length;
  const [showOthers, setShowOthers] = React.useState(false);
  const toggle = (id: string) =>
    onChange({ postTypeId, accountIds: value.includes(id) ? value.filter((x) => x !== id) : [...value, id] });

  const pickType = (t: PostTypeRow | null) => {
    if (!t) return onChange({ postTypeId: null, accountIds: value });
    if (t.accountIds.length > 0) {
      return onChange({ postTypeId: t.id, accountIds: typeAccountIds(t, accounts, { activeOnly: !includeInactive }) });
    }
    // Prompt-only topic (no preset accounts): keep current platform selection.
    return onChange({ postTypeId: t.id, accountIds: value });
  };

  // An audience leaves selected only its platforms (of the topic, if it defines platforms).
  const pickAudience = (next: string | null) => {
    setAudienceId(next);
    const scope = inAudience(everyAccount, next);
    if (typeDefinesAccounts && type) {
      return onChange({ postTypeId, accountIds: typeAccountIds(type, scope, { activeOnly: !includeInactive }) });
    }
    if (next == null) return;
    onChange({ postTypeId, accountIds: scope.filter((a) => includeInactive || a.isActive !== false).map((a) => a.id) });
  };

  if (!allAccounts.length) {
    return (
      <p className="text-sm text-muted-foreground">
        В проекте нет площадок.{" "}
        <a className="underline underline-offset-2" href={routes.accounts(projectId)}>
          Добавить
        </a>
      </p>
    );
  }

  const byId = new Map(accounts.map((a) => [a.id, a]));
  const chosenInType = inType.filter((id) => value.includes(id)).length;

  return (
    <div className={cn("space-y-3", compact && "space-y-2")}>
      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Тема">
        {postTypes.map((t) => {
          const on = t.id === postTypeId;
          return (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => pickType(t)}
              title={t.prompt ?? t.description ?? undefined}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent",
              )}
            >
              {t.color ? (
                <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/15" style={{ backgroundColor: t.color }} />
              ) : (
                <Layers className="h-3.5 w-3.5" aria-hidden />
              )}
              {t.name}
            </button>
          );
        })}
        {!requirePostType && (
          <button
            type="button"
            role="radio"
            aria-checked={postTypeId == null}
            onClick={() => pickType(null)}
            className={cn(
              "inline-flex h-8 items-center rounded-md border border-dashed px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              postTypeId == null ? "border-primary bg-primary/5 font-medium" : "text-muted-foreground hover:bg-accent",
            )}
          >
            Без темы
          </button>
        )}
        <a href={routes.topics(projectId)} className="ml-1 text-xs text-muted-foreground underline-offset-2 hover:underline">
          {postTypes.length ? "Настроить темы" : "Создать тему, чтобы не выбирать площадки каждый раз"}
        </a>
      </div>

      <AudienceFilter accounts={everyAccount} value={audienceId} onChange={pickAudience} />

      {type && typeDefinesAccounts ? (
        <div className="space-y-2">
          {inType.length ? (
            <>
              <div className="flex flex-wrap gap-2">
                {inType.map((id) => (
                  <PlatformChip key={id} account={byId.get(id)!} on={value.includes(id)} muted onClick={() => toggle(id)} />
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {chosenInType === inType.length
                  ? "Все площадки темы. Нажмите на площадку, чтобы не публиковать на ней этот пост."
                  : `${chosenInType} из ${inType.length}: снятые площадки пропускаются только здесь, тема не меняется.`}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {type.selectionMode === "rules"
                ? `В теме «${type.name}» площадки подбираются по правилам аудиторий.`
                : `В теме «${type.name}» нет площадок${audienceId != null ? " этой аудитории" : ""}.`}{" "}
              <a className="underline underline-offset-2" href={routes.topics(projectId)}>
                Настроить
              </a>
            </p>
          )}
          {!typeOnly && others.length > 0 && (
            <div>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
                aria-expanded={showOthers}
                onClick={() => setShowOthers((s) => !s)}
              >
                <ChevronDown className={cn("h-4 w-4 transition-transform", showOthers && "rotate-180")} aria-hidden />
                Другие площадки{extraSelected ? ` (+${extraSelected})` : ""}
              </button>
              {(showOthers || extraSelected > 0) && (
                <div className="mt-2">
                  <GroupedChips accounts={showOthers ? others : others.filter((a) => value.includes(a.id))} value={value} onToggle={toggle} />
                </div>
              )}
            </div>
          )}
        </div>
      ) : requirePostType ? (
        postTypes.length > 0 && <p className="text-sm text-muted-foreground">Выберите тему для контент-плана.</p>
      ) : (
        <GroupedChips accounts={accounts} value={value} onToggle={toggle} />
      )}
    </div>
  );
}

// ---- management (page «Площадки») -----------------------------------------------------------

interface Draft {
  name: string;
  description: string;
  accountIds: string[];
  variantFormats: Record<string, VariantFormat[]>;
  isDefault: boolean;
}

function draftOf(t: PostTypeRow | null): Draft {
  return t
    ? { name: t.name, description: t.description ?? "", accountIds: t.accountIds, variantFormats: t.variantFormats, isDefault: t.isDefault }
    : { name: "", description: "", accountIds: [], variantFormats: {}, isDefault: false };
}

function PostTypeDialog({
  open,
  onOpenChange,
  projectId,
  postType,
  accounts,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  postType: PostTypeRow | null;
  accounts: ChoiceAccount[];
  onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(postType));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  React.useEffect(() => {
    if (open) {
      setDraft(draftOf(postType));
      setError(null);
    }
  }, [open, postType]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const badField = error ? readError(error).field : null;

  // One click adds a whole audience (its active platforms).
  const addable = (audienceGroups(accounts) ?? [])
    .filter((g) => g.key !== "none")
    .map((g) => ({ ...g, ids: g.accounts.filter((a) => a.isActive !== false && !draft.accountIds.includes(a.id)).map((a) => a.id) }))
    .filter((g) => g.ids.length > 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) return;
    setBusy(true);
    setError(null);
    const input = {
      name: draft.name.trim(),
      description: blankToNull(draft.description),
      accountIds: draft.accountIds,
      variantFormats: Object.fromEntries(Object.entries(draft.variantFormats).filter(([id]) => draft.accountIds.includes(id))),
      isDefault: draft.isDefault,
    };
    try {
      if (postType) {
        await gql(`mutation SavePostType($id: ID!, $input: PostTypeInput!) { updatePostType(id: $id, input: $input) { id } }`, {
          id: postType.id,
          input,
        });
      } else {
        await gql(`mutation CreatePostType($projectId: ID!, $input: PostTypeInput!) { createPostType(projectId: $projectId, input: $input) { id } }`, {
          projectId,
          input,
        });
      }
      toast.success(postType ? "Тип поста сохранён" : "Тип поста создан");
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
            <DialogTitle>{postType ? "Тип поста" : "Новый тип поста"}</DialogTitle>
            <DialogDescription>
              Площадки и форматы для публикаций, заданий и контент-планов этого типа.
            </DialogDescription>
          </DialogHeader>
          <Field label="Название" htmlFor="pt-name">
            <Input
              id="pt-name"
              value={draft.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Анонс"
              required
              autoFocus
              aria-invalid={badField === "name" || undefined}
            />
          </Field>
          <Field label="Что это за пост" htmlFor="pt-description" hint="Агент получает это в задании: тон, длина, цель.">
            <Textarea
              id="pt-description"
              rows={2}
              value={draft.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder="Короткий анонс события: дата, место, ссылка на регистрацию"
            />
          </Field>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">Площадки</span>
              <span className="text-xs text-muted-foreground">{draft.accountIds.length} выбрано</span>
              {addable.map((g) => (
                <Button
                  key={g.key}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7"
                  onClick={() => set("accountIds", [...new Set([...draft.accountIds, ...g.ids])])}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> {g.label}
                </Button>
              ))}
            </div>
            {accounts.length ? (
              <GroupedChips
                accounts={accounts}
                value={draft.accountIds}
                onToggle={(id) => set("accountIds", draft.accountIds.includes(id) ? draft.accountIds.filter((x) => x !== id) : [...draft.accountIds, id])}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Сначала добавьте площадки проекта.</p>
            )}
          </div>
          {draft.accountIds.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Форматы по площадкам</legend>
              <p className="text-xs text-muted-foreground">Первый выбранный формат используется для первого варианта на площадке.</p>
              {accounts.filter((a) => draft.accountIds.includes(a.id)).map((account) => {
                const allowed = formatsOfNetwork(account.socialNetwork, account.formats);
                const configured = (draft.variantFormats[account.id] ?? []).filter((format) => allowed.includes(format));
                const selected = configured.length ? configured : [allowed[0]];
                return (
                  <div key={account.id} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={account.name}>
                    <span className="mr-1 text-sm">{account.name}</span>
                    {allowed.map((format) => (
                      <Button
                        key={format}
                        type="button"
                        size="sm"
                        className="h-7"
                        variant={selected.includes(format) ? "secondary" : "outline"}
                        aria-pressed={selected.includes(format)}
                        disabled={allowed.length === 1}
                        onClick={() => {
                          const next = selected.includes(format) ? selected.filter((item) => item !== format) : [...selected, format];
                          set("variantFormats", { ...draft.variantFormats, [account.id]: next });
                        }}
                      >
                        {formatLabel(account.socialNetwork, format)}
                        {selected[0] === format && <Star className="h-3 w-3" aria-label="Первый формат" />}
                      </Button>
                    ))}
                  </div>
                );
              })}
            </fieldset>
          )}
          <div className="flex items-center gap-2">
            <Switch id="pt-default" checked={draft.isDefault} onCheckedChange={(v) => set("isDefault", v)} />
            <Label htmlFor="pt-default" className="text-sm font-normal">
              По умолчанию — выбран сразу в новой публикации и задании
            </Label>
          </div>
          <FormError error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !draft.name.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {postType ? "Сохранить" : "Создать"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «Типы постов» block of the «Площадки» page. `version` changes when the accounts change. */
export function PostTypesSection({ projectId, version }: { projectId: string; version?: unknown }) {
  const { postTypes, accounts, loading, reload } = usePlatformChoices(projectId);
  const [dialog, setDialog] = React.useState<{ postType: PostTypeRow | null } | null>(null);
  const [deleting, setDeleting] = React.useState<PostTypeRow | null>(null);
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void reload();
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = new Map(accounts.map((a) => [a.id, a]));

  return (
    <section aria-labelledby="post-types" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="post-types" className="text-base font-semibold">
          Типы постов
        </h2>
        <span className="text-sm text-muted-foreground">наборы площадок: выберите тип — площадки подставятся сами</span>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setDialog({ postType: null })} disabled={!accounts.length}>
          <Plus className="mr-1 h-4 w-4" aria-hidden /> Тип поста
        </Button>
      </div>
      {loading ? null : postTypes.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-4 text-sm text-muted-foreground">
          Например, «Анонс» — Telegram, VK и Facebook, «Статья» — блоги. Каждая площадка пишет на языке своей аудитории. Тогда в новой
          публикации, задании и контент-плане не нужно каждый раз искать площадки в общем списке.
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {postTypes.map((t) => {
            const list = t.accountIds.map((id) => byId.get(id)).filter(Boolean) as ChoiceAccount[];
            return (
              <article key={t.id} className="space-y-2 rounded-lg border bg-card p-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="flex items-center gap-1.5 font-medium">
                      <span className="truncate">{t.name}</span>
                      {t.isDefault && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-amber-500" aria-label="по умолчанию" />}
                    </h3>
                    {t.description && <p className="line-clamp-2 text-xs text-muted-foreground">{t.description}</p>}
                  </div>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Изменить «${t.name}»`} onClick={() => setDialog({ postType: t })}>
                    <Pencil className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Удалить «${t.name}»`} onClick={() => setDeleting(t)}>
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
                        <span className="text-muted-foreground">
                          · {(t.variantFormats[a.id]?.length ? t.variantFormats[a.id] : formatsOfNetwork(a.socialNetwork, a.formats).slice(0, 1))
                            .map((format) => formatLabel(a.socialNetwork, format)).join(", ")}
                        </span>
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

      <PostTypeDialog
        open={!!dialog}
        onOpenChange={(o) => !o && setDialog(null)}
        projectId={projectId}
        postType={dialog?.postType ?? null}
        accounts={accounts}
        onSaved={() => void reload()}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить тип поста «${deleting?.name ?? ""}»?`}
        description={<p>Контент-планы этого типа продолжат публиковать на тех же площадках — их список сохранится в плане.</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await gql(`mutation DeletePostType($id: ID!) { deletePostType(id: $id) }`, { id: deleting.id });
            toast.success("Тип поста удалён");
            await reload();
          } catch (e) {
            toast.error(errorText(e));
          }
        }}
      />
    </section>
  );
}

