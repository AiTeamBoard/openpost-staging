/* Tab 3: «По каналам» — subscribers, delta, reach, median, ERR%, ER%, actions per account. */
import * as React from "react";
import { ExternalLink } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NetworkBadge } from "@/components/v2";
import { Sparkline } from "@/components/v2/charts";
import { formatShortDateTime } from "@/v2/format";
import type { SocialNetwork } from "@/v2/types";
import {
  summarizeChannels,
  type AccountStat,
  type ChannelSummaryRow,
  type ComparedStatsRow,
  type PeriodBounds,
  type StatsAccountSummary,
  type StatsAge,
} from "@/v2/statsAnalytics";
import { DeltaBadge, fmtNum, fmtPct } from "./shared";

export function StatsChannelsTab({
  accounts,
  rows,
  accountStats,
  age,
  bounds,
  onSelectChannel,
}: {
  accounts: StatsAccountSummary[];
  rows: ComparedStatsRow[];
  accountStats: AccountStat[];
  age: StatsAge;
  bounds: PeriodBounds;
  onSelectChannel: (ch: ChannelSummaryRow) => void;
}) {
  const [showAll, setShowAll] = React.useState(false);

  const channels = React.useMemo(
    () => summarizeChannels(accounts, rows, accountStats, age, bounds),
    [accounts, rows, accountStats, age, bounds],
  );

  const visible = React.useMemo(() => {
    if (showAll) return channels;
    return channels.filter((c) => c.postsTotal > 0 || c.subscribers !== null || (c.extraLatest && Object.keys(c.extraLatest).length > 0));
  }, [channels, showAll]);

  const hiddenCount = channels.length - visible.length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2.5 text-sm">
        <span className="text-muted-foreground">
          Показано каналов: <strong className="font-medium text-foreground">{visible.length}</strong> из {channels.length}
        </span>
        <div className="flex items-center gap-2">
          <Switch id="ch-show-all" checked={showAll} onCheckedChange={setShowAll} />
          <Label htmlFor="ch-show-all" className="text-xs font-normal text-muted-foreground">
            Показать неактивные и без цифр{hiddenCount > 0 ? ` (+${hiddenCount})` : ""}
          </Label>
        </div>
      </div>

      {!visible.length ? (
        <div className="rounded-xl border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">
          Нет каналов с данными по выбранным фильтрам. Включите «Показать неактивные и без цифр», чтобы выбрать канал и запустить сбор.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-52">Площадка</TableHead>
                <TableHead>Аудитория</TableHead>
                <TableHead className="text-right whitespace-nowrap">Подписчики</TableHead>
                <TableHead className="text-center">Тренд</TableHead>
                <TableHead className="text-right whitespace-nowrap">Постов</TableHead>
                <TableHead className="text-right whitespace-nowrap">Общий охват</TableHead>
                <TableHead className="text-right whitespace-nowrap">Медиана</TableHead>
                <TableHead className="text-right whitespace-nowrap" title="Медианный охват поста / подписчики × 100%">
                  ERR %
                </TableHead>
                <TableHead className="text-right whitespace-nowrap">Реакции / ER</TableHead>
                <TableHead className="text-right whitespace-nowrap">Клики / Подп.</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((ch) => {
                const extraEntries = ch.extraLatest ? Object.entries(ch.extraLatest).slice(0, 2) : [];
                return (
                  <TableRow key={ch.account.id} className="cursor-pointer hover:bg-muted/40" onClick={() => onSelectChannel(ch)}>
                    <TableCell className="min-w-52">
                      <div className="flex items-center gap-1.5 font-medium">
                        <span className="truncate">{ch.account.name}</span>
                        {ch.account.url && (
                          <a
                            href={ch.account.url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Открыть канал"
                            className="text-muted-foreground hover:text-foreground"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                          </a>
                        )}
                        {!ch.account.isActive && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">выкл</span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2">
                        <NetworkBadge network={ch.account.socialNetwork as SocialNetwork} />
                        {ch.lastMeasuredAt && (
                          <span className="text-[11px] text-muted-foreground">замер {formatShortDateTime(ch.lastMeasuredAt)}</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      {ch.account.audienceName ?? <span className="text-muted-foreground">Без аудитории</span>}
                      {ch.account.language && <div className="text-[11px] text-muted-foreground">{ch.account.language}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {ch.account.isOwn ? (
                        <div className="flex items-center justify-end gap-1.5 font-semibold">
                          <span>{fmtNum(ch.subscribers)}</span>
                          <DeltaBadge value={ch.subscribersDelta} />
                        </div>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">чужая площадка</span>
                      )}
                      {ch.subscribers === null && extraEntries.length > 0 && (
                        <div className="text-[11px] font-normal text-muted-foreground">
                          {extraEntries.map(([k, v]) => `${k}: ${typeof v === "number" ? fmtNum(v) : v}`).join(" · ")}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      <Sparkline points={ch.subscribersTrend} stroke="#10b981" />
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      {ch.postsMeasured} / {ch.postsTotal}
                    </TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      <div className="font-medium">{fmtNum(ch.reachTotal)}</div>
                      {ch.reachSharePct !== null && <div className="text-[11px] text-muted-foreground">{fmtPct(ch.reachSharePct, 0)}</div>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{fmtNum(ch.medianReach)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtPct(ch.errPct)}</TableCell>
                    <TableCell className="text-right tabular-nums whitespace-nowrap">
                      <div>{fmtNum(ch.engagementTotal)}</div>
                      {ch.erPct !== null && <div className="text-[11px] text-muted-foreground">ER {fmtPct(ch.erPct)}</div>}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                      {ch.clicksTotal !== null || ch.followsTotal !== null
                        ? `${fmtNum(ch.clicksTotal)} / ${fmtNum(ch.followsTotal)}`
                        : "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
