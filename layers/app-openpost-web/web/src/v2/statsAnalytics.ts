/*
 * Pure analytics engine for the OpenPost web dashboard (`/project/:projectId/stats`).
 * Zero DOM or framework imports so it runs identically in SSR, browser, and unit tests.
 */
import { compareRows, median, MIN_GROUP, verdictOf, type Compared, type StatsAge, type StatsOrder } from "./statsCompare.js";

export type { StatsAge, StatsOrder };
export { MIN_GROUP, median, verdictOf };

export interface StatsPoint {
  day: number;
  measuredAt: string;
  reach: number | null;
  views: number | null;
  viewers: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  follows: number | null;
  avgWatchSec: number | null;
  engagement: number | null;
  source: string;
  note: string | null;
}

export interface StatsSparkPoint {
  day: number;
  reach: number;
}

export interface StatsBoardRow {
  variantId: string;
  publicationId: string;
  title: string;
  rubricId: string | null;
  rubricName: string | null;
  rubricColor: string | null;
  postTypeName: string | null;
  planId: string | null;
  planName: string | null;
  accountId: string | null;
  accountName: string | null;
  accountCategory: string | null;
  accountIsActive: boolean;
  socialNetwork: string | null;
  audienceId: string | null;
  audienceName: string | null;
  language: string | null;
  format: string;
  url: string | null;
  publishedAt: string;
  ageDays: number;
  now: StatsPoint | null;
  day1: StatsPoint | null;
  day7: StatsPoint | null;
  day30: StatsPoint | null;
  day90: StatsPoint | null;
  sparkline: StatsSparkPoint[];
}

export interface AccountStat {
  id: string;
  accountId: string;
  taskId: string | null;
  measuredAt: string;
  source: string;
  url: string | null;
  subscribers: number | null;
  postsCount: number | null;
  viewsTotal: number | null;
  reachPeriod: number | null;
  extra: Record<string, number | string> | null;
  note: string | null;
  authorName: string | null;
}

export interface StatsAccountSummary {
  id: string;
  name: string;
  socialNetwork: string;
  category: string;
  url: string | null;
  isActive: boolean;
  /** false: someone else's community — its subscribers are not ours, only the reach of our posts counts. */
  isOwn: boolean;
  audienceId: string | null;
  audienceName: string | null;
  language: string | null;
  latestStat: AccountStat | null;
  statsTaskId: string | null;
}

export interface StatsTopicRef {
  id: string;
  name: string;
  color: string | null;
}

export interface StatsAudienceRef {
  id: string;
  name: string;
  description: string | null;
  language: string | null;
  accountCount: number;
}

export interface StatsPlanRef {
  id: string;
  name: string;
  topicId: string | null;
}

export interface StatsOverviewData {
  rows: StatsBoardRow[];
  total: number;
  truncated: boolean;
  accounts: StatsAccountSummary[];
  accountStats: AccountStat[];
  topics: StatsTopicRef[];
  audiences: StatsAudienceRef[];
  plans: StatsPlanRef[];
}

export type StatsTab = "overview" | "posts" | "channels" | "rubrics" | "audiences";
export type StatsPeriod = "7d" | "30d" | "90d" | "all" | "custom";
export type StatsVerdictFilter = "all" | "better" | "usual" | "worse" | "empty";
export type StatsPostMode = "variants" | "publications";
export type StatsRubricGroup = "topic" | "postType" | "plan";
export type StatsPostSort = StatsOrder | "reach" | "engagement";

export const NONE_KEY = "__none__";
export const DAY_MS = 86_400_000;

export interface StatsFilterState {
  period: StatsPeriod;
  from: string;
  to: string;
  audience: string;
  network: string;
  account: string;
  topic: string;
  postType: string;
  format: string;
  age: StatsAge | null;
  verdict: StatsVerdictFilter;
  order: StatsPostSort;
  q: string;
}

export interface PeriodBounds {
  fromMs: number | null;
  toMs: number | null;
  prevFromMs: number | null;
  prevToMs: number | null;
  days: number | null;
}

export type ComparedStatsRow = Compared<StatsBoardRow> & {
  verdict: "better" | "worse" | "usual" | null;
  erPct: number | null;
};

