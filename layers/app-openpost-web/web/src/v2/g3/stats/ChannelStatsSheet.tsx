/* Slide-over detail sheet for a channel/account: subscriber history, post reach chart, extra metrics, collect action. */
import * as React from "react";
import { BarChart3, ExternalLink, Filter, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { NetworkBadge } from "@/components/v2";
import { BarLineChart, LineChart } from "@/components/v2/charts";
import { gql } from "@/v2/g1/api";
import { formatShortDateTime } from "@/v2/format";
import { routes } from "@/v2/routes";
import { STAT_SOURCE_LABELS } from "@/v2/stats";
import type { SocialNetwork } from "@/v2/types";
import {
  reachTimeline,
  type AccountStat,
  type ChannelSummaryRow,
  type ComparedStatsRow,
  type StatsAge,
} from "@/v2/statsAnalytics";
import { DeltaBadge, fmtNum, fmtPct, VerdictBadge } from "./shared";

export function ChannelStatsSheet({
  projectId,
  channel,
  rows,
  accountStats,
  age,
  open,
  onOpenChange,
  onFilterChannel,
  onSelectPost,
  onMutated,
}: {
  projectId: string;
  channel: ChannelSummaryRow | null;
  rows: ComparedStatsRow[];
  accountStats: AccountStat[];
  age: StatsAge;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFilterChannel: (accountId: string) => void;
  onSelectPost: (row: ComparedStatsRow) => void;
  onMutated: () => void;
}) {
  const [collecting, setCollecting] = React.useState(false);
  const [taskId, setTaskId] = React.useState<string | null>(null);

  React.useEffect(() => {
    setTaskId(channel?.account.statsTaskId ?? null);
  }, [channel?.account.id, channel?.account.statsTaskId]);

  const history = React.useMemo(() => {
    if (!channel) return [];
    return accountStats
      .filter((s) => s.accountId === channel.account.id)
      .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
  }, [channel, accountStats]);

  const subSeries = React.useMemo(() => {
    const pts = history
      .filter((s) => s.subscribers !== null)
      .map((s) => ({
        x: s.measuredAt.slice(0, 10),
        label: s.measuredAt.slice(5, 10).split("-").reverse().join("."),
        y: s.subscribers!,
      }));
    return pts.length ? [{ key: "subs", label: "Подписчики", color: "#10b981", points: pts }] : [];
  }, [history]);

  const channelPosts = React.useMemo(() => {
    if (!channel) return [];
    return rows.filter((r) => r.accountId === channel.account.id).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  }, [channel, rows]);

  const postTimeline = React.useMemo(() => reachTimeline(channelPosts, age), [channelPosts, age]);
  const extra = Object.entries(channel?.extraLatest ?? {});
  const latest = history.at(-1) ?? channel?.account.latestStat ?? null;

  const handleCollect = async () => {
    if (!channel) return;
    setCollecting(true);
    try {
      const res = await gql<{ collectAccountStats: { id: string } }>(
        `mutation StatsCollectAccount($accountId: ID!) { collectAccountStats(accountId: $accountId) { id } }`,
        { accountId: channel.account.id },
      );
      setTaskId(res.collectAccountStats.id);
      toast.success("Задание на сбор статистики канала создано");
      onMutated();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось создать задание");
    } finally {
      setCollecting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        {channel && (
          <div className="space-y-5">
            <SheetHeader>
              <SheetTitle className="pr-6 text-left">{channel.account.name}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-2 text-left">
                <NetworkBadge network={channel.account.socialNetwork as SocialNetwork} />
                {channel.account.audienceName && <span>{channel.account.audienceName}</span>}
                {channel.account.language && <span>({channel.account.language})</span>}
              </SheetDescription>
            </SheetHeader>

            <div className="flex flex-wrap items-center gap-2">
              {!channel.account.isOwn ? null : taskId ? (
                <a
                  href={routes.task(projectId, taskId)}
                  className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-sky-700 hover:underline dark:text-sky-300"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Агент собирает показатели
                </a>
              ) : (
                <Button size="sm" onClick={handleCollect} disabled={collecting}>
                  <BarChart3 className="h-4 w-4" aria-hidden />
                  {collecting ? "Создаём…" : "Собрать статистику канала"}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  onFilterChannel(channel.account.id);
                  onOpenChange(false);
                }}
              >
                <Filter className="h-3.5 w-3.5" aria-hidden /> Фильтровать по каналу
              </Button>
              {channel.account.url && (
                <Button size="sm" variant="ghost" asChild>
                  <a href={channel.account.url} target="_blank" rel="noreferrer">
                    Открыть канал <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  </a>
                </Button>
              )}
            </div>

            {!channel.account.isOwn && (
              <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
                Чужая площадка: подписчиков здесь не считаем, только охват и реакции наших постов.
              </p>
            )}

            <div className={`grid grid-cols-2 gap-2 ${channel.account.isOwn ? "sm:grid-cols-4" : ""}`}>
              {channel.account.isOwn && (
                <div className="rounded-md bg-muted/50 px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">Подписчики</div>
                  <div className="flex items-center gap-1.5 text-lg font-semibold tabular-nums">
                    {fmtNum(channel.subscribers)}
                    <DeltaBadge value={channel.subscribersDelta} />
                  </div>
                </div>
              )}
              <div className="rounded-md bg-muted/50 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">Медиана поста</div>
                <div className="text-lg font-semibold tabular-nums">{fmtNum(channel.medianReach)}</div>
              </div>
              {channel.account.isOwn && (
                <div className="rounded-md bg-muted/50 px-3 py-2">
                  <div className="text-[11px] text-muted-foreground">ERR %</div>
                  <div className="text-lg font-semibold tabular-nums">{fmtPct(channel.errPct)}</div>
                </div>
              )}
              <div className="rounded-md bg-muted/50 px-3 py-2">
                <div className="text-[11px] text-muted-foreground">ER %</div>
                <div className="text-lg font-semibold tabular-nums">{fmtPct(channel.erPct)}</div>
              </div>
            </div>

            {extra.length > 0 && (
              <div className="rounded-lg border p-3 text-xs">
                <div className="mb-1.5 font-medium text-muted-foreground">Дополнительные счётчики площадки</div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  {extra.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="tabular-nums font-medium">{typeof v === "number" ? fmtNum(v) : v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            <section className="space-y-2" hidden={!channel.account.isOwn}>
              <div className="flex items-baseline justify-between gap-2">
                <h4 className="text-sm font-semibold">Динамика подписчиков</h4>
                {latest && (
                  <span className="text-xs text-muted-foreground">
                    последний: {formatShortDateTime(latest.measuredAt)} · {STAT_SOURCE_LABELS[latest.source] ?? latest.source}
                  </span>
                )}
              </div>
              <LineChart series={subSeries} heightClass="h-44" emptyText="Замеров подписчиков пока нет" />
            </section>

            <section className="space-y-2">
              <h4 className="text-sm font-semibold">Охват постов канала</h4>
              <BarLineChart buckets={postTimeline} heightClass="h-44" emptyText="Постов в выбранном периоде нет" />
            </section>

            <section className="space-y-2">
              <h4 className="text-sm font-semibold">Посты канала ({channelPosts.length})</h4>
              {!channelPosts.length ? (
                <p className="text-xs text-muted-foreground">Вышедших постов нет.</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {channelPosts.slice(0, 10).map((p) => (
                    <li key={p.variantId}>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          onSelectPost(p);
                        }}
                        className="flex w-full items-center gap-3 px-3 py-2 text-left text-xs hover:bg-muted/40"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{p.title}</div>
                          <div className="text-muted-foreground">{formatShortDateTime(p.publishedAt)}</div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-semibold tabular-nums">{fmtNum(p[age]?.reach)}</div>
                          <VerdictBadge ratio={p.ratio} verdict={p.verdict} emptyLabel="—" />
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
