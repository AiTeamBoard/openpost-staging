/* «Статистика»: дашборд, каналы, рубрики, аудитории и посты. Route /project/:projectId/stats */
import * as React from "react";
import { BarChart3, FolderKanban, Globe2, LayoutDashboard, ListOrdered } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/sonner";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { qStr, syncQuery, useGql } from "@/v2/g3/api";
import { EmptyBlock, ErrorBlock, LoadingBlock } from "@/v2/g3/ui";
import { defaultAge, STATS_AGES, type StatsAge } from "@/v2/statsCompare";
import {
  compareAllRows,
  computeKpis,
  filterAccounts,
  filterComparedRows,
  NONE_KEY,
  periodBounds,
  rowsToCsv,
  summarizeAudiences,
  summarizeChannels,
  summarizeRubrics,
  type ChannelSummaryRow,
  type ComparedStatsRow,
  type StatsFilterState,
  type StatsOverviewData,
  type StatsPeriod,
  type StatsPostMode,
  type StatsPostSort,
  type StatsTab,
  type StatsVerdictFilter,
} from "@/v2/statsAnalytics";
import { StatsFilters, type StatsScheduleInfo } from "@/v2/g3/stats/StatsFilters";
import { StatsKpiRow } from "@/v2/g3/stats/StatsKpiRow";
import { StatsOverviewTab } from "@/v2/g3/stats/StatsOverviewTab";
import { StatsPostsTab } from "@/v2/g3/stats/StatsPostsTab";
import { StatsChannelsTab } from "@/v2/g3/stats/StatsChannelsTab";
import { StatsRubricsTab } from "@/v2/g3/stats/StatsRubricsTab";
import { StatsAudiencesTab } from "@/v2/g3/stats/StatsAudiencesTab";
import { PostStatsSheet } from "@/v2/g3/stats/PostStatsSheet";
import { ChannelStatsSheet } from "@/v2/g3/stats/ChannelStatsSheet";
import { formatLabelRu } from "@/v2/g3/stats/shared";

const POINT_FIELDS = "{ day measuredAt reach views viewers likes comments shares saves clicks follows avgWatchSec engagement source note }";
const ACCOUNT_STAT_FIELDS = "{ id accountId taskId measuredAt source url subscribers postsCount viewsTotal reachPeriod extra note authorName }";

const OVERVIEW_QUERY = `query G3StatsOverview($projectId: ID!) {
  project(id: $projectId) {
    statsSchedule { enabled time includeAccounts accountFrequency }
  }
  statsOverview(projectId: $projectId) {
    total truncated
    rows {
      variantId publicationId title
      rubricId rubricName rubricColor
      postTypeName planId planName
      accountId accountName accountCategory accountIsActive socialNetwork
      audienceId audienceName language
      format url publishedAt ageDays
      now ${POINT_FIELDS}
      day1 ${POINT_FIELDS}
      day7 ${POINT_FIELDS}
      day30 ${POINT_FIELDS}
      day90 ${POINT_FIELDS}
      sparkline { day reach }
    }
    accounts {
      id name socialNetwork category url isActive isOwn
      audienceId audienceName language
      statsTaskId
      latestStat ${ACCOUNT_STAT_FIELDS}
    }
    accountStats ${ACCOUNT_STAT_FIELDS}
    topics { id name color }
    audiences { id name description language accountCount }
    plans { id name topicId }
  }
}`;

const TABS: StatsTab[] = ["overview", "posts", "channels", "rubrics", "audiences"];
const PERIODS: StatsPeriod[] = ["7d", "30d", "90d", "all", "custom"];
const VERDICTS: StatsVerdictFilter[] = ["all", "better", "usual", "worse", "empty"];
const SORTS: StatsPostSort[] = ["best", "worst", "reach", "engagement", "new"];

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function initialFilter(query: Record<string, unknown>): StatsFilterState {
  const period = PERIODS.find((p) => p === qStr(query, "period")) ?? "all";
  const verdict = VERDICTS.find((v) => v === qStr(query, "verdict")) ?? "all";
  const order = SORTS.find((s) => s === qStr(query, "order")) ?? "best";
  const age = STATS_AGES.find((a) => a.value === qStr(query, "age"))?.value ?? null;
  return {
    period,
    from: qStr(query, "from"),
    to: qStr(query, "to"),
    audience: qStr(query, "audience"),
    network: qStr(query, "network"),
    account: qStr(query, "account"),
    topic: qStr(query, "topic"),
    postType: qStr(query, "postType"),
    format: qStr(query, "format"),
    age,
    verdict,
    order,
    q: qStr(query, "q"),
  };
}