export function periodBounds(filter: Pick<StatsFilterState, "period" | "from" | "to">, nowMs: number = Date.now()): PeriodBounds {
  if (filter.period === "all") {
    return { fromMs: null, toMs: null, prevFromMs: null, prevToMs: null, days: null };
  }
  if (filter.period === "custom") {
    const start = filter.from ? Date.parse(`${filter.from}T00:00:00.000Z`) : Number.NaN;
    const end = filter.to ? Date.parse(`${filter.to}T23:59:59.999Z`) : Number.NaN;
    const fromMs = Number.isFinite(start) ? start : null;
    const toMs = Number.isFinite(end) ? end : null;
    if (fromMs !== null && toMs !== null && toMs >= fromMs) {
      const span = toMs - fromMs + 1;
      return { fromMs, toMs, prevFromMs: fromMs - span, prevToMs: fromMs - 1, days: Math.max(1, Math.round(span / DAY_MS)) };
    }
    return { fromMs, toMs, prevFromMs: null, prevToMs: null, days: null };
  }
  const days = filter.period === "7d" ? 7 : filter.period === "30d" ? 30 : 90;
  const fromMs = nowMs - days * DAY_MS;
  return { fromMs, toMs: nowMs, prevFromMs: fromMs - days * DAY_MS, prevToMs: fromMs - 1, days };
}

/**
 * Computes baseline platform medians over all project rows (never shrunk by rubric/verdict/search filters),
 * so rubric/format comparisons against a platform's norm remain honest.
 */
export function compareAllRows(rows: StatsBoardRow[], age: StatsAge): ComparedStatsRow[] {
  return compareRows(rows, age).map((row) => {
    const pt = row[age];
    const erPct = pt && pt.reach && pt.reach > 0 && pt.engagement !== null ? (pt.engagement / pt.reach) * 100 : null;
    return { ...row, verdict: verdictOf(row.ratio), erPct };
  });
}

