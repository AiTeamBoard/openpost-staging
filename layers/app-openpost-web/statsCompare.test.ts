import { describe, expect, it } from "vitest";
import { compareRows, defaultAge, median, sortRows, verdictOf, type ComparableRow } from "./web/src/v2/statsCompare.js";

const row = (name: string, accountId: string, publishedAt: string, now: number | null, day7: number | null = null) => ({
  name,
  accountId,
  publishedAt,
  day1: null,
  day7: day7 === null ? null : { reach: day7 },
  day30: null,
  day90: null,
  now: now === null ? null : { reach: now },
});

describe("comparing posts", () => {
  const rows = [
    row("usual", "vk", "2026-12-01", 100),
    row("hit", "vk", "2026-12-02", 300),
    row("flop", "vk", "2026-12-03", 20),
    row("unmeasured", "vk", "2026-12-04", null),
    row("small channel", "tg", "2026-12-05", 9),
  ];

  it("compares a post with its own platform, when there are enough posts there", () => {
    expect(median([1, 3, 2, 4])).toBe(2.5);
    const compared = compareRows(rows, "now");
    expect(compared.map((r) => r.ratio)).toEqual([1, 3, 0.2, null, null]);
    expect(compared.map((r) => verdictOf(r.ratio))).toEqual(["usual", "better", "worse", null, null]);
  });

  it("puts posts with nothing to compare last", () => {
    const names = (order: "best" | "worst" | "new") => sortRows(compareRows(rows as ComparableRow[], "now"), order).map((r) => (r as unknown as { name: string }).name);
    expect(names("best")).toEqual(["hit", "usual", "flop", "small channel", "unmeasured"]);
    expect(names("worst")).toEqual(["flop", "usual", "hit", "small channel", "unmeasured"]);
    expect(names("new")[0]).toBe("small channel");
  });

  it("compares by the week once enough posts have one", () => {
    expect(defaultAge(rows)).toBe("now");
    expect(defaultAge(Array.from({ length: 5 }, (_, i) => row(`p${i}`, "vk", "2026-12-01", 1, 1)))).toBe("day7");
  });
});