export default function StatsPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const [tab, setTab] = React.useState<StatsTab>(TABS.find((t) => t === qStr(props.query, "tab")) ?? "overview");
  const [postMode, setPostMode] = React.useState<StatsPostMode>(qStr(props.query, "mode") === "publications" ? "publications" : "variants");
  const [filter, setFilter] = React.useState<StatsFilterState>(() => initialFilter(props.query));
  const [selectedPost, setSelectedPost] = React.useState<ComparedStatsRow | null>(null);
  const [selectedChannel, setSelectedChannel] = React.useState<ChannelSummaryRow | null>(null);

  const state = useGql<{ project: { statsSchedule: StatsScheduleInfo }; statsOverview: StatsOverviewData }>(
    OVERVIEW_QUERY,
    { projectId },
    projectId,
  );

  React.useEffect(() => {
    syncQuery({
      tab: tab === "overview" ? null : tab,
      mode: tab === "posts" && postMode === "publications" ? "publications" : null,
      period: filter.period === "all" ? null : filter.period,
      from: filter.period === "custom" ? filter.from || null : null,
      to: filter.period === "custom" ? filter.to || null : null,
      audience: filter.audience || null,
      network: filter.network || null,
      account: filter.account || null,
      topic: filter.topic || null,
      postType: filter.postType || null,
      format: filter.format || null,
      age: filter.age,
      verdict: filter.verdict === "all" ? null : filter.verdict,
      order: filter.order === "best" ? null : filter.order,
      q: filter.q.trim() || null,
    });
  }, [tab, postMode, filter]);

  const overview = state.data?.statsOverview;
  const allRows = overview?.rows ?? [];
  const allAccounts = overview?.accounts ?? [];
  const allAccountStats = overview?.accountStats ?? [];
  const topics = overview?.topics ?? [];
  const audiences = overview?.audiences ?? [];
  const schedule = state.data?.project.statsSchedule;

  const age = filter.age ?? defaultAge(allRows);
  const bounds = React.useMemo(() => periodBounds(filter), [filter.period, filter.from, filter.to]);

  // Platform baseline medians always use ALL rows of the project (never narrowed by rubric/verdict/search).
  const comparedAll = React.useMemo(() => compareAllRows(allRows, age), [allRows, age]);
  const filteredRowsNoVerdict = React.useMemo(() => filterComparedRows(comparedAll, filter, bounds), [comparedAll, filter, bounds]);
  const filteredRowsWithVerdict = React.useMemo(
    () => filterComparedRows(comparedAll, filter, bounds, { applyVerdict: true }),
    [comparedAll, filter, bounds],
  );
  const prevPeriodRows = React.useMemo(
    () => (bounds.prevFromMs !== null ? filterComparedRows(comparedAll, filter, bounds, { usePrevPeriod: true }) : []),
    [comparedAll, filter, bounds],
  );
  const filteredAccounts = React.useMemo(() => filterAccounts(allAccounts, filter), [allAccounts, filter.audience, filter.network, filter.account]);

  const kpis = React.useMemo(
    () => computeKpis(filteredRowsNoVerdict, prevPeriodRows, filteredAccounts, allAccountStats, age, bounds),
    [filteredRowsNoVerdict, prevPeriodRows, filteredAccounts, allAccountStats, age, bounds],
  );

  // Keep open sheets fresh after silent live reloads.
  const activePost = React.useMemo(
    () => (selectedPost ? comparedAll.find((r) => r.variantId === selectedPost.variantId) ?? selectedPost : null),
    [selectedPost, comparedAll],
  );
  const activeChannel = React.useMemo(() => {
    if (!selectedChannel) return null;
    const updated = summarizeChannels(allAccounts, filteredRowsNoVerdict, allAccountStats, age, bounds).find(
      (c) => c.account.id === selectedChannel.account.id,
    );
    return updated ?? selectedChannel;
  }, [selectedChannel, allAccounts, filteredRowsNoVerdict, allAccountStats, age, bounds]);

  const patchFilter = React.useCallback((patch: Partial<StatsFilterState>) => {
    setFilter((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetFilters = React.useCallback(() => {
    setFilter({
      period: "all",
      from: "",
      to: "",
      audience: "",
      network: "",
      account: "",
      topic: "",
      postType: "",
      format: "",
      age: null,
      verdict: "all",
      order: "best",
      q: "",
    });
  }, []);

  const handleExportCsv = React.useCallback(() => {
    const stamp = new Date().toISOString().slice(0, 10);
    if (tab === "channels") {
      const chs = summarizeChannels(filteredAccounts, filteredRowsNoVerdict, allAccountStats, age, bounds);
      downloadCsv(
        `openpost-channels-${stamp}.csv`,
        rowsToCsv(
          ["Канал", "Соцсеть", "Аудитория", "Язык", "Подписчики", "Δ подписчиков", "Постов", "С цифрами", "Общий охват", "Доля %", "Медиана", "ERR %", "Реакции", "ER %", "Клики", "Подписки с постов"],
          chs.map((c) => [
            c.account.name,
            c.account.socialNetwork,
            c.account.audienceName ?? "",
            c.account.language ?? "",
            c.subscribers,
            c.subscribersDelta,
            c.postsTotal,
            c.postsMeasured,
            c.reachTotal,
            c.reachSharePct?.toFixed(1) ?? "",
            c.medianReach,
            c.errPct?.toFixed(1) ?? "",
            c.engagementTotal,
            c.erPct?.toFixed(1) ?? "",
            c.clicksTotal,
            c.followsTotal,
          ]),
        ),
      );
    } else if (tab === "rubrics") {
      const groups = summarizeRubrics(filteredRowsNoVerdict, age, "topic");
      downloadCsv(
        `openpost-rubrics-${stamp}.csv`,
        rowsToCsv(
          ["Рубрика", "Публикаций", "Вариантов", "С цифрами", "Общий охват", "Доля %", "Медиана", "Индекс vs площадка", "Лучше обычного", "Сравнено", "Реакции", "ER %"],
          groups.map((g) => [
            g.label,
            g.publicationsCount,
            g.variantsCount,
            g.measuredCount,
            g.reachTotal,
            g.reachSharePct?.toFixed(1) ?? "",
            g.medianReach,
            g.indexRatio?.toFixed(2) ?? "",
            g.betterCount,
            g.comparedCount,
            g.engagementTotal,
            g.erPct?.toFixed(1) ?? "",
          ]),
        ),
      );
    } else if (tab === "audiences") {
      const auds = summarizeAudiences(filteredAccounts, filteredRowsNoVerdict, allAccountStats, age, bounds);
      downloadCsv(
        `openpost-audiences-${stamp}.csv`,
        rowsToCsv(
          ["Аудитория", "Язык", "Активных каналов", "Подписчики", "Δ подписчиков", "Постов", "С цифрами", "Общий охват", "Доля %", "Медиана", "Реакции", "ER %", "Топ-канал", "Топ-рубрика"],
          auds.map((a) => [
            a.name,
            a.language ?? "",
            a.activeChannelsCount,
            a.subscribersTotal,
            a.subscribersDelta,
            a.postsTotal,
            a.postsMeasured,
            a.reachTotal,
            a.reachSharePct?.toFixed(1) ?? "",
            a.medianReach,
            a.engagementTotal,
            a.erPct?.toFixed(1) ?? "",
            a.topChannel?.name ?? "",
            a.topRubric?.name ?? "",
          ]),
        ),
      );
    } else {
      const list = tab === "posts" ? filteredRowsWithVerdict : filteredRowsNoVerdict;
      downloadCsv(
        `openpost-posts-${stamp}.csv`,
        rowsToCsv(
          ["Пост", "Дата выхода", "Площадка", "Соцсеть", "Аудитория", "Язык", "Рубрика", "Тип поста", "Формат", "×ratio", "Вердикт", "1д", "7д", "30д", "90д", "Сейчас", "Просмотры (срез)", "Уник. (срез)", "Лайки", "Комм.", "Репосты", "Сохр.", "ER %", "Клики", "Подписки", "Ср. просмотр с", "Ссылка"],
          list.map((r) => {
            const pt = r[age];
            return [
              r.title,
              r.publishedAt,
              r.accountName ?? "",
              r.socialNetwork ?? "",
              r.audienceName ?? "",
              r.language ?? "",
              r.rubricName ?? "",
              r.postTypeName ?? "",
              formatLabelRu(r.format),
              r.ratio?.toFixed(2) ?? "",
              r.verdict ?? "",
              r.day1?.reach,
              r.day7?.reach,
              r.day30?.reach,
              r.day90?.reach,
              r.now?.reach,
              pt?.views,
              pt?.viewers,
              pt?.likes,
              pt?.comments,
              pt?.shares,
              pt?.saves,
              r.erPct?.toFixed(1) ?? "",
              pt?.clicks,
              pt?.follows,
              pt?.avgWatchSec,
              r.url ?? "",
            ];
          }),
        ),
      );
    }
    toast.success("CSV выгружен");
  }, [tab, filteredAccounts, filteredRowsNoVerdict, filteredRowsWithVerdict, allAccountStats, age, bounds]);

  return (
    <V2Page server={props} section="stats" title="Статистика">
      {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
      {!overview ? (
        !state.error && <LoadingBlock rows={8} />
      ) : (
        <>
          <StatsFilters
            projectId={projectId}
            filter={filter}
            age={age}
            allRows={allRows}
            accounts={allAccounts}
            audiences={audiences}
            topics={topics}
            measuredPosts={kpis.measuredPosts}
            totalPosts={kpis.totalPosts}
            truncated={overview.truncated}
            schedule={schedule}
            onChange={patchFilter}
            onReset={resetFilters}
            onExportCsv={handleExportCsv}
          />

          <StatsKpiRow kpis={kpis} />

          {allRows.length === 0 && allAccountStats.length === 0 ? (
            <EmptyBlock title="Статистики пока нет">
              <p>Здесь появятся графики, сводки по каналам, рубрикам и аудиториям после выхода первых постов и замеров.</p>
            </EmptyBlock>
          ) : (
            <Tabs value={tab} onValueChange={(v) => setTab(v as StatsTab)} className="space-y-3">
              <div className="overflow-x-auto pb-1">
                <TabsList className="h-auto flex-nowrap">
                  <TabsTrigger value="overview" className="gap-1.5">
                    <LayoutDashboard className="h-4 w-4" aria-hidden /> Обзор
                  </TabsTrigger>
                  <TabsTrigger value="posts" className="gap-1.5">
                    <ListOrdered className="h-4 w-4" aria-hidden /> По постам ({filteredRowsWithVerdict.length})
                  </TabsTrigger>
                  <TabsTrigger value="channels" className="gap-1.5">
                    <BarChart3 className="h-4 w-4" aria-hidden /> По каналам ({filteredAccounts.length})
                  </TabsTrigger>
                  <TabsTrigger value="rubrics" className="gap-1.5">
                    <FolderKanban className="h-4 w-4" aria-hidden /> По рубрикам
                  </TabsTrigger>
                  <TabsTrigger value="audiences" className="gap-1.5">
                    <Globe2 className="h-4 w-4" aria-hidden /> По аудиториям
                  </TabsTrigger>
                </TabsList>
              </div>

              <TabsContent value="overview">
                <StatsOverviewTab
                  rows={filteredRowsNoVerdict}
                  accounts={filteredAccounts}
                  accountStats={allAccountStats}
                  age={age}
                  bounds={bounds}
                  filter={filter}
                  onFilterChange={patchFilter}
                  onSelectPost={setSelectedPost}
                />
              </TabsContent>

              <TabsContent value="posts">
                <StatsPostsTab
                  rows={filteredRowsWithVerdict}
                  age={age}
                  mode={postMode}
                  filter={filter}
                  onModeChange={setPostMode}
                  onFilterChange={patchFilter}
                  onSelectPost={setSelectedPost}
                />
              </TabsContent>

              <TabsContent value="channels">
                <StatsChannelsTab
                  accounts={filteredAccounts}
                  rows={filteredRowsNoVerdict}
                  accountStats={allAccountStats}
                  age={age}
                  bounds={bounds}
                  onSelectChannel={setSelectedChannel}
                />
              </TabsContent>

              <TabsContent value="rubrics">
                <StatsRubricsTab
                  rows={filteredRowsNoVerdict}
                  age={age}
                  onFilterChange={patchFilter}
                  onSelectPost={setSelectedPost}
                  onShowUnlabelledPosts={() => {
                    patchFilter({ topic: NONE_KEY, verdict: "all" });
                    setTab("posts");
                  }}
                />
              </TabsContent>

              <TabsContent value="audiences">
                <StatsAudiencesTab
                  accounts={filteredAccounts}
                  rows={filteredRowsNoVerdict}
                  accountStats={allAccountStats}
                  age={age}
                  bounds={bounds}
                  onFilterAudience={(key) => patchFilter({ audience: filter.audience === key ? "" : key, account: "" })}
                  onSelectChannel={setSelectedChannel}
                />
              </TabsContent>
            </Tabs>
          )}

          <PostStatsSheet
            projectId={projectId}
            row={activePost}
            allRows={comparedAll}
            age={age}
            topics={topics}
            open={activePost !== null}
            onOpenChange={(open) => !open && setSelectedPost(null)}
            onMutated={() => void state.reload()}
          />

          <ChannelStatsSheet
            projectId={projectId}
            channel={activeChannel}
            rows={filteredRowsNoVerdict}
            accountStats={allAccountStats}
            age={age}
            open={activeChannel !== null}
            onOpenChange={(open) => !open && setSelectedChannel(null)}
            onFilterChannel={(accountId) => {
              patchFilter({ account: accountId });
              setTab("posts");
            }}
            onSelectPost={setSelectedPost}
            onMutated={() => void state.reload()}
          />
        </>
      )}
    </V2Page>
  );
}