function matchesDimensions(row: StatsBoardRow, filter: StatsFilterState): boolean {
  if (filter.audience) {
    if (filter.audience === NONE_KEY ? row.audienceId !== null : row.audienceId !== filter.audience) return false;
  }
  if (filter.network && row.socialNetwork !== filter.network) return false;
  if (filter.account && row.accountId !== filter.account) return false;
  if (filter.topic) {
    if (filter.topic === NONE_KEY ? row.rubricId !== null : row.rubricId !== filter.topic) return false;
  }
  if (filter.postType) {
    if (filter.postType === NONE_KEY ? row.postTypeName !== null : row.postTypeName !== filter.postType) return false;
  }
  if (filter.format && row.format !== filter.format) return false;
  if (filter.q.trim()) {
    const needle = filter.q.trim().toLowerCase();
    const hay = `${row.title} ${row.accountName ?? ""} ${row.rubricName ?? ""} ${row.postTypeName ?? ""}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

export function filterComparedRows(
  compared: ComparedStatsRow[],
  filter: StatsFilterState,
  bounds: PeriodBounds,
  opts: { applyVerdict?: boolean; usePrevPeriod?: boolean } = {},
): ComparedStatsRow[] {
  const from = opts.usePrevPeriod ? bounds.prevFromMs : bounds.fromMs;
  const to = opts.usePrevPeriod ? bounds.prevToMs : bounds.toMs;
  return compared.filter((row) => {
    const ts = Date.parse(row.publishedAt);
    if (from !== null && ts < from) return false;
    if (to !== null && ts > to) return false;
    if (!matchesDimensions(row, filter)) return false;
    if (opts.applyVerdict && filter.verdict !== "all") {
      if (filter.verdict === "empty") return row.value === null;
      return row.verdict === filter.verdict;
    }
    return true;
  });
}

export function filterAccounts(accounts: StatsAccountSummary[], filter: Pick<StatsFilterState, "audience" | "network" | "account">): StatsAccountSummary[] {
  return accounts.filter((a) => {
    if (filter.audience) {
      if (filter.audience === NONE_KEY ? a.audienceId !== null : a.audienceId !== filter.audience) return false;
    }
    if (filter.network && a.socialNetwork !== filter.network) return false;
    if (filter.account && a.id !== filter.account) return false;
    return true;
  });
}

export function sortPostRows(rows: ComparedStatsRow[], order: StatsPostSort, age: StatsAge): ComparedStatsRow[] {
  const newer = (a: ComparedStatsRow, b: ComparedStatsRow) => b.publishedAt.localeCompare(a.publishedAt);
  if (order === "new") return [...rows].sort(newer);
  if (order === "reach") {
    return [...rows].sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || newer(a, b));
  }
  if (order === "engagement") {
    return [...rows].sort((a, b) => (b[age]?.engagement ?? -1) - (a[age]?.engagement ?? -1) || (b.value ?? -1) - (a.value ?? -1) || newer(a, b));
  }
  const sign = order === "best" ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (a.ratio === null || b.ratio === null) {
      if (a.ratio !== b.ratio) return a.ratio === null ? 1 : -1;
      return (b.value ?? -1) - (a.value ?? -1) || newer(a, b);
    }
    return sign * (a.ratio - b.ratio) || newer(a, b);
  });
}

export interface StatsKpis {
  totalReach: number | null;
  medianReach: number | null;
  prevTotalReach: number | null;
  reachDeltaPct: number | null;
  measuredPosts: number;
  totalPosts: number;
  subscribersTotal: number | null;
  subscribersDelta: number | null;
  measuredAccounts: number;
  totalAccounts: number;
  engagementTotal: number | null;
  medianErPct: number | null;
  likesTotal: number;
  commentsTotal: number;
  sharesTotal: number;
  savesTotal: number;
  betterCount: number;
  usualCount: number;
  worseCount: number;
  clicksTotal: number | null;
  followsTotal: number | null;
  avgWatchSecMedian: number | null;
}

function sumOptional(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((v): v is number => v !== null && v !== undefined);
  return nums.length ? nums.reduce((a, b) => a + b, 0) : null;
}

function accountSubscriberDelta(stats: AccountStat[], bounds: PeriodBounds): { latest: number | null; delta: number | null; lastAt: string | null } {
  const withSubs = stats.filter((s) => s.subscribers !== null).sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
  if (!withSubs.length) return { latest: null, delta: null, lastAt: null };
  const last = withSubs[withSubs.length - 1];
  const latest = last.subscribers!;
  if (withSubs.length < 2) return { latest, delta: null, lastAt: last.measuredAt };
  let baseline: AccountStat | null = null;
  if (bounds.fromMs !== null) {
    // Prefer the closest point at or before period start, else the first point inside the period.
    const before = withSubs.filter((s) => Date.parse(s.measuredAt) <= bounds.fromMs!);
    baseline = before.length ? before[before.length - 1] : withSubs.find((s) => Date.parse(s.measuredAt) >= bounds.fromMs!) ?? null;
  } else {
    baseline = withSubs[0];
  }
  if (!baseline || baseline.id === last.id) return { latest, delta: null, lastAt: last.measuredAt };
  return { latest, delta: latest - baseline.subscribers!, lastAt: last.measuredAt };
}

export function groupAccountStats(accountStats: AccountStat[]): Map<string, AccountStat[]> {
  const map = new Map<string, AccountStat[]>();
  for (const s of accountStats) {
    const arr = map.get(s.accountId) ?? [];
    arr.push(s);
    map.set(s.accountId, arr);
  }
  for (const arr of map.values()) arr.sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
  return map;
}

export function computeKpis(
  rows: ComparedStatsRow[],
  prevRows: ComparedStatsRow[],
  accounts: StatsAccountSummary[],
  accountStats: AccountStat[],
  age: StatsAge,
  bounds: PeriodBounds,
): StatsKpis {
  const reaches = rows.map((r) => r[age]?.reach).filter((v): v is number => v !== null && v !== undefined);
  const totalReach = reaches.length ? reaches.reduce((a, b) => a + b, 0) : null;
  const medianReach = median(reaches);

  const prevReaches = prevRows.map((r) => r[age]?.reach).filter((v): v is number => v !== null && v !== undefined);
  const prevTotalReach = bounds.prevFromMs !== null && prevReaches.length ? prevReaches.reduce((a, b) => a + b, 0) : null;
  const reachDeltaPct = totalReach !== null && prevTotalReach !== null && prevTotalReach > 0
    ? ((totalReach - prevTotalReach) / prevTotalReach) * 100
    : null;

  const byAcc = groupAccountStats(accountStats);
  let subscribersTotal = 0;
  let measuredAccounts = 0;
  let deltaSum = 0;
  let deltaCount = 0;
  const ownAccounts = accounts.filter((a) => a.isOwn);
  for (const acc of ownAccounts) {
    const stats = byAcc.get(acc.id) ?? (acc.latestStat ? [acc.latestStat] : []);
    const { latest, delta } = accountSubscriberDelta(stats, bounds);
    if (latest !== null) {
      subscribersTotal += latest;
      measuredAccounts += 1;
    }
    if (delta !== null) {
      deltaSum += delta;
      deltaCount += 1;
    }
  }

  const pts = rows.map((r) => r[age]).filter((p): p is StatsPoint => p !== null);
  const erValues = rows.map((r) => r.erPct).filter((v): v is number => v !== null);
  const watchValues = pts.map((p) => p.avgWatchSec).filter((v): v is number => v !== null);

  return {
    totalReach,
    medianReach,
    prevTotalReach,
    reachDeltaPct,
    measuredPosts: reaches.length,
    totalPosts: rows.length,
    subscribersTotal: measuredAccounts > 0 ? subscribersTotal : null,
    subscribersDelta: deltaCount > 0 ? deltaSum : null,
    measuredAccounts,
    totalAccounts: ownAccounts.filter((a) => a.isActive).length,
    engagementTotal: sumOptional(pts.map((p) => p.engagement)),
    medianErPct: median(erValues),
    likesTotal: pts.reduce((a, p) => a + (p.likes ?? 0), 0),
    commentsTotal: pts.reduce((a, p) => a + (p.comments ?? 0), 0),
    sharesTotal: pts.reduce((a, p) => a + (p.shares ?? 0), 0),
    savesTotal: pts.reduce((a, p) => a + (p.saves ?? 0), 0),
    betterCount: rows.filter((r) => r.verdict === "better").length,
    usualCount: rows.filter((r) => r.verdict === "usual").length,
    worseCount: rows.filter((r) => r.verdict === "worse").length,
    clicksTotal: sumOptional(pts.map((p) => p.clicks)),
    followsTotal: sumOptional(pts.map((p) => p.follows)),
    avgWatchSecMedian: median(watchValues),
  };
}

export interface TimelineBucket {
  dateKey: string;
  label: string;
  reach: number;
  posts: number;
  items: Array<{ title: string; accountName: string | null; reach: number | null }>;
}

function weekStartIso(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00.000Z`);
  const day = (d.getUTCDay() + 6) % 7; // Mon = 0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

function shortDayLabel(isoDate: string): string {
  const [, m, d] = isoDate.split("-");
  return `${d}.${m}`;
}

export function reachTimeline(rows: ComparedStatsRow[], age: StatsAge): TimelineBucket[] {
  if (!rows.length) return [];
  const dates = rows.map((r) => r.publishedAt.slice(0, 10)).sort();
  const spanDays = Math.round((Date.parse(dates[dates.length - 1]) - Date.parse(dates[0])) / DAY_MS);
  const weekly = spanDays > 45;

  const map = new Map<string, TimelineBucket>();
  for (const r of rows) {
    const day = r.publishedAt.slice(0, 10);
    const key = weekly ? weekStartIso(day) : day;
    const bucket = map.get(key) ?? { dateKey: key, label: shortDayLabel(key), reach: 0, posts: 0, items: [] };
    const reach = r[age]?.reach ?? null;
    bucket.posts += 1;
    if (reach !== null) bucket.reach += reach;
    bucket.items.push({ title: r.title, accountName: r.accountName, reach });
    map.set(key, bucket);
  }
  return [...map.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

export interface SeriesPoint {
  x: string;
  label: string;
  y: number;
}

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  points: SeriesPoint[];
}

export const SERIES_PALETTE = [
  "#2563eb", // blue
  "#10b981", // emerald
  "#f59e0b", // amber
  "#ef4444", // red
  "#8b5cf6", // violet
  "#06b6d4", // cyan
  "#ec4899", // pink
  "#84cc16", // lime
];

export function subscribersTimeline(
  accounts: StatsAccountSummary[],
  accountStats: AccountStat[],
  mode: "channels" | "audiences" | "total",
  bounds: PeriodBounds,
): LineSeries[] {
  const allowedIds = new Set(accounts.filter((a) => a.isOwn).map((a) => a.id));
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const points = accountStats
    .filter((s) => allowedIds.has(s.accountId) && s.subscribers !== null)
    .filter((s) => {
      const ts = Date.parse(s.measuredAt);
      if (bounds.fromMs !== null && ts < bounds.fromMs - DAY_MS) return false;
      if (bounds.toMs !== null && ts > bounds.toMs + DAY_MS) return false;
      return true;
    })
    .sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));

  if (!points.length) return [];

  if (mode === "channels") {
    const byAcc = new Map<string, Map<string, number>>();
    for (const s of points) {
      const dayKey = s.measuredAt.slice(0, 10);
      const m = byAcc.get(s.accountId) ?? new Map<string, number>();
      m.set(dayKey, s.subscribers!);
      byAcc.set(s.accountId, m);
    }
    return [...byAcc.entries()]
      .map(([accId, dayMap], idx) => ({
        key: accId,
        label: accMap.get(accId)?.name ?? accId,
        color: SERIES_PALETTE[idx % SERIES_PALETTE.length],
        points: [...dayMap.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([x, y]) => ({ x, label: shortDayLabel(x), y })),
      }))
      .sort((a, b) => (b.points.at(-1)?.y ?? 0) - (a.points.at(-1)?.y ?? 0));
  }

  // Carry-forward each account's latest value across every observed date so totals never dip when one channel wasn't sampled.
  const dates = [...new Set(points.map((s) => s.measuredAt.slice(0, 10)))].sort();
  const byAccDay = new Map<string, Map<string, number>>();
  for (const s of points) {
    const dayKey = s.measuredAt.slice(0, 10);
    const m = byAccDay.get(s.accountId) ?? new Map<string, number>();
    m.set(dayKey, s.subscribers!);
    byAccDay.set(s.accountId, m);
  }

  const groupKeyOf = (accId: string) => {
    if (mode === "total") return "total";
    return accMap.get(accId)?.audienceId ?? NONE_KEY;
  };
  const groupLabelOf = (key: string) => {
    if (mode === "total") return "Все каналы (сумма)";
    if (key === NONE_KEY) return "Без аудитории";
    const found = accounts.find((a) => a.audienceId === key);
    return found?.audienceName ?? key;
  };

  const groups = new Map<string, SeriesPoint[]>();
  const lastSeen = new Map<string, number>();
  for (const d of dates) {
    for (const [accId, dm] of byAccDay.entries()) {
      const val = dm.get(d);
      if (val !== undefined) lastSeen.set(accId, val);
    }
    const sums = new Map<string, number>();
    for (const [accId, val] of lastSeen.entries()) {
      const gk = groupKeyOf(accId);
      sums.set(gk, (sums.get(gk) ?? 0) + val);
    }
    for (const [gk, sum] of sums.entries()) {
      const arr = groups.get(gk) ?? [];
      arr.push({ x: d, label: shortDayLabel(d), y: sum });
      groups.set(gk, arr);
    }
  }

  return [...groups.entries()]
    .map(([key, pts], idx) => ({
      key,
      label: groupLabelOf(key),
      color: SERIES_PALETTE[idx % SERIES_PALETTE.length],
      points: pts,
    }))
    .sort((a, b) => (b.points.at(-1)?.y ?? 0) - (a.points.at(-1)?.y ?? 0));
}

