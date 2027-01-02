/* Tab 5: «По аудиториям» — reach, subscribers, ER, top channel & rubric with expandable channel breakdown. */
import * as React from "react";
import { ChevronDown, ChevronRight, Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NetworkBadge } from "@/components/v2";
import { HorizontalBars } from "@/components/v2/charts";
import type { SocialNetwork } from "@/v2/types";
import {
  summarizeAudiences,
  type AccountStat,
  type ChannelSummaryRow,
  type ComparedStatsRow,
  type PeriodBounds,
  type StatsAccountSummary,
  type StatsAge,
} from "@/v2/statsAnalytics";
import { DeltaBadge, fmtNum, fmtPct } from "./shared";

export function StatsAudiencesTab({
  accounts,
  rows,
  accountStats,
  age,
  bounds,
  onFilterAudience,
  onSelectChannel,
}: {
  accounts: StatsAccountSummary[];
  rows: ComparedStatsRow[];
  accountStats: AccountStat[];
  age: StatsAge;
  bounds: PeriodBounds;
  onFilterAudience: (audienceKey: string) => void;
  onSelectChannel: (ch: ChannelSummaryRow) => void;
}) {
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const audiences = React.useMemo(
    () => summarizeAudiences(accounts, rows, accountStats, age, bounds),
    [accounts, rows, accountStats, age, bounds],
  );

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-4">
        <h3 className="mb-1 text-sm font-semibold">Доля охвата по аудиториям</h3>
        <p className="mb-3 text-xs text-muted-foreground">Клик переводит весь экран статистики в срез выбранной аудитории</p>
        <HorizontalBars
          defaultColor="#2563eb"
          items={audiences.map((a) => ({
            key: a.key,
            label: a.language ? `${a.name} (${a.language})` : a.name,
            value: a.reachTotal ?? 0,
            displayValue: `${fmtNum(a.reachTotal)} (${fmtPct(a.reachSharePct, 0)})`,
            sublabel: `Подписчики: ${fmtNum(a.subscribersTotal)} · каналов ${a.activeChannelsCount}/${a.channelsCount} · постов ${a.postsTotal}`,
          }))}
          onSelect={onFilterAudience}
        />
      </section>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-52">Аудитория</TableHead>
              <TableHead className="text-right whitespace-nowrap">Каналов</TableHead>
              <TableHead className="text-right whitespace-nowrap">Подписчики</TableHead>
              <TableHead className="text-right whitespace-nowrap">Постов</TableHead>
              <TableHead className="text-right whitespace-nowrap">Общий охват</TableHead>
              <TableHead className="text-right whitespace-nowrap">Медиана</TableHead>
              <TableHead className="text-right whitespace-nowrap">Реакции / ER</TableHead>
              <TableHead className="min-w-44">Топ-канал / Рубрика</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {audiences.map((a) => {
              const isOpen = expanded.has(a.key);
              return (
                <React.Fragment key={a.key}>
                  <TableRow className="cursor-pointer hover:bg-muted/40" onClick={() => toggle(a.key)}>
                    <TableCell className="min-w-52">
                      <div className="flex items-center gap-2 font-medium">
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        )}
                        <span>{a.name}</span>
                        {a.language && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">{a.language}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {a.activeChannelsCount} / {a.channelsCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5 font-semibold">
                        <span>{fmtNum(a.subscribersTotal)}</span>
                        <DeltaBadge value={a.subscribersDelta} />
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {a.postsMeasured} / {a.postsTotal}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      <div className="font-semibold">{fmtNum(a.reachTotal)}</div>
                      {a.reachSharePct !== null && <div className="text-[11px] text-muted-foreground">{fmtPct(a.reachSharePct, 0)}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{fmtNum(a.medianReach)}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      <div>{fmtNum(a.engagementTotal)}</div>
                      {a.erPct !== null && <div className="text-[11px] text-muted-foreground">ER {fmtPct(a.erPct)}</div>}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div>{a.topChannel ? `${a.topChannel.name} (${fmtNum(a.topChannel.reach)})` : "—"}</div>
                      {a.topRubric && <div className="text-[11px] text-muted-foreground">рубрика: {a.topRubric.name}</div>}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          onFilterAudience(a.key);
                        }}
                        title="Фильтровать по аудитории"
                      >
                        <Filter className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </TableCell>
                  </TableRow>
                  {isOpen &&
                    a.channels.map((ch) => (
                      <TableRow
                        key={ch.account.id}
                        className="cursor-pointer bg-muted/20 hover:bg-muted/40"
                        onClick={() => onSelectChannel(ch)}
                      >
                        <TableCell className="pl-10">
                          <div className="flex items-center gap-2 text-xs">
                            <NetworkBadge network={ch.account.socialNetwork as SocialNetwork} />
                            <span className="font-medium">{ch.account.name}</span>
                            {!ch.account.isActive && <span className="text-muted-foreground">(выкл)</span>}
                          </div>
                        </TableCell>
                        <TableCell />
                        <TableCell className="text-right text-xs tabular-nums">
                          {ch.account.isOwn ? fmtNum(ch.subscribers) : <span className="text-muted-foreground">чужая</span>}
                          {ch.subscribersDelta !== null && <DeltaBadge value={ch.subscribersDelta} className="ml-1" />}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {ch.postsMeasured} / {ch.postsTotal}
                        </TableCell>
                        <TableCell className="text-right text-xs tabular-nums font-medium">{fmtNum(ch.reachTotal)}</TableCell>
                        <TableCell className="text-right text-xs tabular-nums">{fmtNum(ch.medianReach)}</TableCell>
                        <TableCell className="text-right text-xs tabular-nums">
                          {fmtNum(ch.engagementTotal)}
                          {ch.erPct !== null && <span className="ml-1 text-muted-foreground">({fmtPct(ch.erPct)})</span>}
                        </TableCell>
                        <TableCell colSpan={2} />
                      </TableRow>
                    ))}
                </React.Fragment>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
