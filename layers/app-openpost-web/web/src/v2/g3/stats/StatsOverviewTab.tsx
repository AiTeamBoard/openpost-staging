/* Tab 1: «Обзор» — executive dashboard with reach timeline, subscribers chart, 3 clickable rankings, and top/bottom posts. */
import * as React from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { NetworkBadge } from "@/components/v2";
import { BarLineChart, HorizontalBars, LineChart } from "@/components/v2/charts";
import { cn } from "@/lib/utils";
import { formatShortDateTime } from "@/v2/format";
import type { SocialNetwork } from "@/v2/types";
import {
  reachTimeline,
  subscribersTimeline,
  summarizeAudiences,
  summarizeChannels,
  summarizeRubrics,
  type AccountStat,
  type ComparedStatsRow,
  type PeriodBounds,
  type StatsAccountSummary,
  type StatsAge,
  type StatsFilterState,
} from "@/v2/statsAnalytics";
import { fmtNum, fmtPct, fmtRatio, VerdictBadge } from "./shared";

function MiniPostList({
  title,
  icon: Icon,
  iconClass,
  rows,
  age,
  emptyText,
  onSelectPost,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  iconClass: string;
  rows: ComparedStatsRow[];
  age: StatsAge;
  emptyText: string;
  onSelectPost: (row: ComparedStatsRow) => void;
}) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
        <Icon className={cn("h-4 w-4", iconClass)} aria-hidden />
        {title}
      </h3>
      {!rows.length ? (
        <p className="py-4 text-center text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        <ul className="divide-y">
          {rows.map((r) => (
            <li key={r.variantId}>
              <button
                type="button"
                onClick={() => onSelectPost(r)}
                className="flex w-full items-center gap-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{r.title}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {r.socialNetwork && <NetworkBadge network={r.socialNetwork as SocialNetwork} />}
                    <span className="truncate">{r.accountName}</span>
                    <span>· {formatShortDateTime(r.publishedAt)}</span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-sm font-semibold tabular-nums">{fmtNum(r[age]?.reach)}</div>
                  <div className="mt-0.5">
                    <VerdictBadge ratio={r.ratio} verdict={r.verdict} emptyLabel="—" />
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function StatsOverviewTab({
  rows,
  accounts,
  accountStats,
  age,
  bounds,
  filter,
  onFilterChange,
  onSelectPost,
}: {
  rows: ComparedStatsRow[];
  accounts: StatsAccountSummary[];
  accountStats: AccountStat[];
  age: StatsAge;
  bounds: PeriodBounds;
  filter: StatsFilterState;
  onFilterChange: (patch: Partial<StatsFilterState>) => void;
  onSelectPost: (row: ComparedStatsRow) => void;
}) {
  const [subMode, setSubMode] = React.useState<"channels" | "audiences" | "total">("channels");

  const timeline = React.useMemo(() => reachTimeline(rows, age), [rows, age]);
  const subSeries = React.useMemo(() => subscribersTimeline(accounts, accountStats, subMode, bounds), [accounts, accountStats, subMode, bounds]);
  const audienceBars = React.useMemo(() => summarizeAudiences(accounts, rows, accountStats, age, bounds), [accounts, rows, accountStats, age, bounds]);
  const rubricBars = React.useMemo(() => summarizeRubrics(rows, age, "topic"), [rows, age]);
  const channelBars = React.useMemo(() => summarizeChannels(accounts, rows, accountStats, age, bounds).slice(0, 8), [accounts, rows, accountStats, age, bounds]);

  const measured = rows.filter((r) => r[age]?.reach !== null && r[age]?.reach !== undefined);
  const topBest = [...measured]
    .sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1) || (b[age]!.reach ?? 0) - (a[age]!.reach ?? 0))
    .slice(0, 5);
  const topWorst = [...measured]
    .filter((r) => r.verdict === "worse" || (r.ratio !== null && r.ratio < 1))
    .sort((a, b) => (a.ratio ?? 999) - (b.ratio ?? 999) || (a[age]!.reach ?? 0) - (b[age]!.reach ?? 0))
    .slice(0, 5);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-xl border bg-card p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Динамика охвата и публикаций</h3>
              <p className="text-xs text-muted-foreground">Суммарный охват и число выходов по дате публикации</p>
            </div>
          </div>
          <BarLineChart buckets={timeline} />
        </section>

        <section className="rounded-xl border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Подписчики каналов во времени</h3>
              <p className="text-xs text-muted-foreground">По замерам каналов</p>
            </div>
            <div className="inline-flex rounded-md border bg-muted/50 p-0.5 text-xs">
              {(
                [
                  ["channels", "Каналы"],
                  ["audiences", "Аудитории"],
                  ["total", "Сумма"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSubMode(key)}
                  className={cn(
                    "rounded px-2 py-1 font-medium transition-colors",
                    subMode === key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <LineChart
            series={subSeries}
            emptyText="Нет замеров подписчиков за выбранный период. Нажмите «Собрать статистику канала» во вкладке «По каналам» или включите автосбор."
          />
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-xl border bg-card p-4">
          <h3 className="mb-1 text-sm font-semibold">По аудиториям</h3>
          <p className="mb-3 text-xs text-muted-foreground">Нажмите, чтобы отфильтровать экран</p>
          <HorizontalBars
            defaultColor="#2563eb"
            items={audienceBars.map((a) => ({
              key: a.key,
              label: a.language ? `${a.name} (${a.language})` : a.name,
              value: a.reachTotal ?? 0,
              displayValue: fmtNum(a.reachTotal),
              sublabel: `${fmtPct(a.reachSharePct, 0)} охвата · подп. ${fmtNum(a.subscribersTotal)} · постов ${a.postsTotal}`,
              active: filter.audience === a.key,
            }))}
            onSelect={(key) => onFilterChange({ audience: filter.audience === key ? "" : key, account: "" })}
          />
        </section>

        <section className="rounded-xl border bg-card p-4">
          <h3 className="mb-1 text-sm font-semibold">По рубрикам (темам)</h3>
          <p className="mb-3 text-xs text-muted-foreground">С индексом относительно медианы площадки</p>
          <HorizontalBars
            defaultColor="#8b5cf6"
            items={rubricBars.map((r) => ({
              key: r.key,
              label: r.label,
              color: r.color ?? "#94a3b8",
              value: r.reachTotal ?? 0,
              displayValue: fmtNum(r.reachTotal),
              sublabel: `медиана ${fmtNum(r.medianReach)} · индекс ${fmtRatio(r.indexRatio)} · постов ${r.variantsCount}`,
              active: filter.topic === r.key,
            }))}
            onSelect={(key) => onFilterChange({ topic: filter.topic === key ? "" : key })}
          />
        </section>

        <section className="rounded-xl border bg-card p-4">
          <h3 className="mb-1 text-sm font-semibold">По каналам (топ)</h3>
          <p className="mb-3 text-xs text-muted-foreground">Площадки по суммарному охвату</p>
          <HorizontalBars
            defaultColor="#10b981"
            items={channelBars.map((c) => ({
              key: c.account.id,
              label: c.account.name,
              value: c.reachTotal ?? 0,
              displayValue: fmtNum(c.reachTotal),
              sublabel: `медиана ${fmtNum(c.medianReach)} · подп. ${fmtNum(c.subscribers)} · постов ${c.postsTotal}`,
              active: filter.account === c.account.id,
            }))}
            onSelect={(key) => onFilterChange({ account: filter.account === key ? "" : key })}
          />
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <MiniPostList
          title="Лучшие посты"
          icon={ArrowUpRight}
          iconClass="text-emerald-600 dark:text-emerald-400"
          rows={topBest}
          age={age}
          emptyText="Пока нет замеренных постов."
          onSelectPost={onSelectPost}
        />
        <MiniPostList
          title="Слабее обычного"
          icon={ArrowDownRight}
          iconClass="text-red-600 dark:text-red-400"
          rows={topWorst}
          age={age}
          emptyText="Постов ниже медианы площадки не найдено."
          onSelectPost={onSelectPost}
        />
      </div>
    </div>
  );
}