export interface PublicationGroupRow {
  publicationId: string;
  title: string;
  rubricId: string | null;
  rubricName: string | null;
  rubricColor: string | null;
  postTypeName: string | null;
  publishedAt: string;
  channelsCount: number;
  measuredCount: number;
  totalReach: number | null;
  totalEngagement: number | null;
  erPct: number | null;
  totalClicks: number | null;
  totalFollows: number | null;
  bestRatio: number | null;
  variants: ComparedStatsRow[];
}

export function groupByPublication(rows: ComparedStatsRow[], age: StatsAge): PublicationGroupRow[] {
  const map = new Map<string, ComparedStatsRow[]>();
  for (const r of rows) {
    const arr = map.get(r.publicationId) ?? [];
    arr.push(r);
    map.set(r.publicationId, arr);
  }
  return [...map.entries()]
    .map(([publicationId, variants]) => {
      const sorted = [...variants].sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
      const head = sorted[0];
      const reaches = variants.map((v) => v[age]?.reach).filter((v): v is number => v !== null && v !== undefined);
      const totalReach = reaches.length ? reaches.reduce((a, b) => a + b, 0) : null;
      const totalEngagement = sumOptional(variants.map((v) => v[age]?.engagement));
      const totalClicks = sumOptional(variants.map((v) => v[age]?.clicks));
      const totalFollows = sumOptional(variants.map((v) => v[age]?.follows));
      const ratios = variants.map((v) => v.ratio).filter((v): v is number => v !== null);
      const earliest = variants.map((v) => v.publishedAt).sort()[0];
      return {
        publicationId,
        title: head.title,
        rubricId: head.rubricId,
        rubricName: head.rubricName,
        rubricColor: head.rubricColor,
        postTypeName: head.postTypeName,
        publishedAt: earliest,
        channelsCount: variants.length,
        measuredCount: reaches.length,
        totalReach,
        totalEngagement,
        erPct: totalReach && totalReach > 0 && totalEngagement !== null ? (totalEngagement / totalReach) * 100 : null,
        totalClicks,
        totalFollows,
        bestRatio: ratios.length ? Math.max(...ratios) : null,
        variants: sorted,
      };
    })
    .sort((a, b) => (b.totalReach ?? -1) - (a.totalReach ?? -1) || b.publishedAt.localeCompare(a.publishedAt));
}

