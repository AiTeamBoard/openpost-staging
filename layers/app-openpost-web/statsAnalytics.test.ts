import { describe, expect, it } from "vitest";
import {
  compareAllRows,
  computeKpis,
  filterComparedRows,
  groupByPublication,
  periodBounds,
  reachTimeline,
  rowsToCsv,
  subscribersTimeline,
  summarizeAudiences,
  summarizeChannels,
  summarizeFormats,
  summarizeRubrics,
  NONE_KEY,
  type AccountStat,
  type StatsAccountSummary,
  type StatsBoardRow,
  type StatsFilterState,
} from "./web/src/v2/statsAnalytics.js";

const pt = (day: number, reach: number | null, likes: number | null = null, extra: Partial<StatsBoardRow["now"]> = {}) => ({
  day,
  measuredAt: `2026-12-${String(Math.min(day + 1, 28)).padStart(2, "0")}T10:00:00.000Z`,
  reach,
  views: reach,
  viewers: null,
  likes,
  comments: null,
  shares: null,
  saves: null,
  clicks: null,
  follows: null,
  avgWatchSec: null,
  engagement: likes,
  source: "public",
  note: null,
  ...extra,
});

const baseFilter: StatsFilterState = {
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
};

const accounts: StatsAccountSummary[] = [
  { id: "vk", name: "VK", socialNetwork: "vk", category: "social", url: "https://vk.ru/x", isActive: true, isOwn: true, audienceId: "ru", audienceName: "RU", language: "ru", latestStat: null, statsTaskId: null },
  { id: "tg", name: "TG EN", socialNetwork: "telegram", category: "social", url: "https://t.me/x", isActive: true, isOwn: true, audienceId: "en", audienceName: "EN", language: "en", latestStat: null, statsTaskId: null },
  { id: "dh", name: "Docker Hub", socialNetwork: "dockerhub", category: "listing", url: "https://hub.docker.com/x", isActive: true, isOwn: true, audienceId: "dev", audienceName: "DEV", language: "en", latestStat: null, statsTaskId: null },
];

const accountStats: AccountStat[] = [
  { id: "a1", accountId: "vk", taskId: null, measuredAt: "2026-12-01T10:00:00.000Z", source: "public", url: null, subscribers: 250, postsCount: null, viewsTotal: null, reachPeriod: null, extra: null, note: null, authorName: null },
  { id: "a2", accountId: "vk", taskId: null, measuredAt: "2026-12-20T10:00:00.000Z", source: "public", url: null, subscribers: 270, postsCount: null, viewsTotal: null, reachPeriod: null, extra: null, note: null, authorName: null },
  { id: "a3", accountId: "tg", taskId: null, measuredAt: "2026-12-01T10:00:00.000Z", source: "public", url: null, subscribers: 10, postsCount: null, viewsTotal: null, reachPeriod: null, extra: null, note: null, authorName: null },
  { id: "a4", accountId: "tg", taskId: null, measuredAt: "2026-12-20T10:00:00.000Z", source: "public", url: null, subscribers: 12, postsCount: null, viewsTotal: null, reachPeriod: null, extra: null, note: null, authorName: null },
  // Docker Hub has pull_count only in extra — must NEVER pollute subscribers total.
  { id: "a5", accountId: "dh", taskId: null, measuredAt: "2026-12-20T10:00:00.000Z", source: "api", url: null, subscribers: null, postsCount: null, viewsTotal: null, reachPeriod: null, extra: { pull_count: 45380 }, note: null, authorName: null },
];

const rows: StatsBoardRow[] = [
  {
    variantId: "v1", publicationId: "p1", title: "Новость A", rubricId: "r1", rubricName: "Индустрия", rubricColor: "#2563eb",
    postTypeName: "Обзор", planId: "pl1", planName: "План 1", accountId: "vk", accountName: "VK", accountCategory: "social",
    accountIsActive: true, socialNetwork: "vk", audienceId: "ru", audienceName: "RU", language: "ru", format: "post",
    url: null, publishedAt: "2026-12-10T10:00:00.000Z", ageDays: 21, now: pt(21, 100, 5, { clicks: 2 }), day1: null, day7: null, day30: null, day90: null, sparkline: [{ day: 1, reach: 40 }, { day: 21, reach: 100 }],
  },
  {
    variantId: "v2", publicationId: "p2", title: "Шортс B", rubricId: "r1", rubricName: "Индустрия", rubricColor: "#2563eb",
    postTypeName: "Обзор", planId: "pl1", planName: "План 1", accountId: "vk", accountName: "VK", accountCategory: "social",
    accountIsActive: true, socialNetwork: "vk", audienceId: "ru", audienceName: "RU", language: "ru", format: "short",
    url: null, publishedAt: "2026-12-15T10:00:00.000Z", ageDays: 16, now: pt(16, 200, 20), day1: null, day7: null, day30: null, day90: null, sparkline: [],
  },
  {
    variantId: "v3", publicationId: "p1", title: "Новость A", rubricId: "r1", rubricName: "Индустрия", rubricColor: "#2563eb",
    postTypeName: "Обзор", planId: "pl1", planName: "План 1", accountId: "tg", accountName: "TG EN", accountCategory: "social",
    accountIsActive: true, socialNetwork: "telegram", audienceId: "en", audienceName: "EN", language: "en", format: "post",
    url: null, publishedAt: "2026-12-10T11:00:00.000Z", ageDays: 21, now: pt(21, 10, 1), day1: null, day7: null, day30: null, day90: null, sparkline: [],
  },
  {
    variantId: "v4", publicationId: "p3", title: "Без темы C", rubricId: null, rubricName: null, rubricColor: null,
    postTypeName: null, planId: null, planName: null, accountId: "vk", accountName: "VK", accountCategory: "social",
    accountIsActive: true, socialNetwork: "vk", audienceId: "ru", audienceName: "RU", language: "ru", format: "post",
    url: null, publishedAt: "2026-12-20T10:00:00.000Z", ageDays: 11, now: pt(11, 50, 0), day1: null, day7: null, day30: null, day90: null, sparkline: [],
  },
];

