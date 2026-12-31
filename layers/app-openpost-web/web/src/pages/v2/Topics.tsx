// Screen 15 «Темы» (UI-v2 §15, unified with former «Типы постов» in УН-2).
import { useUrlEntity } from "@/v2/url";
import * as React from "react";
import { Loader2, Pencil, Plus, Star, Tags, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { NetworkIcon, ShareButton } from "@/components/v2";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { blankToNull, gql, readError, TOPIC_FIELDS, useGql, type AudienceRuleRow, type TopicRow } from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, Field, FormError, LoadingState } from "@/v2/g1/ui";
import { audienceGroups, GroupedChips, type ChoiceAccount } from "@/v2/postTypes";
import { formatLabel, formatsOfNetwork, type VariantFormat } from "@/v2/formats";
import { ACCOUNT_CATEGORIES } from "@/v2/types";
import { CATEGORY_LABELS, networkMeta } from "@/v2/networks";
import { audienceLabel } from "@/v2/audiences";

interface AudienceOption {
  id: string;
  name: string;
  language: string | null;
}

const QUERY = `query G1Topics($projectId: ID!) {
  topics(projectId: $projectId) { ${TOPIC_FIELDS} }
  accounts(projectId: $projectId) { id name socialNetwork category url isActive language publishMode formats audience { id name language } }
  audiences(projectId: $projectId) { id name language }
}`;

const PALETTE = ["#2563EB", "#0EA5E9", "#14B8A6", "#22C55E", "#EAB308", "#F97316", "#EF4444", "#EC4899", "#8B5CF6", "#64748B"];

const PREVIEW_QUERY = `query TopicRulePreview($projectId: ID!, $input: JSON!) {
  previewAudienceSelection(projectId: $projectId, input: $input)
}`;

interface SelectionPreview {
  included: Array<{ accountId: string; name: string; socialNetwork: string; formats: VariantFormat[]; reason: string }>;
  excluded: Array<{ accountId: string; name: string; reason: string }>;
  needsDecision: Array<{ accountId: string; name: string; issue: string }>;
  outputCount: number;
}

interface TopicDraft {
  name: string;
  color: string;
  prompt: string;
  expectedOutput: string;
  isDefault: boolean;
  selectionMode: "accounts" | "rules";
  accountIds: string[];
  excludedAccountIds: string[];
  audienceRules: AudienceRuleRow[];
  networkFormats: Record<string, VariantFormat[]>;
  variantFormats: Record<string, VariantFormat[]>;
}

function draftFrom(t: TopicRow | null, index: number): TopicDraft {
  return {
    name: t?.name ?? "",
    color: t?.color ?? PALETTE[index % PALETTE.length],
    prompt: t?.prompt ?? "",
    expectedOutput: t?.expectedOutput ?? "",
    isDefault: Boolean(t?.isDefault),
    selectionMode: t?.selectionMode === "rules" ? "rules" : "accounts",
    accountIds: t?.accountIds ?? [],
    excludedAccountIds: t?.excludedAccountIds ?? [],
    audienceRules: Array.isArray(t?.audienceRules) ? t!.audienceRules : [],
    networkFormats: (t?.networkFormats ?? {}) as Record<string, VariantFormat[]>,
    variantFormats: (t?.variantFormats ?? {}) as Record<string, VariantFormat[]>,
  };
}