export interface ChannelSummaryRow {
  account: StatsAccountSummary;
  subscribers: number | null;
  subscribersDelta: number | null;
  subscribersTrend: StatsSparkPoint[];
  lastMeasuredAt: string | null;
  postsTotal: number;
  postsMeasured: number;
  reachTotal: number | null;
  reachSharePct: number | null;
  medianReach: number | null;
  errPct: number | null;
  engagementTotal: number | null;
  erPct: number | null;
  clicksTotal: number | null;
  followsTotal: number | null;
  extraLatest: Record<string, number | string> | null;
}

export function summarizeChannels(
  accounts: StatsAccountSummary[],
  filteredRows: ComparedStatsRow[],
  accountStats: AccountStat[],
  age: StatsAge,
  bounds: PeriodBounds,
): ChannelSummaryRow[] {
  const byAccStats = groupAccountStats(accountStats);
  const byAccRows = new Map<string, ComparedStatsRow[]>();
  for (const r of filteredRows) {
    if (!r.accountId) continue;
    const arr = byAccRows.get(r.accountId) ?? [];
    arr.push(r);
    byAccRows.set(r.accountId, arr);
  }
  const grandReach = filteredRows.reduce((s, r) => s + (r[age]?.reach ?? 0), 0);

  return accounts
    .map((account) => {
      const stats = byAccStats.get(account.id) ?? (account.latestStat ? [account.latestStat] : []);
      // Someone else's community: whatever was measured there, its audience is not our subscribers.
      const ownStats = account.isOwn ? stats : [];
      const { latest: subscribers, delta: subscribersDelta, lastAt } = accountSubscriberDelta(ownStats, bounds);
      const subscribersTrend: StatsSparkPoint[] = ownStats
        .filter((s) => s.subscribers !== null)
        .map((s, idx) => ({ day: idx, reach: s.subscribers! }));
      const latestWithAny = stats.at(-1) ?? account.latestStat ?? null;

      const rows = byAccRows.get(account.id) ?? [];
      const reaches = rows.map((r) => r[age]?.reach).filter((v): v is number => v !== null && v !== undefined);
      const reachTotal = reaches.length ? reaches.reduce((a, b) => a + b, 0) : null;
      const medianReach = median(reaches);
      const engagementTotal = sumOptional(rows.map((r) => r[age]?.engagement));
      const erBaseRows = rows.filter((r) => (r[age]?.reach ?? 0) > 0 && r[age]?.engagement !== null && r[age]?.engagement !== undefined);
      const erSumReach = erBaseRows.reduce((s, r) => s + (r[age]!.reach ?? 0), 0);
      const erSumEng = erBaseRows.reduce((s, r) => s + (r[age]!.engagement ?? 0), 0);

      return {
        account,
        subscribers,
        subscribersDelta,
        subscribersTrend,
        lastMeasuredAt: lastAt ?? latestWithAny?.measuredAt ?? null,
        postsTotal: rows.length,
        postsMeasured: reaches.length,
        reachTotal,
        reachSharePct: reachTotal !== null && grandReach > 0 ? (reachTotal / grandReach) * 100 : null,
        medianReach,
        errPct: medianReach !== null && subscribers !== null && subscribers > 0 ? (medianReach / subscribers) * 100 : null,
        engagementTotal,
        erPct: erSumReach > 0 ? (erSumEng / erSumReach) * 100 : null,
        clicksTotal: sumOptional(rows.map((r) => r[age]?.clicks)),
        followsTotal: sumOptional(rows.map((r) => r[age]?.follows)),
        extraLatest: account.isOwn ? latestWithAny?.extra ?? null : null,
      };
    })
    .sort((a, b) => (b.reachTotal ?? -1) - (a.reachTotal ?? -1) || (b.subscribers ?? -1) - (a.subscribers ?? -1) || a.account.name.localeCompare(b.account.name));
}