describe("statsAnalytics pure calculations", () => {
  const compared = compareAllRows(rows, "now");
  const allBounds = periodBounds(baseFilter, Date.parse("2026-12-31T00:00:00.000Z"));

  it("keeps platform baseline medians stable even when filtering by rubric", () => {
    // VK median across all 3 posts (50, 100, 200) is 100 -> v2 ratio is 2.0 ("better")
    const onlyRubric = filterComparedRows(compared, { ...baseFilter, topic: "r1" }, allBounds);
    expect(onlyRubric.find((r) => r.variantId === "v2")?.ratio).toBe(2);
    expect(onlyRubric.find((r) => r.variantId === "v2")?.verdict).toBe("better");

    const unlabelled = filterComparedRows(compared, { ...baseFilter, topic: NONE_KEY }, allBounds);
    expect(unlabelled.map((r) => r.variantId)).toEqual(["v4"]);
  });

  it("computes honest KPIs without mixing Docker pull_count into subscribers", () => {
    const kpis = computeKpis(compared, [], accounts, accountStats, "now", allBounds);
    expect(kpis.totalReach).toBe(360);
    expect(kpis.subscribersTotal).toBe(282); // 270 + 12 (NOT +45380!)
    expect(kpis.subscribersDelta).toBe(22); // +20 + 2
    expect(kpis.measuredAccounts).toBe(2);
    expect(kpis.engagementTotal).toBe(26);
    expect(kpis.clicksTotal).toBe(2);
    expect(kpis.betterCount).toBe(1);
    expect(kpis.worseCount).toBe(1);
  });

  it("counts subscribers of our channels only; posts in someone else's community still count for reach", () => {
    // tg becomes someone else's community that happens to have a huge audience
    const mixed = accounts.map((a) => (a.id === "tg" ? { ...a, isOwn: false } : a));
    const huge = accountStats.map((s) => (s.accountId === "tg" ? { ...s, subscribers: s.subscribers! + 985000 } : s));

    const kpis = computeKpis(compared, [], mixed, huge, "now", allBounds);
    expect(kpis.subscribersTotal).toBe(270);
    expect(kpis.subscribersDelta).toBe(20);
    expect(kpis.measuredAccounts).toBe(1);
    expect(kpis.totalAccounts).toBe(2);
    expect(kpis.totalReach).toBe(360);

    const tg = summarizeChannels(mixed, compared, huge, "now", allBounds).find((c) => c.account.id === "tg")!;
    expect(tg).toMatchObject({ subscribers: null, subscribersDelta: null, subscribersTrend: [], errPct: null, reachTotal: 10 });

    const en = summarizeAudiences(mixed, compared, huge, "now", allBounds).find((a) => a.key === "en")!;
    expect(en).toMatchObject({ subscribersTotal: null, subscribersDelta: null, reachTotal: 10 });

    for (const mode of ["channels", "audiences", "total"] as const) {
      const ys = subscribersTimeline(mixed, huge, mode, allBounds).flatMap((s) => s.points.map((p) => p.y ?? 0));
      expect(Math.max(...ys)).toBe(270);
    }
  });

  it("groups publications, channels, rubrics, formats, and audiences accurately", () => {
    const pubs = groupByPublication(compared, "now");
    expect(pubs.find((p) => p.publicationId === "p1")).toMatchObject({ channelsCount: 2, totalReach: 110, totalEngagement: 6 });

    const channels = summarizeChannels(accounts, compared, accountStats, "now", allBounds);
    const vk = channels.find((c) => c.account.id === "vk")!;
    expect(vk.medianReach).toBe(100);
    expect(vk.subscribers).toBe(270);
    expect(vk.errPct).toBeCloseTo((100 / 270) * 100, 2);

    const rubrics = summarizeRubrics(compared, "now", "topic");
    expect(rubrics.find((r) => r.key === "r1")).toMatchObject({ publicationsCount: 2, variantsCount: 3, reachTotal: 310, indexRatio: 1.5 });
    expect(rubrics.find((r) => r.key === NONE_KEY)).toMatchObject({ label: "Без рубрики", reachTotal: 50 });

    const formats = summarizeFormats(compared, "now", (f) => f);
    expect(formats.find((f) => f.key === "short")?.reachTotal).toBe(200);

    const auds = summarizeAudiences(accounts, compared, accountStats, "now", allBounds);
    expect(auds.find((a) => a.key === "ru")).toMatchObject({ subscribersTotal: 270, reachTotal: 350, topRubric: { name: "Индустрия", reach: 300 } });
  });

  it("builds timeline, carry-forward subscriber series, and UTF-8 BOM CSV", () => {
    const tl = reachTimeline(compared, "now");
    expect(tl.map((b) => b.posts)).toEqual([2, 1, 1]);

    const totalSeries = subscribersTimeline(accounts, accountStats, "total", allBounds);
    expect(totalSeries[0].points.map((p) => p.y)).toEqual([260, 282]);

    const csv = rowsToCsv(["Пост", "Охват"], [['Тест, "1"', 42]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"Тест, ""1""",42');
  });
});
