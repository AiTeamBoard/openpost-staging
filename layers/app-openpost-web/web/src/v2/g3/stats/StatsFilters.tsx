/* Global cross-tab filter bar + status strip for the stats dashboard. */
import * as React from "react";
import { Download, RotateCcw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilterSelect } from "@/v2/g3/ui";
import { networkMeta } from "@/v2/networks";
import { routes } from "@/v2/routes";
import { STATS_AGES, MIN_GROUP, type StatsAge } from "@/v2/statsCompare";
import {
  NONE_KEY,
  type StatsAccountSummary,
  type StatsAudienceRef,
  type StatsBoardRow,
  type StatsFilterState,
  type StatsPeriod,
  type StatsTopicRef,
} from "@/v2/statsAnalytics";
import { formatLabelRu } from "./shared";

const PERIODS: Array<{ value: StatsPeriod; label: string }> = [
  { value: "7d", label: "7 дней" },
  { value: "30d", label: "30 дней" },
  { value: "90d", label: "90 дней" },
  { value: "all", label: "Всё время" },
  { value: "custom", label: "Свой период" },
];

export interface StatsScheduleInfo {
  enabled: boolean;
  time: string;
  includeAccounts: boolean;
  accountFrequency: string;
}

export function StatsFilters({
  projectId,
  filter,
  age,
  allRows,
  accounts,
  audiences,
  topics,
  measuredPosts,
  totalPosts,
  truncated,
  schedule,
  onChange,
  onReset,
  onExportCsv,
}: {
  projectId: string;
  filter: StatsFilterState;
  age: StatsAge;
  allRows: StatsBoardRow[];
  accounts: StatsAccountSummary[];
  audiences: StatsAudienceRef[];
  topics: StatsTopicRef[];
  measuredPosts: number;
  totalPosts: number;
  truncated: boolean;
  schedule?: StatsScheduleInfo;
  onChange: (patch: Partial<StatsFilterState>) => void;
  onReset: () => void;
  onExportCsv: () => void;
}) {
  const networkOptions = React.useMemo(() => {
    const keys = [...new Set(accounts.map((a) => a.socialNetwork))].sort();
    return keys.map((k) => ({ value: k, label: networkMeta(k).label }));
  }, [accounts]);

  const accountOptions = React.useMemo(() => {
    return accounts
      .filter((a) => {
        if (filter.audience) {
          if (filter.audience === NONE_KEY ? a.audienceId !== null : a.audienceId !== filter.audience) return false;
        }
        if (filter.network && a.socialNetwork !== filter.network) return false;
        return true;
      })
      .map((a) => ({ value: a.id, label: a.name }));
  }, [accounts, filter.audience, filter.network]);

  const topicOptions = React.useMemo(() => {
    const list = topics.map((t) => ({ value: t.id, label: t.name }));
    const hasUnlabelled = allRows.some((r) => r.rubricId === null);
    if (hasUnlabelled) list.push({ value: NONE_KEY, label: "Без рубрики" });
    return list;
  }, [topics, allRows]);

  const postTypeOptions = React.useMemo(() => {
    const names = [...new Set(allRows.map((r) => r.postTypeName).filter((x): x is string => Boolean(x)))].sort();
    if (!names.length) return [];
    const list = names.map((n) => ({ value: n, label: n }));
    if (allRows.some((r) => !r.postTypeName)) list.push({ value: NONE_KEY, label: "Без типа" });
    return list;
  }, [allRows]);

  const formatOptions = React.useMemo(() => {
    const formats = [...new Set(allRows.map((r) => r.format || "post"))].sort();
    return formats.map((f) => ({ value: f, label: formatLabelRu(f) }));
  }, [allRows]);

  const audienceOptions = React.useMemo(() => {
    const list = audiences.map((a) => ({ value: a.id, label: a.language ? `${a.name} (${a.language})` : a.name }));
    if (accounts.some((a) => !a.audienceId) || allRows.some((r) => !r.audienceId)) {
      list.push({ value: NONE_KEY, label: "Без аудитории" });
    }
    return list;
  }, [audiences, accounts, allRows]);

  const hasFilters = Boolean(
    filter.period !== "all" ||
      filter.from ||
      filter.to ||
      filter.audience ||
      filter.network ||
      filter.account ||
      filter.topic ||
      filter.postType ||
      filter.format ||
      filter.age !== null ||
      filter.verdict !== "all" ||
      filter.q.trim(),
  );

  return (
    <div className="mb-4 space-y-3 rounded-xl border bg-card p-3 md:p-4">
      <div className="flex flex-wrap items-end gap-3">
        <FilterSelect
          label="Период"
          value={filter.period}
          onChange={(v) => onChange({ period: v as StatsPeriod, ...(v !== "custom" ? { from: "", to: "" } : {}) })}
          options={PERIODS}
          allLabel={null}
          className="min-w-32"
        />

        {filter.period === "custom" && (
          <>
            <div className="flex flex-col gap-1">
              <label htmlFor="stats-from" className="text-xs font-medium text-muted-foreground">
                От
              </label>
              <Input
                id="stats-from"
                type="date"
                className="h-9 w-36"
                value={filter.from}
                onChange={(e) => onChange({ from: e.target.value })}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="stats-to" className="text-xs font-medium text-muted-foreground">
                До
              </label>
              <Input
                id="stats-to"
                type="date"
                className="h-9 w-36"
                value={filter.to}
                onChange={(e) => onChange({ to: e.target.value })}
              />
            </div>
          </>
        )}

        <FilterSelect label="Аудитория" value={filter.audience} onChange={(v) => onChange({ audience: v, account: "" })} options={audienceOptions} className="min-w-40" />
        <FilterSelect label="Соцсеть" value={filter.network} onChange={(v) => onChange({ network: v, account: "" })} options={networkOptions} className="min-w-32" />
        <FilterSelect label="Канал" value={filter.account} onChange={(v) => onChange({ account: v })} options={accountOptions} className="min-w-40" />
        <FilterSelect label="Рубрика" value={filter.topic} onChange={(v) => onChange({ topic: v })} options={topicOptions} className="min-w-36" />
        {postTypeOptions.length > 0 && (
          <FilterSelect label="Тип поста" value={filter.postType} onChange={(v) => onChange({ postType: v })} options={postTypeOptions} className="min-w-32" />
        )}
        <FilterSelect label="Формат" value={filter.format} onChange={(v) => onChange({ format: v })} options={formatOptions} className="min-w-32" />
        <FilterSelect
          label="Срез возраста"
          value={age}
          onChange={(v) => onChange({ age: v as StatsAge })}
          options={STATS_AGES}
          allLabel={null}
          className="min-w-32"
        />

        <div className="flex min-w-44 flex-1 flex-col gap-1">
          <label htmlFor="stats-search" className="text-xs font-medium text-muted-foreground">
            Поиск
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input
              id="stats-search"
              placeholder="Название поста, канал, тема…"
              value={filter.q}
              onChange={(e) => onChange({ q: e.target.value })}
              className="h-9 pl-8"
            />
          </div>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {hasFilters && (
            <Button type="button" size="sm" variant="ghost" onClick={onReset} title="Сбросить все фильтры">
              <RotateCcw className="h-4 w-4" aria-hidden />
              Сбросить
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={onExportCsv}>
            <Download className="h-4 w-4" aria-hidden />
            CSV
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2.5 text-xs text-muted-foreground">
        <span>
          Покрытие: <strong className="font-medium text-foreground">{measuredPosts}</strong> из {totalPosts} постов с цифрами
          {truncated && " (выборка усечена лимитом)"}
        </span>
        <span>
          Норма площадки считается по всем постам канала (минимум {MIN_GROUP} поста с цифрами).
          {age === "now" && " «Сейчас» сравнивает посты разного возраста."}
        </span>
        {schedule && (
          <span className="ml-auto">
            {schedule.enabled ? (
              <>
                Автосбор в <strong className="font-medium text-foreground">{schedule.time}</strong>
                {schedule.includeAccounts ? ` · каналы ${schedule.accountFrequency === "weekly" ? "раз в неделю" : "ежедневно"}` : " · только посты"}
              </>
            ) : (
              <>
                Автосбор выключен ·{" "}
                <a href={routes.settings(projectId)} className="text-primary hover:underline">
                  Настройки проекта
                </a>
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