export interface GroupSummaryRow {
  key: string;
  label: string;
  color: string | null;
  publicationsCount: number;
  variantsCount: number;
  measuredCount: number;
  reachTotal: number | null;
  reachSharePct: number | null;
  medianReach: number | null;
  indexRatio: number | null;
  betterCount: number;
  comparedCount: number;
  engagementTotal: number | null;
  erPct: number | null;
  bestPost: ComparedStatsRow | null;
}

function summarizeGroups(
  rows: ComparedStatsRow[],
  age: StatsAge,
  keyOf: (r: ComparedStatsRow) => { key: string; label: string; color: string | null },
): GroupSummaryRow[] {
  const groups = new Map<string, { label: string; color: string | null; rows: ComparedStatsRow[] }>();
  for (const r of rows) {
    const meta = keyOf(r);
    const g = groups.get(meta.key) ?? { label: meta.label, color: meta.color, rows: [] };
    g.rows.push(r);
    groups.set(meta.key, g);
  }
  const grandReach = rows.reduce((s, r) => s + (r[age]?.reach ?? 0), 0);

  return [...groups.entries()]
    .map(([key, g]) => {
      const reaches = g.rows.map((r) => r[age]?.reach).filter((v): v is number => v !== null && v !== undefined);
      const reachTotal = reaches.length ? reaches.reduce((a, b) => a + b, 0) : null;
      const ratios = g.rows.map((r) => r.ratio).filter((v): v is number => v !== null);
      const engagementTotal = sumOptional(g.rows.map((r) => r[age]?.engagement));
      const erBaseRows = g.rows.filter((r) => (r[age]?.reach ?? 0) > 0 && r[age]?.engagement !== null && r[age]?.engagement !== undefined);
      const erSumReach = erBaseRows.reduce((s, r) => s + (r[age]!.reach ?? 0), 0);
      const erSumEng = erBaseRows.reduce((s, r) => s + (r[age]!.engagement ?? 0), 0);
      const bestPost = [...g.rows].filter((r) => r[age]?.reach != null).sort((a, b) => (b[age]!.reach ?? 0) - (a[age]!.reach ?? 0))[0] ?? null;

      return {
        key,
        label: g.label,
        color: g.color,
        publicationsCount: new Set(g.rows.map((r) => r.publicationId)).size,
        variantsCount: g.rows.length,
        measuredCount: reaches.length,
        reachTotal,
        reachSharePct: reachTotal !== null && grandReach > 0 ? (reachTotal / grandReach) * 100 : null,
        medianReach: median(reaches),
        indexRatio: median(ratios),
        betterCount: g.rows.filter((r) => r.verdict === "better").length,
        comparedCount: ratios.length,
        engagementTotal,
        erPct: erSumReach > 0 ? (erSumEng / erSumReach) * 100 : null,
        bestPost,
      };
    })
    .sort((a, b) => (b.reachTotal ?? -1) - (a.reachTotal ?? -1) || (b.indexRatio ?? -1) - (a.indexRatio ?? -1) || a.label.localeCompare(b.label));
}

