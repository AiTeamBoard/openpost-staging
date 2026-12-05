import { describe, expect, it } from "vitest";
import { translateLink } from "./legacyLinks.js";

const known: Record<string, string> = { "projects:1": "P", "publications:12": "PUB", "post_variants:4": "V", "accounts:3": "A", "rubrics:5": "T", "media_files:7": "M", "agent_tasks:9": "TASK" };
const lookup = async (entity: string, old: number) => known[`${entity}:${old}`] ?? null;
const go = (url: string) => translateLink(url, lookup);

describe("former links", () => {
  it("follow the numbers to uuids, whatever their shape", async () => {
    expect(await go("/p/1/review?variant=4")).toBe("/project/P/review?variant=V");
    expect(await go("/p/1/publications/12?variant=4&tab=history")).toBe("/project/P/publication/PUB?variant=V&tab=history");
    expect(await go("/project/1/review/publication/12/account/3/variant/4")).toBe("/project/P/review/publication/PUB/account/A/variant/V");
    expect(await go("/p/1/tasks/9")).toBe("/project/P/task/TASK");
    expect(await go("/p/1/topics?topic=5")).toBe("/project/P/topics/topic/T");
    expect(await go("/project/1/content/month?account=3&date=2026-12-01")).toBe("/project/P/content/month?account=A&date=2026-12-01");
    expect(await go("/project/1/media/media-file/7")).toBe("/project/P/media/media-file/M");
  });

  it("leave current and unknown addresses alone", async () => {
    for (const url of ["/project/P/review", "/project/99/review", "/project/P/plans?plan=new", "/media/M", "/agents"]) expect(await go(url)).toBe(url);
  });
});
