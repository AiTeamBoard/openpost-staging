/* Tab 2: «По постам» — toggle between per-platform variants and cross-channel publications. */
import * as React from "react";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormatBadge, NetworkBadge } from "@/components/v2";
import { Sparkline } from "@/components/v2/charts";
import { cn } from "@/lib/utils";
import { formatShortDateTime } from "@/v2/format";
import { isVariantFormat } from "@/v2/formats";
import { FilterSelect } from "@/v2/g3/ui";
import type { SocialNetwork } from "@/v2/types";
import { STATS_AGES, type StatsAge } from "@/v2/statsCompare";
import {
  groupByPublication,
  sortPostRows,
  type ComparedStatsRow,
  type StatsFilterState,
  type StatsPostMode,
  type StatsPostSort,
  type StatsVerdictFilter,
} from "@/v2/statsAnalytics";
import { fmtNum, fmtPct, fmtRatio, TopicDot, VerdictBadge } from "./shared";

const VERDICT_PILLS: Array<{ value: StatsVerdictFilter; label: string }> = [
  { value: "all", label: "Все" },
  { value: "better", label: "Лучше обычного" },
  { value: "usual", label: "Как обычно" },
  { value: "worse", label: "Хуже обычного" },
  { value: "empty", label: "Без цифр" },
];

const SORT_OPTIONS: Array<{ value: StatsPostSort; label: string }> = [
  { value: "best", label: "Сначала лучшие (×ratio)" },
  { value: "worst", label: "Сначала худшие (×ratio)" },
  { value: "reach", label: "Больше охвата" },
  { value: "engagement", label: "Больше реакций" },
  { value: "new", label: "Сначала новые" },
];