export function summarizeRubrics(rows: ComparedStatsRow[], age: StatsAge, groupBy: StatsRubricGroup): GroupSummaryRow[] {
  return summarizeGroups(rows, age, (r) => {
    if (groupBy === "postType") {
      return r.postTypeName
        ? { key: r.postTypeName, label: r.postTypeName, color: "#6366f1" }
        : { key: NONE_KEY, label: "Без типа поста", color: null };
    }
    if (groupBy === "plan") {
      return r.planId
        ? { key: r.planId, label: r.planName ?? r.planId, color: "#0891b2" }
        : { key: NONE_KEY, label: "Без контент-плана", color: null };
    }
    return r.rubricId
      ? { key: r.rubricId, label: r.rubricName ?? r.rubricId, color: r.rubricColor ?? "#2563eb" }
      : { key: NONE_KEY, label: "Без рубрики", color: null };
  });
}

export function summarizeFormats(rows: ComparedStatsRow[], age: StatsAge, labelOf: (format: string) => string): GroupSummaryRow[] {
  return summarizeGroups(rows, age, (r) => ({
    key: r.format || "post",
    label: labelOf(r.format || "post"),
    color: null,
  }));
}

export interface AudienceSummaryRow {
  key: string;
  name: string;
  language: string | null;
  channelsCount: number;
  activeChannelsCount: number;
  subscribersTotal: number | null;
  subscribersDelta: number | null;
  postsTotal: number;
  postsMeasured: number;
  reachTotal: number | null;
  reachSharePct: number | null;
  medianReach: number | null;
  engagementTotal: number | null;
  erPct: number | null;
  topChannel: { name: string; reach: number } | null;
  topRubric: { name: string; reach: number } | null;
  channels: ChannelSummaryRow[];
}

