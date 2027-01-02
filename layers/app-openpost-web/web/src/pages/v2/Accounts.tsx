// Screen 14 «Площадки» (UI-v2 §14). Agent G1. Credentials are never shown or edited here.
import { useUrlEntity } from "@/v2/url";
import * as React from "react";
import { AlertTriangle, ExternalLink, Loader2, MoreHorizontal, Pencil, Plus, Store, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { CategoryBadge, FormatBadge, NetworkIcon, ShareButton } from "@/components/v2";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { ACCOUNT_CATEGORIES, FEEDBACK_CHECKS, SOCIAL_NETWORKS, type AccountCategory, type FeedbackCheck } from "@/v2/types";
import { CATEGORY_LABELS, languageLabel, networkMeta } from "@/v2/networks";
import { FEEDBACK_CHECK_LABELS } from "@/v2/statuses";
import { formatAgo, formatShortDateTime } from "@/v2/format";
import { ACCOUNT_FIELDS, blankToNull, errorText, gql, readError, useGql, type AccountGroupRow, type AccountRow } from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, Field, FormError, LoadingState } from "@/v2/g1/ui";
import { PublishModeSection } from "@/v2/g1/sender";
import { AudienceSelect, AudiencesSection, audienceLabel, useAudiences } from "@/v2/audiences";
import { routes } from "@/v2/routes";

const QUERY = `query G1Accounts($projectId: ID!) { accountGroups(projectId: $projectId) { category accounts { ${ACCOUNT_FIELDS} } } }`;

const CATEGORY_HINTS: Record<AccountCategory, string> = {
  listing: "2ГИС, Яндекс Карты, Google, каталоги (Product Hunt, SourceForge…): агент обновляет карточку.",
  social: "Telegram, VK, OK и другие ленты: короткие посты с медиа.",
  blog: "Дзен, VC, сайт: статьи с заголовком и обложкой.",
  community: "Hacker News, Reddit, чужие каналы: ответы в обсуждениях, письма авторам, платные посты.",
};

// ---- form --------------------------------------------------------------------------------

interface AccountDraft {
  socialNetwork: string;
  name: string;
  url: string;
  category: string;
  postingDescription: string;
  cadence: string;
  isActive: boolean;
  isOwn: boolean;
  audienceId: string | null;
  timezone: string;
  postTime: string;
  feedbackCheck: FeedbackCheck;
}

/** Common audience timezones for the datalist (any IANA name is accepted). */
const TIMEZONE_SUGGESTIONS = [
  "Europe/Moscow", "Europe/London", "Europe/Madrid", "Europe/Berlin", "Asia/Almaty", "Asia/Tashkent", "Asia/Novosibirsk",
  "Asia/Dubai", "America/New_York", "America/Los_Angeles", "America/Mexico_City", "America/Bogota", "America/Sao_Paulo", "UTC",
];

function draftFrom(account: AccountRow | null, category?: AccountCategory): AccountDraft {
  if (account) {
    return {
      socialNetwork: account.socialNetwork,
      name: account.name,
      url: account.url ?? "",
      category: account.category,
      postingDescription: account.postingDescription ?? "",
      cadence: account.cadence ?? "",
      isActive: account.isActive,
      isOwn: account.isOwn,
      audienceId: account.audienceId ?? null,
      timezone: account.timezone ?? "",
      postTime: account.postTime ?? "",
      feedbackCheck: (FEEDBACK_CHECKS as readonly string[]).includes(account.feedbackCheck) ? (account.feedbackCheck as FeedbackCheck) : "off",
    };
  }
  const network = (SOCIAL_NETWORKS.find((n) => networkMeta(n).category === category) as string | undefined) ?? "telegram";
  const initial = category ?? networkMeta(network).category;
  return {
    socialNetwork: network,
    name: "",
    url: "",
    category: initial,
    postingDescription: "",
    cadence: "",
    isActive: true,
    isOwn: initial !== "community",
    audienceId: null,
    timezone: "",
    postTime: "",
    feedbackCheck: "off",
  };
}