function AudienceRulesEditor({
  rules,
  audiences,
  accounts,
  networkFormats,
  excludedAccountIds,
  onChangeRules,
  onChangeNetworkFormats,
  onChangeExcluded,
}: {
  rules: AudienceRuleRow[];
  audiences: AudienceOption[];
  accounts: ChoiceAccount[];
  networkFormats: Record<string, VariantFormat[]>;
  excludedAccountIds: string[];
  onChangeRules: (next: AudienceRuleRow[]) => void;
  onChangeNetworkFormats: (next: Record<string, VariantFormat[]>) => void;
  onChangeExcluded: (next: string[]) => void;
}) {
  const networks = [...new Set(accounts.map((a) => a.socialNetwork))];
  const toggleItem = (list: string[] | undefined, item: string) => {
    const cur = list ?? [];
    return cur.includes(item) ? cur.filter((x) => x !== item) : [...cur, item];
  };
  const patchRule = (index: number, patch: Partial<AudienceRuleRow>) =>
    onChangeRules(rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Правила отбора по аудиториям</p>
          <p className="text-xs text-muted-foreground">Внутри строки условия соединяются (И), разные строки объединяются (ИЛИ). Пустой список не расширяется до всего проекта.</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => onChangeRules([...rules, { audienceIds: [], categories: ["social"], networks: [] }])}>
          <Plus className="mr-1 h-3.5 w-3.5" aria-hidden /> Строка
        </Button>
      </div>

      {rules.length === 0 ? (
        <p className="text-xs text-muted-foreground">Нет строк — добавьте правило, чтобы площадки подбирались автоматически.</p>
      ) : (
        <div className="space-y-2.5">
          {rules.map((rule, idx) => (
            <div key={idx} className="space-y-2 rounded-md border bg-card p-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Правило {idx + 1}</span>
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6" aria-label={`Удалить правило ${idx + 1}`} onClick={() => onChangeRules(rules.filter((_, i) => i !== idx))}>
                  <X className="h-3.5 w-3.5" aria-hidden />
                </Button>
              </div>
              {audiences.length > 0 && (
                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">Аудитории</span>
                  <div className="flex flex-wrap gap-1.5">
                    {audiences.map((aud) => {
                      const on = (rule.audienceIds ?? []).includes(aud.id);
                      return (
                        <Button key={aud.id} type="button" size="sm" className="h-7 text-xs" variant={on ? "default" : "outline"} aria-pressed={on} onClick={() => patchRule(idx, { audienceIds: toggleItem(rule.audienceIds, aud.id) })}>
                          {audienceLabel(aud)}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Категории</span>
                <div className="flex flex-wrap gap-1.5">
                  {ACCOUNT_CATEGORIES.map((cat) => {
                    const on = (rule.categories ?? []).includes(cat);
                    return (
                      <Button key={cat} type="button" size="sm" className="h-7 text-xs" variant={on ? "secondary" : "outline"} aria-pressed={on} onClick={() => patchRule(idx, { categories: toggleItem(rule.categories, cat) })}>
                        {CATEGORY_LABELS[cat]}
                      </Button>
                    );
                  })}
                </div>
              </div>
              {networks.length > 0 && (
                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">Сети (пусто = любые)</span>
                  <div className="flex flex-wrap gap-1.5">
                    {networks.map((net) => {
                      const on = (rule.networks ?? []).includes(net);
                      return (
                        <Button key={net} type="button" size="sm" className="h-7 gap-1 text-xs" variant={on ? "secondary" : "outline"} aria-pressed={on} onClick={() => patchRule(idx, { networks: toggleItem(rule.networks, net) })}>
                          <NetworkIcon network={net} size="xs" decorative />
                          {networkMeta(net).label}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {networks.some((net) => formatsOfNetwork(net).length > 1) && (
        <div className="space-y-1.5 border-t pt-2.5">
          <p className="text-xs font-medium">Форматы по умолчанию для сетей</p>
          {networks.filter((net) => formatsOfNetwork(net).length > 1).map((net) => {
            const allowed = formatsOfNetwork(net);
            const selected = networkFormats[net] ?? [];
            return (
              <div key={net} className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex min-w-28 items-center gap-1 text-xs">
                  <NetworkIcon network={net} size="xs" decorative />
                  {networkMeta(net).label}
                </span>
                {allowed.map((fmt) => {
                  const on = selected.includes(fmt);
                  return (
                    <Button
                      key={fmt}
                      type="button"
                      size="sm"
                      className="h-6 text-[11px]"
                      variant={on ? "secondary" : "outline"}
                      aria-pressed={on}
                      onClick={() => {
                        const next = on ? selected.filter((x) => x !== fmt) : [...selected, fmt];
                        const copy = { ...networkFormats };
                        if (next.length) copy[net] = next;
                        else delete copy[net];
                        onChangeNetworkFormats(copy);
                      }}
                    >
                      {formatLabel(net, fmt)}
                    </Button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {accounts.length > 0 && (
        <div className="space-y-1.5 border-t pt-2.5">
          <p className="text-xs font-medium">Постоянные исключения</p>
          <GroupedChips
            accounts={accounts}
            value={excludedAccountIds}
            onToggle={(id) => onChangeExcluded(excludedAccountIds.includes(id) ? excludedAccountIds.filter((x) => x !== id) : [...excludedAccountIds, id])}
          />
        </div>
      )}
    </div>
  );
}

function TopicDialog({
  open,
  onOpenChange,
  projectId,
  topic,
  accounts,
  audiences,
  nextIndex,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: string;
  topic: TopicRow | null;
  accounts: ChoiceAccount[];
  audiences: AudienceOption[];
  nextIndex: number;
  onSaved: () => void;
}) {
  const [draft, setDraft] = React.useState<TopicDraft>(() => draftFrom(topic, nextIndex));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [preview, setPreview] = React.useState<SelectionPreview | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setDraft(draftFrom(topic, nextIndex));
    setError(null);
    setPreview(null);
    // By id: a live refetch hands in a new `topic` (and maybe nextIndex) and must not wipe the open form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, topic?.id]);

  // Live preview of A2 audience rules.
  const ruleKey = JSON.stringify([open, projectId, draft.selectionMode, draft.audienceRules, draft.networkFormats, draft.excludedAccountIds]);
  React.useEffect(() => {
    if (!open || draft.selectionMode !== "rules") {
      setPreview(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      gql<{ previewAudienceSelection: SelectionPreview }>(PREVIEW_QUERY, {
        projectId,
        input: {
          selectionMode: "rules",
          audienceRules: draft.audienceRules,
          networkFormats: draft.networkFormats,
          excludedAccountIds: draft.excludedAccountIds,
        },
      })
        .then((r) => alive && setPreview(r.previewAudienceSelection))
        .catch(() => alive && setPreview(null));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruleKey]);

  const set = <K extends keyof TopicDraft>(k: K, v: TopicDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const badField = error ? readError(error).field : null;

  const addable = (audienceGroups(accounts) ?? [])
    .filter((g) => g.key !== "none")
    .map((g) => ({ ...g, ids: g.accounts.filter((a) => a.isActive !== false && !draft.accountIds.includes(a.id)).map((a) => a.id) }))
    .filter((g) => g.ids.length > 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const input = {
      name: draft.name.trim(),
      color: draft.color,
      prompt: blankToNull(draft.prompt),
      expectedOutput: blankToNull(draft.expectedOutput),
      isDefault: draft.isDefault,
      selectionMode: draft.selectionMode,
      accountIds: draft.accountIds,
      excludedAccountIds: draft.excludedAccountIds,
      audienceRules: draft.audienceRules,
      networkFormats: draft.networkFormats,
      variantFormats: Object.fromEntries(Object.entries(draft.variantFormats).filter(([id]) => draft.accountIds.includes(id))),
      // Legacy `formats` is intentionally omitted from the UI form so API values stay intact.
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
            <DialogDescription>Тема задаёт агенту промпт, ожидаемый результат, площадки по умолчанию и форматы на каждой площадке.</DialogDescription>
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
          <Field label="Промпт / описание" htmlFor="topic-prompt" hint="Что и как писать в рамках темы: структура, тон, акценты, призыв к действию.">
            <Textarea id="topic-prompt" rows={4} value={draft.prompt} onChange={(e) => set("prompt", e.target.value)} placeholder="Расскажи об акции: что, для кого, сроки, условия. Закончи призывом забронировать стол." />
          </Field>
          <Field label="Ожидаемый результат" htmlFor="topic-output" hint="Каким должен быть готовый пост: длина, медиа, заголовок.">
            <Textarea id="topic-output" rows={2} value={draft.expectedOutput} onChange={(e) => set("expectedOutput", e.target.value)} placeholder="Пост до 800 знаков, 1–3 фото блюд" />
          </Field>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">Площадки по умолчанию</span>
              <div className="ml-auto inline-flex rounded-md border bg-muted/50 p-0.5 text-xs" role="tablist" aria-label="Способ выбора площадок">
                {(
                  [
                    ["accounts", "Конкретные площадки"],
                    ["rules", "По аудиториям"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={draft.selectionMode === mode}
                    onClick={() => set("selectionMode", mode)}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium transition-colors",
                      draft.selectionMode === mode ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {draft.selectionMode === "accounts" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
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
                  <p className="text-sm text-muted-foreground">В проекте пока нет площадок.</p>
                )}

                {draft.accountIds.length > 0 && (
                  <fieldset className="space-y-2 rounded-lg border p-3">
                    <legend className="px-1 text-sm font-medium">Форматы по площадкам</legend>
                    <p className="text-xs text-muted-foreground">Первый выбранный формат используется для первого варианта на площадке.</p>
                    {accounts.filter((a) => draft.accountIds.includes(a.id)).map((account) => {
                      const allowed = formatsOfNetwork(account.socialNetwork, account.formats);
                      const configured = (draft.variantFormats[account.id] ?? []).filter((format) => allowed.includes(format));
                      const selected = configured.length ? configured : [allowed[0]];
                      return (
                        <div key={account.id} className="flex flex-wrap items-center gap-1.5" role="group" aria-label={account.name}>
                          <span className="mr-1 inline-flex items-center gap-1 text-sm">
                            <NetworkIcon network={account.socialNetwork} size="xs" decorative />
                            {account.name}
                          </span>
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
                              {selected[0] === format && <Star className="ml-1 h-3 w-3" aria-label="Первый формат" />}
                            </Button>
                          ))}
                        </div>
                      );
                    })}
                  </fieldset>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <AudienceRulesEditor
                  rules={draft.audienceRules}
                  audiences={audiences}
                  accounts={accounts}
                  networkFormats={draft.networkFormats}
                  excludedAccountIds={draft.excludedAccountIds}
                  onChangeRules={(v) => set("audienceRules", v)}
                  onChangeNetworkFormats={(v) => set("networkFormats", v)}
                  onChangeExcluded={(v) => set("excludedAccountIds", v)}
                />
                {preview && (
                  <div className="space-y-1 rounded-md border bg-card p-2.5 text-xs">
                    <p className="font-medium">
                      Войдут: {preview.included.length} площадок · {preview.outputCount} выходов
                      {preview.needsDecision.length > 0 && (
                        <span className="ml-2 text-amber-700 dark:text-amber-300">Требуют решения: {preview.needsDecision.length}</span>
                      )}
                    </p>
                    {preview.included.length > 0 && (
                      <p className="text-muted-foreground">{preview.included.map((a) => `${a.name} (${a.formats.map((f) => formatLabel(a.socialNetwork, f)).join(", ")})`).join(" · ")}</p>
                    )}
                    {preview.needsDecision.length > 0 && (
                      <p className="text-amber-700 dark:text-amber-300">{preview.needsDecision.map((d) => `${d.name}: ${d.issue}`).join(" · ")}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Switch id="topic-default" checked={draft.isDefault} onCheckedChange={(v) => set("isDefault", v)} />
            <Label htmlFor="topic-default" className="text-sm font-normal">
              По умолчанию — выбрана сразу в новой публикации и задании
            </Label>
          </div>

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
  const { data, error, loading, reload } = useGql<{ topics: TopicRow[]; accounts: ChoiceAccount[]; audiences: AudienceOption[] }>(QUERY, { projectId }, [projectId]);
  const [dialog, setDialog] = React.useState<{ topic: TopicRow | null } | null>(null);
  const [deleting, setDeleting] = React.useState<TopicRow | null>(null);
  const topics = data?.topics ?? [];
  const accounts = data?.accounts ?? [];
  const audiences = data?.audiences ?? [];
  const byAccountId = React.useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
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
          description="Темы объединяют промпт, ожидаемый результат, цвет метки, площадки по умолчанию и форматы на каждой площадке."
          action={
            <Button onClick={() => setDialog({ topic: null })}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Создать тему
            </Button>
          }
        />
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {topics.map((t) => {
            const list = t.accountIds.map((id) => byAccountId.get(id)).filter(Boolean) as ChoiceAccount[];
            return (
              <li key={t.id} className="flex items-start gap-3 p-4">
                <span aria-hidden className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: t.color ?? "#94A3B8" }} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={() => setDialog({ topic: t })} className="text-left font-medium hover:underline focus-visible:outline-none focus-visible:underline">
                      {t.name}
                    </button>
                    {t.isDefault && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                        <Star className="h-3 w-3 fill-current" aria-hidden /> по умолчанию
                      </span>
                    )}
                    {t.selectionMode === "rules" && (
                      <span className="rounded-full border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground">
                        по аудиториям ({t.audienceRules.length})
                      </span>
                    )}
                  </div>
                  {t.prompt ? <p className="line-clamp-2 text-sm text-muted-foreground">{t.prompt}</p> : <p className="text-sm italic text-muted-foreground">Без промпта</p>}
                  {t.expectedOutput && (
                    <p className="line-clamp-1 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground/70">Результат:</span> {t.expectedOutput}
                    </p>
                  )}
                  {t.selectionMode === "accounts" && list.length > 0 && (
                    <ul className="flex flex-wrap gap-1.5 pt-0.5">
                      {list.map((a) => (
                        <li
                          key={a.id}
                          className={cn("inline-flex items-center gap-1 rounded-full border bg-muted/30 px-2 py-0.5 text-[11px]", a.isActive === false && "opacity-60")}
                          title={a.isActive === false ? `${a.name} (выключена)` : a.name}
                        >
                          <NetworkIcon network={a.socialNetwork} url={a.url} size="xs" decorative />
                          <span className="max-w-[9rem] truncate">{a.name}</span>
                          <span className="text-muted-foreground">
                            · {((t.variantFormats[a.id]?.length ? t.variantFormats[a.id] : formatsOfNetwork(a.socialNetwork, a.formats).slice(0, 1)) as VariantFormat[])
                              .map((format) => formatLabel(a.socialNetwork, format)).join(", ")}
                          </span>
                        </li>
                      ))}
                    </ul>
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
            );
          })}
        </ul>
      )}

      <TopicDialog
        open={!!dialog}
        onOpenChange={(o) => !o && setDialog(null)}
        projectId={projectId}
        topic={dialog?.topic ?? null}
        accounts={accounts}
        audiences={audiences}
        nextIndex={topics.length}
        onSaved={() => void reload()}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить тему «${deleting?.name ?? ""}»?`}
        description={<p>Контент-планы, наследующие площадки этой темы, сохранят свой текущий список площадок.</p>}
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