export function summarizeAudiences(
  accounts: StatsAccountSummary[],
  filteredRows: ComparedStatsRow[],
  accountStats: AccountStat[],
  age: StatsAge,
  bounds: PeriodBounds,
): AudienceSummaryRow[] {
  const channelSummaries = summarizeChannels(accounts, filteredRows, accountStats, age, bounds);
  const grandReach = filteredRows.reduce((s, r) => s + (r[age]?.reach ?? 0), 0);

  const buckets = new Map<string, { name: string; language: string | null; channels: ChannelSummaryRow[]; rows: ComparedStatsRow[] }>();
  for (const ch of channelSummaries) {
    const key = ch.account.audienceId ?? NONE_KEY;
    const b = buckets.get(key) ?? {
      name: ch.account.audienceName ?? "Без аудитории",
      language: ch.account.audienceId ? ch.account.language : null,
      channels: [],
      rows: [],
    };
    b.channels.push(ch);
    buckets.set(key, b);
  }
  for (const r of filteredRows) {
    const key = r.audienceId ?? NONE_KEY;
    const b = buckets.get(key) ?? {
      name: r.audienceName ?? "Без аудитории",
      language: r.audienceId ? r.language : null,
      channels: [],
      rows: [],
    };
    b.rows.push(r);
    buckets.set(key, b);
  }

  return [...buckets.entries()]
    .map(([key, b]) => {
      const reaches = b.rows.map((r) => r[age]?.reach).filter((v): v is number => v !== null && v !== undefined);
      const reachTotal = reaches.length ? reaches.reduce((a, v) => a + v, 0) : null;
      const subNums = b.channels.map((c) => c.subscribers).filter((v): v is number => v !== null);
      const deltaNums = b.channels.map((c) => c.subscribersDelta).filter((v): v is number => v !== null);
      const engagementTotal = sumOptional(b.rows.map((r) => r[age]?.engagement));
      const erBaseRows = b.rows.filter((r) => (r[age]?.reach ?? 0) > 0 && r[age]?.engagement !== null && r[age]?.engagement !== undefined);
      const erSumReach = erBaseRows.reduce((s, r) => s + (r[age]!.reach ?? 0), 0);
      const erSumEng = erBaseRows.reduce((s, r) => s + (r[age]!.engagement ?? 0), 0);

      const topCh = b.channels.find((c) => (c.reachTotal ?? 0) > 0);
      const rubricTotals = new Map<string, { name: string; reach: number }>();
      for (const r of b.rows) {
        if (!r.rubricName || r[age]?.reach == null) continue;
        const cur = rubricTotals.get(r.rubricName) ?? { name: r.rubricName, reach: 0 };
        cur.reach += r[age]!.reach!;
        rubricTotals.set(r.rubricName, cur);
      }
      const topRubric = [...rubricTotals.values()].sort((a, v) => v.reach - a.reach)[0] ?? null;

      return {
        key,
        name: b.name,
        language: b.language,
        channelsCount: b.channels.length,
        activeChannelsCount: b.channels.filter((c) => c.account.isActive).length,
        subscribersTotal: subNums.length ? subNums.reduce((a, v) => a + v, 0) : null,
        subscribersDelta: deltaNums.length ? deltaNums.reduce((a, v) => a + v, 0) : null,
        postsTotal: b.rows.length,
        postsMeasured: reaches.length,
        reachTotal,
        reachSharePct: reachTotal !== null && grandReach > 0 ? (reachTotal / grandReach) * 100 : null,
        medianReach: median(reaches),
        engagementTotal,
        erPct: erSumReach > 0 ? (erSumEng / erSumReach) * 100 : null,
        topChannel: topCh ? { name: topCh.account.name, reach: topCh.reachTotal! } : null,
        topRubric,
        channels: b.channels,
      };
    })
    .sort((a, b) => (b.reachTotal ?? -1) - (a.reachTotal ?? -1) || (b.subscribersTotal ?? -1) - (a.subscribersTotal ?? -1) || a.name.localeCompare(b.name));
}

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\n\r;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function rowsToCsv(headers: string[], data: Array<Array<string | number | null | undefined>>): string {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of data) lines.push(row.map(csvEscape).join(","));
  return `\uFEFF${lines.join("\r\n")}`;
}