function AccountDialog({
  open,
  onOpenChange,
  projectId,
  account,
  initialCategory,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  account: AccountRow | null;
  initialCategory?: AccountCategory;
  onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<AccountDraft>(() => draftFrom(account, initialCategory));
  const audiences = useAudiences(projectId);
  const [categoryTouched, setCategoryTouched] = React.useState(false);
  const [ownTouched, setOwnTouched] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);

  React.useEffect(() => {
    if (!open) return;
    setDraft(draftFrom(account, initialCategory));
    setCategoryTouched(!!account || !!initialCategory);
    setOwnTouched(!!account);
    setError(null);
    void audiences.reload();
    // By id: a live refetch hands in a new `account` object and must not wipe the open form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, account?.id, initialCategory]);

  const set = <K extends keyof AccountDraft>(key: K, value: AccountDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const badField = error ? readError(error).field : null;
  const chosenLanguage = audiences.audiences.find((a) => a.id === draft.audienceId)?.language ?? null;

  /** A community is someone else's place until the person says otherwise. */
  const withCategory = (d: AccountDraft, category: string) => ({ ...d, category, isOwn: ownTouched ? d.isOwn : category !== "community" });
  const setNetwork = (network: string) =>
    setDraft((d) => ({ ...withCategory(d, categoryTouched ? d.category : networkMeta(network).category), socialNetwork: network }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const input = {
      name: draft.name.trim(),
      socialNetwork: draft.socialNetwork,
      category: draft.category,
      url: blankToNull(draft.url),
      postingDescription: blankToNull(draft.postingDescription),
      cadence: blankToNull(draft.cadence),
      isActive: draft.isActive,
      isOwn: draft.isOwn,
      audienceId: draft.audienceId,
      timezone: blankToNull(draft.timezone),
      postTime: blankToNull(draft.postTime),
      feedbackCheck: draft.feedbackCheck,
    };
    try {
      if (account) {
        await gql(`mutation G1UpdateAccount($id: ID!, $input: AccountInput!) { updateAccount(id: $id, input: $input) { id } }`, { id: account.id, input });
      } else {
        await gql(`mutation G1CreateAccount($projectId: ID!, $input: AccountInput!) { createAccount(projectId: $projectId, input: $input) { id } }`, {
          projectId,
          input,
        });
      }
      toast.success(account ? "Площадка сохранена" : "Площадка добавлена");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const byCategory = ACCOUNT_CATEGORIES.map((c) => ({ category: c, networks: SOCIAL_NETWORKS.filter((n) => networkMeta(n).category === c) })).filter(
    (g) => g.networks.length,
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{account ? "Площадка" : "Новая площадка"}</DialogTitle>
            <DialogDescription>
              Доступы к площадке хранит агент. Здесь только описание: куда и что публиковать. Для Telegram на карточке площадки можно
              подключить бота — тогда OpenPost публикует сам.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Сеть" htmlFor="acc-network">
              <Select value={draft.socialNetwork} onValueChange={setNetwork}>
                <SelectTrigger id="acc-network" aria-invalid={badField === "socialNetwork" || undefined}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {byCategory.map((g) => (
                    <SelectGroup key={g.category}>
                      <SelectLabel>{CATEGORY_LABELS[g.category]}</SelectLabel>
                      {g.networks.map((n) => (
                        <SelectItem key={n} value={n}>
                          <span className="flex items-center gap-2">
                            <NetworkIcon network={n} size="xs" decorative />
                            {networkMeta(n).label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Категория" htmlFor="acc-category">
              <Select
                value={draft.category}
                onValueChange={(v) => {
                  setCategoryTouched(true);
                  setDraft((d) => withCategory(d, v));
                }}
              >
                <SelectTrigger id="acc-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACCOUNT_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
          <Field label="Название" htmlFor="acc-name">
            <Input
              id="acc-name"
              value={draft.name}
              onChange={(e) => set("name", e.target.value)}
              required
              placeholder={`${networkMeta(draft.socialNetwork).label}: канал ресторана`}
              aria-invalid={badField === "name" || undefined}
            />
          </Field>
          <Field label="Ссылка" htmlFor="acc-url">
            <Input id="acc-url" type="url" inputMode="url" value={draft.url} onChange={(e) => set("url", e.target.value)} placeholder="https://" aria-invalid={badField === "url" || undefined} />
          </Field>
          <div className="flex items-start gap-3">
            <Switch
              id="acc-own"
              checked={draft.isOwn}
              onCheckedChange={(v) => {
                setOwnTouched(true);
                set("isOwn", v);
              }}
            />
            <div className="space-y-1">
              <Label htmlFor="acc-own">Наш канал</Label>
              <p className="text-xs text-muted-foreground">
                Подписчиков считаем только по нашим каналам. Выключите для чужого сообщества, где выходят наши объявления: там считаются только
                охват и реакции постов.
              </p>
            </div>
          </div>
          <Field label="Что постится" htmlFor="acc-desc" hint="Агент читает это поле: о чём писать именно здесь, формат, длина.">
            <Textarea id="acc-desc" rows={3} value={draft.postingDescription} onChange={(e) => set("postingDescription", e.target.value)} placeholder="Анонсы акций и новых блюд, 1–3 фото, до 600 знаков" />
          </Field>
          <Field label="Регулярность" htmlFor="acc-cadence">
            <Input id="acc-cadence" value={draft.cadence} onChange={(e) => set("cadence", e.target.value)} placeholder="3 раза в неделю" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label="Аудитория"
              htmlFor="acc-audience"
              hint={chosenLanguage ? `Посты на языке: ${languageLabel(chosenLanguage)}.` : "Для кого пишем; язык — её."}
            >
              <AudienceSelect
                id="acc-audience"
                audiences={audiences.audiences}
                value={draft.audienceId}
                onChange={(v) => set("audienceId", v)}
                invalid={badField === "audienceId"}
              />
            </Field>
            <Field label="Часовой пояс" htmlFor="acc-timezone" hint="Читателей. Пусто — как у проекта.">
              <Input
                id="acc-timezone"
                list="acc-timezones"
                value={draft.timezone}
                onChange={(e) => set("timezone", e.target.value)}
                placeholder="Europe/Madrid"
                aria-invalid={badField === "timezone" || undefined}
              />
              <datalist id="acc-timezones">
                {TIMEZONE_SUGGESTIONS.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </Field>
            <Field label="Лучшее время" htmlFor="acc-post-time" hint="Агент ставит время поста.">
              <Input
                id="acc-post-time"
                type="time"
                value={draft.postTime}
                onChange={(e) => set("postTime", e.target.value)}
                aria-invalid={badField === "postTime" || undefined}
              />
            </Field>
          </div>
          <Field
            label="Комментарии и отзывы"
            htmlFor="acc-feedback"
            hint="Агент читает новое и присылает сводку в задании «Отзывы». Сам не отвечает."
          >
            <Select value={draft.feedbackCheck} onValueChange={(v) => set("feedbackCheck", v as FeedbackCheck)}>
              <SelectTrigger id="acc-feedback" aria-invalid={badField === "feedbackCheck" || undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FEEDBACK_CHECKS.map((c) => (
                  <SelectItem key={c} value={c}>
                    {FEEDBACK_CHECK_LABELS[c]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="flex items-center gap-3">
            <Switch id="acc-active" checked={draft.isActive} onCheckedChange={(v) => set("isActive", v)} />
            <Label htmlFor="acc-active">Активна (агент публикует сюда)</Label>
          </div>
          <FormError error={error} />
          <DialogFooter>
            {account && (
              <ShareButton
                className="mr-auto"
                title={account.name}
                url={() => new URL(`/project/${projectId}/accounts/account/${account.id}`, window.location.origin).toString()}
              />
            )}
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !draft.name.trim()}>
              {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {account ? "Сохранить" : "Добавить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---- card --------------------------------------------------------------------------------

function AccountCard({
  account,
  now,
  onEdit,
  onDelete,
  onToggle,
  onPatched,
}: {
  account: AccountRow;
  now: string;
  onEdit: () => void;
  onDelete: () => void;
  onToggle: (active: boolean) => Promise<void>;
  onPatched: (patch: Partial<AccountRow>) => void;
}) {
  const [toggling, setToggling] = React.useState(false);
  const meta = networkMeta(account.socialNetwork);
  return (
    <article className={cn("flex flex-col gap-3 rounded-xl border bg-card p-4", !account.isActive && "bg-muted/40")}>
      <div className="flex items-start gap-3">
        <NetworkIcon network={account.socialNetwork} size="xl" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold">
            <button type="button" onClick={onEdit} className="text-left hover:underline focus-visible:outline-none focus-visible:underline">
              {account.name}
            </button>
          </h3>
          <p className="text-xs text-muted-foreground">
            {meta.label}
            {!account.isOwn && (
              <span className="ml-1.5 rounded border border-dashed px-1 py-px" title="Подписчиков здесь не считаем — только охват наших постов">
                чужая площадка
              </span>
            )}
            {account.audience ? (
              <span className="ml-1.5 rounded border px-1 py-px font-medium text-foreground" title={`Аудитория: ${audienceLabel(account.audience)}`}>
                {audienceLabel(account.audience)}
              </span>
            ) : (
              account.language && (
                <span className="ml-1.5 rounded border px-1 py-px font-medium uppercase text-foreground" title={languageLabel(account.language)}>
                  {account.language}
                </span>
              )
            )}
          </p>
          {account.url && (
            <a href={account.url} target="_blank" rel="noreferrer noopener" className="mt-0.5 inline-flex max-w-full items-center gap-1 text-xs text-sky-700 dark:text-sky-300 hover:underline">
              <span className="truncate">{account.url.replace(/^https?:\/\//, "")}</span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
              <span className="sr-only">(откроется в новой вкладке)</span>
            </a>
          )}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Действия: ${account.name}`}>
              <MoreHorizontal className="h-4 w-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil className="mr-2 h-4 w-4" aria-hidden /> Изменить
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDelete} className="text-red-700 dark:text-red-300 focus:text-red-700 dark:focus:text-red-300">
              <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Удалить
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {account.postingDescription ? (
        <p className="line-clamp-3 text-sm">{account.postingDescription}</p>
      ) : (
        <p className="text-sm italic text-muted-foreground">Не описано, что постится</p>
      )}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Регулярность</dt>
        <dd>{account.cadence || "—"}</dd>
        <dt className="text-muted-foreground">Время публикации</dt>
        <dd>
          {account.postTime || "любое"}
          {account.timezone && <span className="text-muted-foreground"> · {account.timezone}</span>}
        </dd>
        <dt className="text-muted-foreground">Отзывы</dt>
        <dd title={account.feedbackNextAt ? `Следующая проверка: ${formatShortDateTime(account.feedbackNextAt)}` : undefined}>
          {account.feedbackCheck && account.feedbackCheck !== "off"
            ? FEEDBACK_CHECK_LABELS[account.feedbackCheck as FeedbackCheck] ?? account.feedbackCheck
            : "не проверяем"}
        </dd>
        <dt className="text-muted-foreground">Последняя публикация</dt>
        <dd title={account.lastPublishedAt ? formatShortDateTime(account.lastPublishedAt) : undefined}>
          {account.lastPublishedAt ? formatAgo(account.lastPublishedAt, now) : "не было"}
        </dd>
        <dt className="text-muted-foreground">Ошибки</dt>
        <dd className={cn(account.failedCount > 0 && "flex items-center gap-1 font-medium text-red-700 dark:text-red-300")}>
          {account.failedCount > 0 && <AlertTriangle className="h-3 w-3" aria-hidden />}
          {account.failedCount}
        </dd>
      </dl>
      {(account.formats?.length ?? 0) > 1 && (
        <div className="flex flex-wrap items-center gap-1 text-xs" aria-label="Форматы площадки">
          <span className="text-muted-foreground">Форматы:</span>
          {account.formats!.map((f) => (
            <FormatBadge key={f} network={account.socialNetwork} format={f} size="xs" showPost />
          ))}
        </div>
      )}
      <PublishModeSection account={account} onChanged={onPatched} />
      <div className="mt-auto flex items-center gap-2 border-t pt-3">
        <Switch
          id={`acc-active-${account.id}`}
          checked={account.isActive}
          disabled={toggling}
          onCheckedChange={async (v) => {
            setToggling(true);
            await onToggle(v);
            setToggling(false);
          }}
        />
        <Label htmlFor={`acc-active-${account.id}`} className="text-sm font-normal">
          {account.isActive ? "Активна" : "Выключена"}
        </Label>
      </div>
    </article>
  );
}

// ---- page --------------------------------------------------------------------------------

export default function AccountsPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const { data, error, loading, reload, setData } = useGql<{ accountGroups: AccountGroupRow[] }>(QUERY, { projectId }, [projectId]);
  const [dialog, setDialog] = React.useState<{ account: AccountRow | null; category?: AccountCategory } | null>(null);
  const [deleting, setDeleting] = React.useState<AccountRow | null>(null);

  const groups = data?.accountGroups ?? [];
  const total = groups.reduce((n, g) => n + g.accounts.length, 0);
  const allAccounts = React.useMemo(() => data?.accountGroups.flatMap((g) => g.accounts), [data]);
  const openAccount = React.useCallback((account: AccountRow) => setDialog({ account }), []);
  useUrlEntity("account", allAccounts, dialog?.account?.id ?? null, openAccount);

  // Scroll to audiences / post-types when opened via `?section=audiences` or `?section=post-types`.
  const scrolledSection = React.useRef(false);
  React.useEffect(() => {
    if (scrolledSection.current || total === 0 || typeof window === "undefined") return;
    const section = new URLSearchParams(window.location.search).get("section");
    if (section !== "audiences" && section !== "post-types") return;
    scrolledSection.current = true;
    requestAnimationFrame(() => {
      document.getElementById(section)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, [total]);

  const patch = (id: string, p: Partial<AccountRow>) =>
    setData((d) => (d ? { accountGroups: d.accountGroups.map((g) => ({ ...g, accounts: g.accounts.map((a) => (a.id === id ? { ...a, ...p } : a)) })) } : d));

  const toggle = async (account: AccountRow, isActive: boolean) => {
    try {
      await gql(`mutation G1ToggleAccount($id: ID!, $input: AccountInput!) { updateAccount(id: $id, input: $input) { id } }`, {
        id: account.id,
        input: { isActive },
      });
      setData((d) =>
        d ? { accountGroups: d.accountGroups.map((g) => ({ ...g, accounts: g.accounts.map((a) => (a.id === account.id ? { ...a, isActive } : a)) })) } : d,
      );
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <V2Page
      server={props}
      section="accounts"
      title="Площадки"
      headerActions={
        <Button size="sm" onClick={() => setDialog({ account: null })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Площадка
        </Button>
      }
    >
      {loading && !data ? (
        <LoadingState label="Загружаем площадки…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <div className="space-y-8">
          {total === 0 && (
            <EmptyState
              icon={Store}
              title="Площадок пока нет"
              description="Добавьте каналы, группы, блоги и карточки предприятия, куда агент будет готовить и публиковать посты."
              action={
                <Button onClick={() => setDialog({ account: null })}>
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Добавить площадку
                </Button>
              }
            />
          )}
          {total > 0 && <AudiencesSection projectId={projectId} accounts={groups.flatMap((g) => g.accounts)} onChanged={() => void reload()} />}
          {total > 0 && (
            <p className="rounded-lg border border-dashed px-4 py-2.5 text-sm text-muted-foreground">
              Наборы площадок, форматы по умолчанию и правила по аудиториям теперь настраиваются в разделе{" "}
              <a href={routes.topics(projectId)} className="font-medium text-foreground underline underline-offset-2">
                Темы
              </a>
              .
            </p>
          )}
          {total > 0 &&
            ACCOUNT_CATEGORIES.map((category) => {
              const accounts = groups.find((g) => g.category === category)?.accounts ?? [];
              return (
                <section key={category} aria-labelledby={`cat-${category}`} className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 id={`cat-${category}`} className="text-base font-semibold">
                      {CATEGORY_LABELS[category]}
                    </h2>
                    <CategoryBadge category={category} size="sm" />
                    <span className="text-sm text-muted-foreground">{accounts.length}</span>
                    <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setDialog({ account: null, category })}>
                      <Plus className="mr-1 h-4 w-4" aria-hidden /> Добавить
                    </Button>
                  </div>
                  {accounts.length === 0 ? (
                    <p className="rounded-lg border border-dashed px-4 py-4 text-sm text-muted-foreground">{CATEGORY_HINTS[category]}</p>
                  ) : (
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {accounts.map((a) => (
                        <AccountCard
                          key={a.id}
                          account={a}
                          now={props.now}
                          onEdit={() => setDialog({ account: a })}
                          onDelete={() => setDeleting(a)}
                          onToggle={(v) => toggle(a, v)}
                          onPatched={(p) => patch(a.id, p)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
        </div>
      )}

      <AccountDialog
        open={!!dialog}
        onOpenChange={(o) => !o && setDialog(null)}
        projectId={projectId}
        account={dialog?.account ?? null}
        initialCategory={dialog?.category}
        onSaved={() => void reload()}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить площадку «${deleting?.name ?? ""}»?`}
        description={<p>Это действие нельзя отменить. Чтобы только остановить публикации, выключите площадку переключателем «Активна».</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          await gql(`mutation G1DeleteAccount($id: ID!) { deleteAccount(id: $id) }`, { id: deleting.id });
          toast.success("Площадка удалена");
          await reload();
        }}
      />
    </V2Page>
  );
}
