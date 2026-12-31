import * as React from "react";
import { AlertTriangle, CheckCircle2, Info, Link2, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { graphqlRequest } from "@/lib/graphql";
import { routes } from "@/v2/routes";
import type { V2ServerProps } from "@/v2/V2Page";
import { G2Page } from "@/v2/g2/G2Page";
import { ErrorState, LoadingState, NativeSelect, Segmented } from "@/v2/g2/ui";

type Tab = "issues" | "plans" | "postTypes" | "audiences" | "publications" | "compare";

interface AccountRef {
  id: string;
  name: string;
  socialNetwork: string;
  category: string;
  audienceId: string | null;
  audienceName: string | null;
  language: string | null;
  isActive: boolean;
  publishMode: string;
  formats: string[];
  reason: string;
}

interface BindingIssue {
  level: "error" | "warning";
  kind: string;
  entityKind: string;
  entityId: string;
  title: string;
  detail: string;
}

interface BindingsReport {
  summary: {
    accountsTotal: number;
    accountsActive: number;
    accountsWithoutAudience: number;
    audiencesTotal: number;
    postTypesTotal: number;
    plansTotal: number;
    plansActive: number;
    chunksActive: number;
    errors: number;
    warnings: number;
  };
  audiences: Array<{
    id: string;
    name: string;
    language: string | null;
    description: string | null;
    accounts: Array<{ id: string; name: string; socialNetwork: string; category: string; isActive: boolean }>;
    postTypes: Array<{ id: string; name: string }>;
    plans: Array<{ id: string; name: string }>;
    chunks: Array<{ id: string; name: string }>;
    openTasks: Array<{ id: string; title: string; type: string }>;
    scheduledVariantCount: number;
    historyVariantCount: number;
  }>;
  postTypes: Array<{
    id: string;
    name: string;
    description: string | null;
    isDefault: boolean;
    enabledCount: number;
    totalCount: number;
    accounts: Array<{ id: string; name: string; socialNetwork: string; category: string; audienceName: string | null; language: string | null; isActive: boolean; formats: string[] }>;
    plans: Array<{ id: string; name: string; isActive: boolean; accountCount: number }>;
    issues: BindingIssue[];
  }>;
  plans: Array<{
    id: string;
    name: string;
    isActive: boolean;
    brief: string;
    postTypeId: string | null;
    postTypeName: string | null;
    topicName: string | null;
    prototypeAccountId: string | null;
    prototypeOk: boolean;
    prototypeReason: string | null;
    accounts: AccountRef[];
    excludedAccounts: AccountRef[];
    disabledInList: AccountRef[];
    staleExcludedAccountIds: string[];
    chunkMatches: Array<{ id: string; name: string; kind: string; required: boolean; source: "manual" | "auto" }>;
    openTaskCount: number;
    scheduledVariantCount: number;
    historyVariantCount: number;
    issues: BindingIssue[];
  }>;
  chunks: Array<{
    id: string;
    name: string;
    kind: string;
    required: boolean;
    auto: boolean;
    isActive: boolean;
    restricted: boolean;
    planRefs: Array<{ id: string; name: string }>;
  }>;
  publications: Array<{
    id: string;
    name: string;
    planName: string | null;
    postTypeName: string | null;
    variants: Array<{
      id: string;
      status: string;
      format: string;
      accountId: string | null;
      accountName: string | null;
      socialNetwork: string | null;
      category: string | null;
      audienceName: string | null;
      language: string | null;
      scope: "current" | "history";
      rule: string;
    }>;
  }>;
  issues: BindingIssue[];
}

interface CompareResult {
  kind: string;
  id: string;
  warnings: string[];
  plans: Array<{
    id: string;
    name: string;
    changed: boolean;
    beforeCount: number;
    afterCount: number;
    added: AccountRef[];
    removed: AccountRef[];
    formatChanges: Array<{ accountId: string; name: string; before: string[]; after: string[] }>;
    prototypeChange: { before: string | null; after: string | null; afterOk: boolean; reason: string | null } | null;
    chunkChanges: { added: Array<{ id: string; name: string }>; removed: Array<{ id: string; name: string }> };
  }>;
}

interface UsageResult {
  kind: string;
  id: string;
  name: string;
  futureRuns: Record<string, unknown>;
  currentWork: {
    openTasks: Array<{ id: string; title: string; type: string; status: string }>;
    scheduledVariants: Array<{ id: string; publicationId: string; format: string }>;
    activeVariantCount: number;
  };
  history: { variantCount: number };
  warnings: string[];
  suggestions: string[];
}

function entityHref(projectId: string, kind: string, id: string): string {
  switch (kind) {
    case "account":
      return routes.account(projectId, id);
    case "plan":
      return routes.plans(projectId);
    case "chunk":
      return routes.chunks(projectId);
    case "publication":
      return routes.publication(projectId, id);
    case "task":
      return routes.task(projectId, id);
    default:
      return routes.accounts(projectId);
  }
}

export default function BindingsPage(server: V2ServerProps) {
  const projectId = server.projectId ?? "";
  return (
    <G2Page server={server} section="bindings" title="Проверка привязок">
      <BindingsView projectId={projectId} />
    </G2Page>
  );
}

function BindingsView({ projectId }: { projectId: string }) {
  const [tab, setTab] = React.useState<Tab>("issues");
  const [report, setReport] = React.useState<BindingsReport | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const data = await graphqlRequest<{ bindingsReport: BindingsReport }>(
        `query BindingsReport($projectId: ID!) { bindingsReport(projectId: $projectId) }`,
        { projectId },
      );
      setReport(data.bindingsReport);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить отчёт привязок");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (loading && !report) return <LoadingState label="Собираем отчёт привязок…" />;
  if (error && !report) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!report) return null;

  const s = report.summary;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Link2 className="h-5 w-5 text-muted-foreground" aria-hidden />
          <h1 className="text-xl font-semibold">Проверка привязок</h1>
        </div>
        <span className="text-xs text-muted-foreground">Только чтение: задания не создаются, даты не меняются.</span>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
          Обновить
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        <StatCard label="Площадки" value={`${s.accountsActive} / ${s.accountsTotal}`} note={s.accountsWithoutAudience ? `${s.accountsWithoutAudience} без аудитории` : undefined} />
        <StatCard label="Аудитории" value={String(s.audiencesTotal)} />
        <StatCard label="Типы постов" value={String(s.postTypesTotal)} />
        <StatCard label="Планы" value={`${s.plansActive} / ${s.plansTotal}`} />
        <StatCard label="Чанки" value={String(s.chunksActive)} />
        <StatCard label="Замечания" value={`${s.errors} / ${s.warnings}`} note="ошибки / пред." tone={s.errors ? "error" : s.warnings ? "warning" : "ok"} />
      </div>

      <Segmented<Tab>
        label="Разделы проверки привязок"
        value={tab}
        onChange={setTab}
        items={[
          { value: "issues", label: `Проблемы (${report.issues.length})` },
          { value: "plans", label: `Планы (${report.plans.length})` },
          { value: "postTypes", label: `Типы (${report.postTypes.length})` },
          { value: "audiences", label: `Аудитории (${report.audiences.length})` },
          { value: "publications", label: `Посты (${report.publications.length})` },
          { value: "compare", label: "Где используется" },
        ]}
      />

      {tab === "issues" && (
        <div className="space-y-2">
          {report.issues.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-100">
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              Конфликтов и предупреждений в привязках не найдено.
            </div>
          ) : (
            report.issues.map((issue, idx) => (
              <div
                key={idx}
                className={cn(
                  "flex flex-wrap items-start gap-2 rounded-lg border p-3 text-sm",
                  issue.level === "error"
                    ? "border-red-300 bg-red-50/70 dark:border-red-800 dark:bg-red-950/30"
                    : "border-amber-300 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/30",
                )}
              >
                {issue.level === "error" ? (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-medium">{issue.title}</div>
                  <div className="text-xs text-muted-foreground">{issue.detail}</div>
                </div>
                <a
                  href={entityHref(projectId, issue.entityKind, issue.entityId)}
                  className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-300"
                >
                  Открыть →
                </a>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "plans" && (
        <div className="space-y-3">
          {report.plans.map((p) => (
            <article key={p.id} className="grid gap-3 rounded-lg border bg-card p-4 lg:grid-cols-2">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-semibold">{p.name}</h2>
                  {!p.isActive && <span className="rounded bg-muted px-1.5 py-0.5 text-xs">на паузе</span>}
                  {p.postTypeName && <span className="rounded border px-1.5 py-0.5 text-xs">тип: {p.postTypeName}</span>}
                  <a href={routes.plans(projectId)} className="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-300">
                    К планам →
                  </a>
                </div>
                <p className="whitespace-pre-wrap rounded bg-muted/40 p-2.5 text-xs text-muted-foreground">{p.brief || "Бриф не заполнен"}</p>
                <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                  <span>Открытых заданий: {p.openTaskCount}</span>
                  <span>Запланировано: {p.scheduledVariantCount}</span>
                  <span>В истории: {p.historyVariantCount}</span>
                </div>
              </div>
              <div className="space-y-2 text-xs">
                <div className="font-medium">Рассчитанный состав ({p.accounts.length})</div>
                {p.accounts.length === 0 ? (
                  <p className="text-red-700 dark:text-red-300">Пустой отбор — запуск будет остановлен.</p>
                ) : (
                  <ul className="space-y-1">
                    {p.accounts.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-center gap-1.5 rounded border px-2 py-1">
                        <a href={routes.account(projectId, a.id)} className="font-medium hover:underline">{a.name}</a>
                        <span className="text-muted-foreground">
                          {a.socialNetwork} · {a.category} · {a.audienceName ?? "без аудитории"} · {a.formats.join(", ")}
                        </span>
                        <span className="ml-auto text-muted-foreground">{a.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {p.disabledInList.length > 0 && (
                  <p className="text-amber-800 dark:text-amber-200">
                    Выключенные в списке: {p.disabledInList.map((a) => a.name).join(", ")}
                  </p>
                )}
                {p.chunkMatches.length > 0 && (
                  <p className="text-muted-foreground">
                    Чанки: {p.chunkMatches.map((c) => `${c.name}${c.required ? " (обяз.)" : ""}`).join(", ")}
                  </p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === "postTypes" && (
        <div className="space-y-3">
          {report.postTypes.map((pt) => (
            <article key={pt.id} className="space-y-2 rounded-lg border bg-card p-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">{pt.name}</h2>
                <span className="rounded bg-muted px-2 py-0.5 text-xs">
                  {pt.enabledCount} / {pt.totalCount} включено
                </span>
                {pt.isDefault && <span className="rounded border px-2 py-0.5 text-xs">по умолчанию</span>}
              </div>
              {pt.description && <p className="text-xs text-muted-foreground">{pt.description}</p>}
              <div className="text-xs">
                <span className="font-medium">Планы на этом типе: </span>
                {pt.plans.length ? pt.plans.map((p) => `${p.name} (${p.accountCount})`).join(", ") : "нет"}
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                {pt.accounts.map((a) => (
                  <a
                    key={a.id}
                    href={routes.account(projectId, a.id)}
                    className={cn(
                      "rounded-full border px-2 py-0.5 hover:bg-accent",
                      !a.isActive && "border-amber-400 text-amber-800 line-through dark:text-amber-200",
                    )}
                  >
                    {a.name} · {a.socialNetwork}/{a.category}
                    {a.formats.length ? ` [${a.formats.join(", ")}]` : ""}
                  </a>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === "audiences" && (
        <div className="space-y-3">
          {report.audiences.map((aud) => (
            <article key={aud.id} className="space-y-2 rounded-lg border bg-card p-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">{aud.name}</h2>
                {aud.language && <span className="rounded bg-muted px-2 py-0.5 text-xs">{aud.language}</span>}
                <span className="text-xs text-muted-foreground">
                  Аккаунты: {aud.accounts.length} · Задания: {aud.openTasks.length} · Запланировано: {aud.scheduledVariantCount} · История: {aud.historyVariantCount}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 text-xs">
                {aud.accounts.map((a) => (
                  <a key={a.id} href={routes.account(projectId, a.id)} className={cn("rounded border px-2 py-0.5 hover:bg-accent", !a.isActive && "opacity-50")}>
                    {a.name} ({a.socialNetwork}, {a.category})
                  </a>
                ))}
              </div>
              <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-3">
                <div>Типы: {aud.postTypes.map((p) => p.name).join(", ") || "—"}</div>
                <div>Планы: {aud.plans.map((p) => p.name).join(", ") || "—"}</div>
                <div>Чанки: {aud.chunks.map((c) => c.name).join(", ") || "—"}</div>
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === "publications" && (
        <div className="space-y-2">
          {report.publications.map((pub) => (
            <article key={pub.id} className="space-y-2 rounded-lg border bg-card p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <a href={routes.publication(projectId, pub.id)} className="text-sm font-semibold hover:underline">{pub.name}</a>
                {pub.planName && <span className="rounded bg-muted px-1.5 py-0.5">план: {pub.planName}</span>}
                {pub.postTypeName && <span className="rounded border px-1.5 py-0.5">тип: {pub.postTypeName}</span>}
              </div>
              <ul className="space-y-1">
                {pub.variants.map((v) => (
                  <li key={v.id} className="flex flex-wrap items-center gap-2 rounded bg-muted/40 px-2 py-1">
                    <span className="font-medium">{v.accountName ?? "—"}</span>
                    <span className="text-muted-foreground">
                      {v.socialNetwork}/{v.category} · {v.audienceName ?? "без аудитории"} · {v.format} · {v.status}
                    </span>
                    <span className="rounded bg-background px-1.5 py-0.5">{v.scope === "current" ? "текущая работа" : "история"}</span>
                    <span className="ml-auto text-muted-foreground">{v.rule}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}

      {tab === "compare" && <UsageAndCompare projectId={projectId} report={report} />}
    </div>
  );
}

function UsageAndCompare({ projectId, report }: { projectId: string; report: BindingsReport }) {
  const [kind, setKind] = React.useState<"account" | "audience" | "postType" | "chunk">("account");
  const options =
    kind === "account"
      ? report.audiences.flatMap((aud) => aud.accounts.map((a) => ({ id: a.id, label: `${a.name} (${a.socialNetwork})` })))
      : kind === "audience"
        ? report.audiences.map((a) => ({ id: a.id, label: a.name }))
        : kind === "postType"
          ? report.postTypes.map((p) => ({ id: p.id, label: p.name }))
          : report.chunks.map((c) => ({ id: c.id, label: c.name }));
  const [selectedId, setSelectedId] = React.useState<string>("");
  const activeId = options.some((o) => o.id === selectedId) ? selectedId : (options[0]?.id ?? "");
  const [usage, setUsage] = React.useState<UsageResult | null>(null);
  const [compare, setCompare] = React.useState<CompareResult | null>(null);
  const [busy, setBusy] = React.useState(false);

  const inspect = async () => {
    if (!activeId) return;
    setBusy(true);
    try {
      const res = await graphqlRequest<{ entityUsage: UsageResult }>(
        `query Usage($p: ID!, $k: String!, $id: ID!) { entityUsage(projectId: $p, kind: $k, id: $id) }`,
        { p: projectId, k: kind, id: activeId },
      );
      setUsage(res.entityUsage);
      if (kind === "account") {
        const diff = await graphqlRequest<{ compareBindingsChange: CompareResult }>(
          `query Diff($p: ID!, $input: JSON!) { compareBindingsChange(projectId: $p, input: $input) }`,
          { p: projectId, input: { kind: "account", id: activeId, patch: { isActive: false } } },
        );
        setCompare(diff.compareBindingsChange);
      } else {
        setCompare(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setUsage(null); setCompare(null); }}>
          <option value="account">Площадка</option>
          <option value="audience">Аудитория</option>
          <option value="postType">Тип поста</option>
          <option value="chunk">Чанк</option>
        </NativeSelect>
        <NativeSelect value={activeId} onChange={(e) => setSelectedId(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.label}</option>
          ))}
        </NativeSelect>
        <Button size="sm" onClick={() => void inspect()} disabled={busy || !activeId}>
          Показать зависимости
        </Button>
      </div>

      {usage && (
        <div className="space-y-2 text-xs">
          {usage.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5 rounded bg-amber-50 p-2 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{w}</span>
            </div>
          ))}
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded border p-2">
              <div className="font-semibold">Текущая работа</div>
              <div>Открытых заданий: {usage.currentWork.openTasks.length}</div>
              <div>Запланировано: {usage.currentWork.scheduledVariants.length}</div>
              <div>Активных вариантов: {usage.currentWork.activeVariantCount}</div>
            </div>
            <div className="rounded border p-2">
              <div className="font-semibold">История</div>
              <div>Завершённых / отменённых вариантов: {usage.history.variantCount}</div>
            </div>
            <div className="rounded border p-2">
              <div className="font-semibold">Рекомендации</div>
              <ul className="list-disc pl-4">
                {usage.suggestions.map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </div>
          </div>
        </div>
      )}

      {compare && (
        <div className="space-y-2 border-t pt-3 text-xs">
          <div className="font-semibold">Симуляция «Если отключить площадку» (Сейчас / После изменения)</div>
          {compare.plans.length === 0 ? (
            <p className="text-muted-foreground">Ни один план не изменится.</p>
          ) : (
            compare.plans.map((p) => (
              <div key={p.id} className="rounded border p-2">
                <div className="font-medium">{p.name}: {p.beforeCount} → {p.afterCount}</div>
                {p.removed.length > 0 && <div className="text-red-700 dark:text-red-300">Уберётся: {p.removed.map((a) => a.name).join(", ")}</div>}
                {p.added.length > 0 && <div className="text-emerald-700 dark:text-emerald-300">Добавится: {p.added.map((a) => a.name).join(", ")}</div>}
                {p.prototypeChange && !p.prototypeChange.afterOk && (
                  <div className="text-red-700 dark:text-red-300">Основа станет недоступной: {p.prototypeChange.reason}</div>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "ok" | "warning" | "error" }) {
  return (
    <div
      className={cn(
        "rounded-lg border bg-card p-3",
        tone === "error" && "border-red-300 dark:border-red-800",
        tone === "warning" && "border-amber-300 dark:border-amber-800",
        tone === "ok" && "border-emerald-300 dark:border-emerald-800",
      )}
    >
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
      {note && <div className="text-[11px] text-muted-foreground">{note}</div>}
    </div>
  );
}
