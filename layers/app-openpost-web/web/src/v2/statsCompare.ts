/*
 * «Статистика»: which posts did better. A post is compared with what is usual for its own platform (the median of
 * the platform's posts) at the same age. Pure functions, no imports: tested in ../../../statsCompare.test.ts.
 */

export type StatsAge = "day1" | "day7" | "day30" | "day90" | "now";
export type StatsOrder = "best" | "worst" | "new";

export const STATS_AGES: Array<{ value: StatsAge; label: string }> = [
  { value: "day1", label: "1 день" },
  { value: "day7", label: "7 дней" },
  { value: "day30", label: "30 дней" },
  { value: "day90", label: "90 дней" },
  { value: "now", label: "Сейчас" },
];

/** Fewer posts than this on a platform and there is no «usual» to compare with. */
export const MIN_GROUP = 3;
const BETTER = 1.5;
const WORSE = 0.67;

export type ComparableRow = {
  accountId: string | null;
  publishedAt: string;
} & Record<StatsAge, { reach: number | null } | null>;

export type Compared<T> = T & {
  /** Reach at the chosen age. */
  value: number | null;
  /** value ÷ the platform's median at that age; null when there is nothing to compare with. */
  ratio: number | null;
};

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function compareRows<T extends ComparableRow>(rows: T[], age: StatsAge): Array<Compared<T>> {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const value = row[age]?.reach;
    if (value == null) continue;
    const key = row.accountId ?? "";
    groups.set(key, [...(groups.get(key) ?? []), value]);
  }
  return rows.map((row) => {
    const value = row[age]?.reach ?? null;
    const group = groups.get(row.accountId ?? "") ?? [];
    const usual = group.length >= MIN_GROUP ? median(group) : null;
    return { ...row, value, ratio: value != null && usual ? value / usual : null };
  });
}

export function verdictOf(ratio: number | null): "better" | "worse" | "usual" | null {
  if (ratio === null) return null;
  return ratio >= BETTER ? "better" : ratio <= WORSE ? "worse" : "usual";
}

/** best / worst: by the ratio, posts without one last (by reach among themselves); new: by publication date. */
export function sortRows<T extends Compared<ComparableRow>>(rows: T[], order: StatsOrder): T[] {
  const newer = (a: T, b: T) => b.publishedAt.localeCompare(a.publishedAt);
  if (order === "new") return [...rows].sort(newer);
  const sign = order === "best" ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (a.ratio === null || b.ratio === null) {
      if (a.ratio !== b.ratio) return a.ratio === null ? 1 : -1;
      return (b.value ?? -1) - (a.value ?? -1) || newer(a, b);
    }
    return sign * (a.ratio - b.ratio) || newer(a, b);
  });
}

/** A week is the fairest age to compare at; until enough posts have it, what they have now. */
export function defaultAge(rows: ComparableRow[]): StatsAge {
  return rows.filter((row) => row.day7?.reach != null).length >= 5 ? "day7" : "now";
}
