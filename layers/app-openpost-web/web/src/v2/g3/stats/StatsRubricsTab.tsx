/* Tab 4: «По рубрикам» — fair comparison across topics / post types / content plans + separate format table. */
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  summarizeFormats,
  summarizeRubrics,
  type ComparedStatsRow,
  type GroupSummaryRow,
  type StatsAge,
  type StatsFilterState,
  type StatsRubricGroup,
} from "@/v2/statsAnalytics";
import { fmtNum, fmtPct, fmtRatio, formatLabelRu, TopicDot } from "./shared";

function GroupTable({
  groups,
  onSelectPost,
  onFilterKey,
  showIndexHint,
}: {
  groups: GroupSummaryRow[];
  onSelectPost: (row: ComparedStatsRow) => void;
  onFilterKey?: (key: string) => void;
  showIndexHint?: boolean;
}) {
  if (!groups.length) {
    return <p className="p-6 text-center text-sm text-muted-foreground">Нет данных в выбранной выборке.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="min-w-44">Группа</TableHead>
            <TableHead className="text-right whitespace-nowrap">Публ. / Вариантов</TableHead>
            <TableHead className="text-right whitespace-nowrap">Общий охват</TableHead>
            <TableHead className="text-right whitespace-nowrap">Медиана</TableHead>
            <TableHead
              className="text-right whitespace-nowrap"
              title={showIndexHint ? "Медианный ×ratio постов относительно нормы своей собственной площадки" : undefined}
            >
              Индекс vs площадка
            </TableHead>
            <TableHead className="text-right whitespace-nowrap">Лучше обычного</TableHead>
            <TableHead className="text-right whitespace-nowrap">Реакции / ER</TableHead>
            <TableHead className="min-w-48">Лучший пост</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => (
            <TableRow
              key={g.key}
              className={cn(onFilterKey && "cursor-pointer hover:bg-muted/40")}
              onClick={() => onFilterKey?.(g.key)}
            >
              <TableCell className="font-medium">
                {g.color !== null ? (
                  <TopicDot name={g.label} color={g.color} />
                ) : (
                  <span>{g.label}</span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums whitespace-nowrap">
                {g.publicationsCount} / {g.variantsCount}
                <div className="text-[11px] text-muted-foreground">с цифрами: {g.measuredCount}</div>
              </TableCell>
              <TableCell className="text-right tabular-nums whitespace-nowrap">
                <div className="font-semibold">{fmtNum(g.reachTotal)}</div>
                {g.reachSharePct !== null && <div className="text-[11px] text-muted-foreground">{fmtPct(g.reachSharePct, 0)}</div>}
              </TableCell>
              <TableCell className="text-right tabular-nums">{fmtNum(g.medianReach)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {g.indexRatio !== null ? (
                  <span
                    className={cn(
                      "inline-block rounded-full px-2 py-0.5 text-xs font-medium",
                      g.indexRatio >= 1.5
                        ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                        : g.indexRatio <= 0.67
                          ? "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200"
                          : "bg-muted text-foreground",
                    )}
                  >
                    {fmtRatio(g.indexRatio)}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums whitespace-nowrap">
                {g.comparedCount > 0 ? `${g.betterCount} из ${g.comparedCount}` : "—"}
              </TableCell>
              <TableCell className="text-right tabular-nums whitespace-nowrap">
                <div>{fmtNum(g.engagementTotal)}</div>
                {g.erPct !== null && <div className="text-[11px] text-muted-foreground">ER {fmtPct(g.erPct)}</div>}
              </TableCell>
              <TableCell className="max-w-60">
                {g.bestPost ? (
                  <button
                    type="button"
                    className="line-clamp-1 text-left text-xs text-sky-700 hover:underline dark:text-sky-300"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectPost(g.bestPost!);
                    }}
                  >
                    {g.bestPost.title}
                  </button>
                ) : (
                  <span className="text-xs text-muted-foreground">—</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function StatsRubricsTab({
  rows,
  age,
  onFilterChange,
  onSelectPost,
  onShowUnlabelledPosts,
}: {
  rows: ComparedStatsRow[];
  age: StatsAge;
  onFilterChange: (patch: Partial<StatsFilterState>) => void;
  onSelectPost: (row: ComparedStatsRow) => void;
  onShowUnlabelledPosts: () => void;
}) {
  const hasTopics = rows.some((r) => r.rubricId !== null);
  const hasPostTypes = rows.some((r) => r.postTypeName !== null);
  const hasPlans = rows.some((r) => r.planId !== null);

  const [groupBy, setGroupBy] = React.useState<StatsRubricGroup>(hasTopics || !hasPostTypes ? "topic" : "postType");
  const groups = React.useMemo(() => summarizeRubrics(rows, age, groupBy), [rows, age, groupBy]);
  const formats = React.useMemo(() => summarizeFormats(rows, age, formatLabelRu), [rows, age]);
  const unlabelledCount = rows.filter((r) => r.rubricId === null).length;

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div>
            <h3 className="text-sm font-semibold">Эффективность по рубрикам</h3>
            <p className="text-xs text-muted-foreground">
              Индекс ×ratio сравнивает посты внутри своей площадки, чтобы крупные и малые каналы не искажали рейтинг.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(hasPostTypes || hasPlans) && (
              <div className="inline-flex rounded-md border bg-muted/50 p-0.5 text-xs">
                {(
                  [
                    ["topic", "Темы"],
                    ...(hasPostTypes ? ([["postType", "Типы постов"]] as const) : []),
                    ...(hasPlans ? ([["plan", "Контент-планы"]] as const) : []),
                  ] as Array<readonly [StatsRubricGroup, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setGroupBy(key)}
                    className={cn(
                      "rounded px-2.5 py-1 font-medium transition-colors",
                      groupBy === key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {unlabelledCount > 0 && (
              <Button size="sm" variant="outline" onClick={onShowUnlabelledPosts}>
                Без рубрики: {unlabelledCount} — разметить
              </Button>
            )}
          </div>
        </header>
        <GroupTable
          groups={groups}
          showIndexHint
          onSelectPost={onSelectPost}
          onFilterKey={
            groupBy === "topic"
              ? (key) => onFilterChange({ topic: key })
              : groupBy === "postType"
                ? (key) => onFilterChange({ postType: key })
                : undefined
          }
        />
        {!hasTopics && unlabelledCount > 0 && groupBy === "topic" && (
          <div className="border-t bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
            В проекте пока нет размеченных тем (рубрик). Нажмите «Без рубрики — разметить» или откройте любой пост в таблице, чтобы задать ему тему прямо в шторке.
          </div>
        )}
      </section>

      <section className="rounded-xl border bg-card">
        <header className="border-b px-4 py-3">
          <h3 className="text-sm font-semibold">Сравнение по форматам</h3>
          <p className="text-xs text-muted-foreground">Посты, Шортс / Клипы / Reels, видео, статьи и сторис</p>
        </header>
        <GroupTable groups={formats} onSelectPost={onSelectPost} onFilterKey={(key) => onFilterChange({ format: key })} />
      </section>
    </div>
  );
}