export function StatsPostsTab({
  rows,
  age,
  mode,
  filter,
  onModeChange,
  onFilterChange,
  onSelectPost,
}: {
  rows: ComparedStatsRow[];
  age: StatsAge;
  mode: StatsPostMode;
  filter: StatsFilterState;
  onModeChange: (m: StatsPostMode) => void;
  onFilterChange: (patch: Partial<StatsFilterState>) => void;
  onSelectPost: (row: ComparedStatsRow) => void;
}) {
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const toggleExpand = (pubId: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(pubId)) next.delete(pubId);
      else next.add(pubId);
      return next;
    });

  const sortedVariants = React.useMemo(() => sortPostRows(rows, filter.order, age), [rows, filter.order, age]);
  const publicationGroups = React.useMemo(() => groupByPublication(rows, age), [rows, age]);
  const hasActions = React.useMemo(
    () => rows.some((r) => r[age]?.clicks !== null || r[age]?.follows !== null || r[age]?.avgWatchSec !== null),
    [rows, age],
  );
  const chosenCol = (key: StatsAge) => (key === age ? "bg-muted/60 font-semibold" : undefined);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
        <div className="inline-flex rounded-md border bg-muted/50 p-0.5 text-xs">
          {(
            [
              ["variants", "По площадкам (варианты)"],
              ["publications", "По публикациям (сводно)"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onModeChange(key)}
              className={cn(
                "rounded px-2.5 py-1.5 font-medium transition-colors",
                mode === key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1">
          {VERDICT_PILLS.map((p) => (
            <button
              key={p.value}
              type="button"
              onClick={() => onFilterChange({ verdict: p.value })}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                filter.verdict === p.value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-background text-muted-foreground hover:bg-muted",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>

        {mode === "variants" && (
          <div className="ml-auto">
            <FilterSelect
              label="Сортировка"
              value={filter.order}
              onChange={(v) => onFilterChange({ order: v as StatsPostSort })}
              options={SORT_OPTIONS}
              allLabel={null}
              className="min-w-44"
            />
          </div>
        )}
      </div>

      {!rows.length ? (
        <div className="rounded-xl border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">
          По выбранным фильтрам публикаций не найдено.
        </div>
      ) : mode === "variants" ? (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-56">Пост</TableHead>
                <TableHead>Площадка</TableHead>
                <TableHead>Результат</TableHead>
                {STATS_AGES.map((a) => (
                  <TableHead key={a.value} className={cn("text-right whitespace-nowrap", chosenCol(a.value))}>
                    {a.label}
                  </TableHead>
                ))}
                <TableHead className="text-center">Рост</TableHead>
                <TableHead className="text-right whitespace-nowrap">Реакции / ER</TableHead>
                {hasActions && <TableHead className="text-right whitespace-nowrap">Действия</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedVariants.map((r) => {
                const pt = r[age];
                const breakdown = pt
                  ? `Лайки: ${fmtNum(pt.likes)} · Комм.: ${fmtNum(pt.comments)} · Репосты: ${fmtNum(pt.shares)} · Сохр.: ${fmtNum(pt.saves)}`
                  : "Нет замера";
                return (
                  <TableRow
                    key={r.variantId}
                    className="cursor-pointer hover:bg-muted/40"
                    onClick={() => onSelectPost(r)}
                  >
                    <TableCell className="min-w-56 max-w-80">
                      <div className="line-clamp-2 font-medium">{r.title}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>{formatShortDateTime(r.publishedAt)}</span>
                        {r.socialNetwork && isVariantFormat(r.format) && r.format !== "post" && (
                          <FormatBadge network={r.socialNetwork as SocialNetwork} format={r.format} size="xs" />
                        )}
                        <TopicDot name={r.rubricName} color={r.rubricColor} empty="без рубрики" />
                        {r.postTypeName && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">{r.postTypeName}</span>}
                        {r.url && (
                          <a
                            href={r.url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Открыть пост на площадке"
                            className="hover:text-foreground"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                          </a>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {r.socialNetwork && <NetworkBadge network={r.socialNetwork as SocialNetwork} />}
                      <div className="mt-0.5 text-xs text-muted-foreground">{r.accountName}</div>
                      {r.audienceName && (
                        <div className="text-[11px] text-muted-foreground">
                          {r.audienceName}
                          {r.language ? ` · ${r.language}` : ""}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <VerdictBadge ratio={r.ratio} verdict={r.verdict} emptyLabel={r.value === null ? "нет цифр" : "мало постов"} />
                    </TableCell>
                    {STATS_AGES.map((a) => (
                      <TableCell key={a.value} className={cn("text-right tabular-nums", chosenCol(a.value))}>
                        {fmtNum(r[a.value]?.reach)}
                      </TableCell>
                    ))}
                    <TableCell className="text-center">
                      <Sparkline points={r.sparkline} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums" title={breakdown}>
                      <div className="font-medium">{fmtNum(pt?.engagement)}</div>
                      {r.erPct !== null && <div className="text-[11px] text-muted-foreground">ER {fmtPct(r.erPct)}</div>}
                    </TableCell>
                    {hasActions && (
                      <TableCell className="text-right text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                        {pt?.clicks !== null && pt?.clicks !== undefined && <div>Клики: {fmtNum(pt.clicks)}</div>}
                        {pt?.follows !== null && pt?.follows !== undefined && <div>Подп.: {fmtNum(pt.follows)}</div>}
                        {pt?.avgWatchSec !== null && pt?.avgWatchSec !== undefined && <div>Ср.: {pt.avgWatchSec.toFixed(1)} с</div>}
                        {pt?.clicks == null && pt?.follows == null && pt?.avgWatchSec == null && "—"}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-64">Публикация</TableHead>
                <TableHead>Рубрика</TableHead>
                <TableHead className="text-right">Каналов</TableHead>
                <TableHead className="text-right">Сумм. охват</TableHead>
                <TableHead className="text-right">Реакции / ER</TableHead>
                <TableHead className="text-right">Лучший ×ratio</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {publicationGroups.map((g) => {
                const isOpen = expanded.has(g.publicationId);
                return (
                  <React.Fragment key={g.publicationId}>
                    <TableRow className="cursor-pointer hover:bg-muted/40" onClick={() => toggleExpand(g.publicationId)}>
                      <TableCell className="min-w-64">
                        <div className="flex items-start gap-2">
                          {isOpen ? (
                            <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                          ) : (
                            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                          )}
                          <div>
                            <div className="font-medium">{g.title}</div>
                            <div className="text-xs text-muted-foreground">
                              {formatShortDateTime(g.publishedAt)}
                              {g.postTypeName ? ` · ${g.postTypeName}` : ""}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <TopicDot name={g.rubricName} color={g.rubricColor} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {g.measuredCount} / {g.channelsCount}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{fmtNum(g.totalReach)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div>{fmtNum(g.totalEngagement)}</div>
                        {g.erPct !== null && <div className="text-[11px] text-muted-foreground">ER {fmtPct(g.erPct)}</div>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{fmtRatio(g.bestRatio)}</TableCell>
                    </TableRow>
                    {isOpen &&
                      g.variants.map((v) => (
                        <TableRow
                          key={v.variantId}
                          className="cursor-pointer bg-muted/20 hover:bg-muted/40"
                          onClick={() => onSelectPost(v)}
                        >
                          <TableCell className="pl-10">
                            <div className="flex items-center gap-2 text-xs">
                              {v.socialNetwork && <NetworkBadge network={v.socialNetwork as SocialNetwork} />}
                              <span className="font-medium">{v.accountName}</span>
                              {v.audienceName && <span className="text-muted-foreground">({v.audienceName})</span>}
                            </div>
                          </TableCell>
                          <TableCell>
                            <VerdictBadge ratio={v.ratio} verdict={v.verdict} emptyLabel={v.value === null ? "нет цифр" : "мало"} />
                          </TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground">{v.format}</TableCell>
                          <TableCell className="text-right tabular-nums">{fmtNum(v[age]?.reach)}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {fmtNum(v[age]?.engagement)}
                            {v.erPct !== null && <span className="ml-1 text-[11px] text-muted-foreground">({fmtPct(v.erPct)})</span>}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{fmtRatio(v.ratio)}</TableCell>
                        </TableRow>
                      ))}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
