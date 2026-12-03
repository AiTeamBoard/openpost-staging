import { describe, expect, it } from "vitest";
import { contentChecks, defaultFormat, formatFor, formatLabel, formatsOf } from "./formats.js";

describe("formats", () => {
  it("per network, first is the default", () => {
    expect(formatsOf("telegram")).toEqual(["post", "short", "video_note", "story"]);
    expect(defaultFormat("youtube")).toBe("short");
    expect(defaultFormat("tiktok")).toBe("short");
    expect(formatsOf("pikabu")).toEqual(["post"]);
    expect(formatLabel("instagram", "short")).toBe("Reels");
    expect(formatLabel("telegram", "video_note")).toBe("Кружок");
  });

  it("formatFor validates against the network", () => {
    expect(formatFor("youtube", undefined)).toBe("short");
    expect(formatFor("telegram", "story")).toBe("story");
    expect(() => formatFor("pikabu", "short")).toThrow(/no short format/);
    expect(() => formatFor("telegram", "reel")).toThrow(/must be one of/);
  });

  it("content checks: a short needs one vertical video", () => {
    const vertical = { kind: "video", mimeType: "video/mp4", width: 1080, height: 1920, durationSec: 30 };
    const wide = { ...vertical, width: 1920, height: 1080 };
    const errors = (xs: ReturnType<typeof contentChecks>) => xs.filter((c) => !c.ok && c.level === "error");
    expect(errors(contentChecks("youtube", "short", { text: "x", media: [vertical] }))).toEqual([]);
    expect(errors(contentChecks("youtube", "short", { text: "x", media: [] }))).toHaveLength(1);
    expect(contentChecks("youtube", "short", { text: "x", media: [wide] }).some((c) => c.level === "warning" && !c.ok)).toBe(true);
    expect(errors(contentChecks("youtube", "short", { text: "", media: [{ ...vertical, durationSec: 400 }] }))).toHaveLength(1);
    expect(errors(contentChecks("telegram", "video_note", { text: "", media: [{ ...vertical, durationSec: 90 }] }))).toHaveLength(1);
    expect(errors(contentChecks("telegram", "story", { text: "", media: [vertical, vertical] }))).toHaveLength(1);
    expect(errors(contentChecks("telegram", "post", { text: "", media: [] }))).toHaveLength(1);
  });
});

describe("media specs (Postmypost «Требования»)", () => {
  const v = (durationSec: number, mb = 1, name = "v.mp4") => ({ kind: "video", mimeType: "video/mp4", width: 1080, height: 1920, durationSec, size: mb * 1024 * 1024, name });
  const img = (mb = 1) => ({ kind: "image", mimeType: "image/jpeg", size: mb * 1024 * 1024 });
  const failing = (xs: ReturnType<typeof contentChecks>) => xs.filter((c) => !c.ok).map((c) => `${c.level}: ${c.text}`);

  it("durations, sizes, counts, mixing and hashtags", () => {
    expect(failing(contentChecks("instagram", "short", { text: "x", media: [v(2)] }))).toEqual(["error: «v.mp4»: короче 3 с"]);
    expect(failing(contentChecks("instagram", "short", { text: "x", media: [v(30, 400)] }))[0]).toMatch(/больше 300 МБ/);
    expect(failing(contentChecks("facebook", "short", { text: "x", media: [v(100)] }))[0]).toMatch(/дольше 90 с/);
    expect(failing(contentChecks("vk", "short", { text: "x", media: [v(90)] }))[0]).toMatch(/^warning: .*дольше 60 с/);
    expect(failing(contentChecks("mastodon", "post", { text: "x", media: [img(), img(), img(), img(), img()] }))[0]).toMatch(/Не больше 4 фото/);
    expect(failing(contentChecks("twitter", "post", { text: "x", media: [img(), v(10)] }))).toContain("warning: Фото и видео нельзя смешивать в одном посте");
    expect(failing(contentChecks("discord", "post", { text: "x", media: [img(30)] }))[0]).toMatch(/больше 25 МБ/);
    const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ");
    expect(failing(contentChecks("instagram", "post", { text: tags, media: [img()] }))[0]).toMatch(/31/);
    expect(failing(contentChecks("youtube", "short", { text: "x", media: [v(170)] }))).toEqual([]);
  });

  it("new networks have formats", () => {
    expect(formatsOf("rutube")).toEqual(["video", "short"]);
    expect(formatLabel("rutube", "short")).toBe("Shorts");
    expect(formatsOf("mastodon")).toEqual(["post"]);
  });
});
