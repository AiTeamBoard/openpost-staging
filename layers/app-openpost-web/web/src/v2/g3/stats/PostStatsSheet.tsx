/* Slide-over detail sheet for a single published post variant: growth curve, full metrics, history, rubric picker, collect action. */
import * as React from "react";
import { BarChart3, ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { NetworkBadge } from "@/components/v2";
import { LineChart } from "@/components/v2/charts";
import { gql } from "@/v2/g1/api";
import { formatShortDateTime } from "@/v2/format";
import { routes } from "@/v2/routes";
import { STAT_FIELDS, STAT_METRICS, STAT_SOURCE_LABELS, statValue, type GPostStat } from "@/v2/stats";
import { daysSinceLabel } from "./postSheetHelpers";
import type { SocialNetwork } from "@/v2/types";
import { median, type ComparedStatsRow, type StatsAge, type StatsTopicRef } from "@/v2/statsAnalytics";
import { fmtNum, VerdictBadge } from "./shared";

const VARIANT_STATS_QUERY = `query StatsSheetVariant($id: ID!) {
  variant(id: $id) {
    id statsTaskId
    stats { ${STAT_FIELDS} extra }
  }
}`;

export function PostStatsSheet({
  projectId,
  row,
  allRows,
  age,
  topics,
  open,
  onOpenChange,
  onMutated,
}: {
  projectId: string;
  row: ComparedStatsRow | null;
  allRows: ComparedStatsRow[];
  age: StatsAge;
  topics: StatsTopicRef[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMutated: () => void;
}) {
  const [stats, setStats] = React.useState<GPostStat[]>([]);
  const [statsTaskId, setStatsTaskId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [collecting, setCollecting] = React.useState(false);
  const [savingTopic, setSavingTopic] = React.useState(false);
  const [selectedTopic, setSelectedTopic] = React.useState<string>("");

  React.useEffect(() => {
    if (!open || !row) return;
    setSelectedTopic(row.rubricId ?? "");
    setLoading(true);
    setStats([]);
    setStatsTaskId(null);
    gql<{ variant: { id: string; statsTaskId: string | null; stats: GPostStat[] } | null }>(VARIANT_STATS_QUERY, { id: row.variantId })
      .then((res) => {
        setStats(res.variant?.stats ?? []);
        setStatsTaskId(res.variant?.statsTaskId ?? null);
      })
      .catch(() => {
        // Keep empty state gracefully; user can retry or inspect summary row.
      })
      .finally(() => setLoading(false));
  }, [open, row?.variantId]);

  const platformMedian = React.useMemo(() => {
    if (!row?.accountId) return null;
    const vals = allRows
      .filter((r) => r.accountId === row.accountId && r[age]?.reach != null)
      .map((r) => r[age]!.reach!);
    return vals.length >= 3 ? median(vals) : null;
  }, [allRows, row?.accountId, age]);

  const chartSeries = React.useMemo(() => {
    if (!row) return [];
    const pts = stats
      .filter((s) => s.views !== null || s.viewers !== null)
      .map((s) => {
        const reach = (s.views ?? s.viewers)!;
        return {
          x: s.measuredAt,
          label: daysSinceLabel(row.publishedAt, s.measuredAt),
          y: reach,
        };
      });
    if (!pts.length && row.sparkline.length) {
      return [
        {
          key: "post",
          label: "Просмотры / охват",
          color: "#2563eb",
          points: row.sparkline.map((sp) => ({ x: String(sp.day).padStart(4, "0"), label: `${sp.day} д`, y: sp.reach })),
        },
      ];
    }
    return pts.length ? [{ key: "post", label: "Просмотры / охват", color: "#2563eb", points: pts }] : [];
  }, [stats, row]);

  const latest = stats.at(-1) ?? null;
  const extra = Object.entries(latest?.extra ?? {});
  const historyDesc = [...stats].reverse();

  const handleCollect = async () => {
    if (!row) return;
    setCollecting(true);
    try {
      const res = await gql<{ collectVariantStats: { id: string } }>(
        `mutation StatsCollectVariant($variantId: ID!) { collectVariantStats(variantId: $variantId) { id } }`,
        { variantId: row.variantId },
      );
      setStatsTaskId(res.collectVariantStats.id);
      toast.success("Задание на сбор статистики создано");
      onMutated();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось создать задание");
    } finally {
      setCollecting(false);
    }
  };

  const handleTopicChange = async (topicId: string) => {
    if (!row) return;
    setSelectedTopic(topicId);
    setSavingTopic(true);
    try {
      await gql(
        `mutation StatsSetPubTopic($id: ID!, $input: UpdatePublicationInput!) { updatePublication(id: $id, input: $input) { id topicId } }`,
        { id: row.publicationId, input: { topicId: topicId || null } },
      );
      toast.success("Рубрика публикации обновлена");
      onMutated();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Не удалось обновить рубрику");
      setSelectedTopic(row.rubricId ?? "");
    } finally {
      setSavingTopic(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        {row && (
          <div className="space-y-5">
            <SheetHeader>
              <SheetTitle className="pr-6 text-left">{row.title}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-2 text-left">
                {row.socialNetwork && <NetworkBadge network={row.socialNetwork as SocialNetwork} />}
                <span>{row.accountName}</span>
                <span>· {formatShortDateTime(row.publishedAt)}</span>
                <VerdictBadge ratio={row.ratio} verdict={row.verdict} emptyLabel={row.value === null ? "нет цифр" : "мало постов"} />
              </SheetDescription>
            </SheetHeader>

            <div className="flex flex-wrap items-center gap-2">
              {statsTaskId ? (
                <a
                  href={routes.task(projectId, statsTaskId)}
                  className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-sky-700 hover:underline dark:text-sky-300"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Агент собирает статистику
                </a>
              ) : (
                <Button size="sm" onClick={handleCollect} disabled={collecting || !row.url}>
                  <BarChart3 className="h-4 w-4" aria-hidden />
                  {collecting ? "Создаём…" : "Собрать статистику"}
                </Button>
              )}
              <Button size="sm" variant="outline" asChild>
                <a href={routes.publication(projectId, row.publicationId, row.variantId)}>Открыть в редакторе</a>
              </Button>
              {row.url && (
                <Button size="sm" variant="ghost" asChild>
                  <a href={row.url} target="_blank" rel="noreferrer">
                    На площадке <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  </a>
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/20 p-3 text-sm">
              <label htmlFor="sheet-topic-select" className="text-xs font-medium text-muted-foreground">
                Рубрика (тема):
              </label>
              <select
                id="sheet-topic-select"
                value={selectedTopic}
                disabled={savingTopic}
                onChange={(e) => void handleTopicChange(e.target.value)}
                className="h-8 min-w-44 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Без рубрики</option>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {savingTopic && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />}
            </div>

            <section className="space-y-2">
              <h4 className="text-sm font-semibold">Рост просмотров поста</h4>
              {loading ? (
                <div className="flex h-44 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                  Загрузка замеров…
                </div>
              ) : (
                <LineChart
                  series={chartSeries}
                  heightClass="h-44"
                  referenceLine={
                    platformMedian !== null ? { value: platformMedian, label: `Норма площадки: ${fmtNum(platformMedian)}`, color: "#f59e0b" } : null
                  }
                  emptyText="Замеров с просмотрами пока нет"
                />
              )}
            </section>

            {latest && (
              <section className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h4 className="text-sm font-semibold">Последний замер</h4>
                  <span className="text-xs text-muted-foreground">
                    {formatShortDateTime(latest.measuredAt)} · {STAT_SOURCE_LABELS[latest.source] ?? latest.source}
                    {latest.authorName ? ` · ${latest.authorName}` : ""}
                  </span>
                </div>
                <dl className="grid grid-cols-3 gap-2">
                  {STAT_METRICS.filter((m) => latest[m.key] !== null).map((m) => (
                    <div key={m.key} className="rounded-md bg-muted/50 px-2.5 py-2">
                      <dt className="text-[11px] text-muted-foreground">{m.label}</dt>
                      <dd className="text-base font-semibold tabular-nums">{statValue(latest[m.key])}</dd>
                    </div>
                  ))}
                </dl>
                {latest.note && <p className="rounded-md border bg-muted/20 px-3 py-2 text-xs whitespace-pre-wrap">{latest.note}</p>}
                {extra.length > 0 && (
                  <div className="rounded-md border p-2.5 text-xs">
                    <div className="mb-1.5 font-medium text-muted-foreground">Дополнительные показатели площадки</div>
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
              </section>
            )}

            {historyDesc.length > 0 && (
              <section className="space-y-2">
                <h4 className="text-sm font-semibold">История замеров ({historyDesc.length})</h4>
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-right text-xs tabular-nums">
                    <thead className="border-b bg-muted/40 text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-1.5 text-left font-medium">Дата</th>
                        <th className="px-2 py-1.5 font-medium">Просм.</th>
                        <th className="px-2 py-1.5 font-medium">Δ</th>
                        <th className="px-2 py-1.5 font-medium">Уник.</th>
                        <th className="px-2 py-1.5 font-medium">Реакц.</th>
                        <th className="px-2 py-1.5 text-left font-medium">Источник</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {historyDesc.map((s, idx) => {
                        const prev = historyDesc[idx + 1];
                        const curReach = s.views ?? s.viewers;
                        const prevReach = prev ? (prev.views ?? prev.viewers) : null;
                        const delta = curReach !== null && prevReach !== null ? curReach - prevReach : null;
                        const reactions = [s.likes, s.comments, s.shares, s.saves].filter((x): x is number => x !== null);
                        const eng = reactions.length ? reactions.reduce((a, b) => a + b, 0) : null;
                        return (
                          <tr key={s.id}>
                            <td className="px-2.5 py-1.5 text-left whitespace-nowrap">{formatShortDateTime(s.measuredAt)}</td>
                            <td className="px-2 py-1.5 font-medium">{statValue(s.views)}</td>
                            <td className="px-2 py-1.5 text-muted-foreground">{delta === null ? "—" : `${delta > 0 ? "+" : ""}${delta}`}</td>
                            <td className="px-2 py-1.5">{statValue(s.viewers)}</td>
                            <td className="px-2 py-1.5">{statValue(eng)}</td>
                            <td className="px-2 py-1.5 text-left text-muted-foreground">{STAT_SOURCE_LABELS[s.source] ?? s.source}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
