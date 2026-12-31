/* Statistics of published posts: shared labels of the «Статистика» block and the registry. */

export interface GPostStat {
  id: string;
  measuredAt: string;
  /** cabinet | public | api */
  source: string;
  views: number | null;
  viewers: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  follows: number | null;
  avgWatchSec: number | null;
  extra?: Record<string, number | string> | null;
  note: string | null;
  authorName: string | null;
}

export type StatKey = "views" | "viewers" | "likes" | "comments" | "shares" | "saves" | "clicks" | "follows" | "avgWatchSec";

export const STAT_METRICS: Array<{ key: StatKey; label: string; short: string }> = [
  { key: "views", label: "Просмотры", short: "просм." },
  { key: "viewers", label: "Охват", short: "охват" },
  { key: "likes", label: "Реакции", short: "реакц." },
  { key: "comments", label: "Комментарии", short: "комм." },
  { key: "shares", label: "Репосты", short: "репост." },
  { key: "saves", label: "Сохранения", short: "сохр." },
  { key: "clicks", label: "Клики по ссылке", short: "клик." },
  { key: "follows", label: "Подписки", short: "подп." },
  { key: "avgWatchSec", label: "Средний просмотр, с", short: "с в среднем" },
];

export const STAT_FIELDS = `id measuredAt source ${STAT_METRICS.map((m) => m.key).join(" ")} note authorName`;

export const STAT_SOURCE_LABELS: Record<string, string> = {
  cabinet: "кабинет площадки",
  public: "открытая страница",
  api: "API",
};

/** null = the platform does not show the number; 0 is a real zero. */
export const statValue = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : v.toLocaleString("ru-RU"));

/** «120 просм. · 3 реакц.» — the numbers a platform gave, the first few. */
export function statSummary(stat: GPostStat, limit = 4): string {
  return STAT_METRICS.filter((m) => stat[m.key] !== null && stat[m.key] !== undefined)
    .slice(0, limit)
    .map((m) => `${statValue(stat[m.key])} ${m.short}`)
    .join(" · ");
}
