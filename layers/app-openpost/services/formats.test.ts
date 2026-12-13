import { describe, expect, it } from "vitest";
import { contentChecks, defaultFormat, fieldBox, formatFor, formatLabel, formatsOf, safeFieldOf, safeFieldsOf } from "./formats.js";

describe("formats", () => {
  it("per network, first is the default", () => {
    expect(formatsOf("telegram")).toEqual(["post", "short", "video_note", "story"]);
    expect(defaultFormat("youtube")).toBe("short");
    expect(defaultFormat("tiktok")).toBe("short");
    expect(formatsOf("pikabu")).toEqual(["article", "post"]);
    expect(defaultFormat("devto")).toBe("article");
    expect(defaultFormat("hackernews")).toBe("link");
    expect(formatsOf("bluesky")).toEqual(["post", "thread", "video"]);
    expect(formatLabel("devto", "article")).toBe("Статья");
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

describe("safe field: what the platform shows of the frame", () => {
  it("Telegram has no Shorts: a vertical video is the centre square of the 9:16 frame", () => {
    expect(formatLabel("telegram", "short")).toBe("Вертикальное видео");
    expect(formatLabel("youtube", "short")).toBe("Shorts");
    const f = safeFieldOf("telegram", "short", { width: 1080, height: 1920 })!;
    expect(f).toMatchObject({ shape: "square", x: 0, y: 21.88, w: 100, h: 56.25 });
    expect(f.px).toEqual({ x: 0, y: 420, w: 1080, h: 1080, frameWidth: 1080, frameHeight: 1920 });
  });

  it("depends on the real frame; without one — the format's usual frame", () => {
    expect(safeFieldOf("telegram", "short")!.px).toMatchObject({ y: 420, h: 1080 });
    expect(safeFieldOf("telegram", "short", { width: 720, height: 1280 })!.px).toMatchObject({ y: 280, h: 720 });
    // a wide video is cropped on the sides
    expect(fieldBox("square", 1920, 1080).px).toMatchObject({ x: 420, y: 0, w: 1080, h: 1080 });
    expect(fieldBox("square", 1000, 1000)).toMatchObject({ x: 0, y: 0, w: 100, h: 100 });
  });

  it("a «кружок» is a circle in its square; other formats and networks are not cropped", () => {
    expect(safeFieldOf("telegram", "video_note")).toMatchObject({ shape: "circle", x: 0, y: 0, w: 100, h: 100 });
    expect(safeFieldOf("telegram", "post")).toBeNull();
    expect(safeFieldOf("telegram", "story")).toBeNull();
    expect(safeFieldOf("youtube", "short")).toBeNull();
  });

  it("task context: fields of the formats a network has, with a brief for the maker", () => {
    const fields = safeFieldsOf("telegram");
    expect(Object.keys(fields)).toEqual(["short", "video_note"]);
    expect(fields.short!.guide).toMatch(/centre 1080×1080 square of the 1080×1920 frame \(y 420–1500 px\)/);
    expect(fields.short!.guide).toMatch(/captions/);
    expect(fields.video_note!.guide).toMatch(/circle/);
    expect(safeFieldsOf("youtube")).toEqual({});
  });

  it("readiness tells the reviewer what the feed shows", () => {
    const vertical = { kind: "video", mimeType: "video/mp4", width: 1080, height: 1920, durationSec: 30 };
    const note = contentChecks("telegram", "short", { text: "x", media: [vertical] }).find((c) => c.text.includes("квадрат"));
    expect(note).toMatchObject({ ok: true, level: "info" });
    expect(note!.text).toContain("от 420 до 1500 px по высоте");
    const circle = contentChecks("telegram", "video_note", { text: "", media: [{ ...vertical, width: 640, height: 640 }] });
    expect(circle.some((c) => c.text.includes("по кругу"))).toBe(true);
    // a platform that does not crop says nothing about a field
    expect(contentChecks("youtube", "short", { text: "x", media: [vertical] }).some((c) => c.text.includes("квадрат"))).toBe(false);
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
    expect(failing(contentChecks("vk", "short", { text: "x", media: [v(200)] }))[0]).toMatch(/^error: .*дольше 3 мин/);
    expect(failing(contentChecks("mastodon", "post", { text: "x", media: [img(), img(), img(), img(), img()] }))[0]).toMatch(/Не больше 4 фото/);
    expect(failing(contentChecks("twitter", "post", { text: "x", media: [img(), v(10)] }))).toContain("warning: Фото и видео нельзя смешивать в одном посте");
    expect(failing(contentChecks("discord", "post", { text: "x", media: [img(30)] }))[0]).toMatch(/больше 20 МБ/);
    const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ");
    expect(failing(contentChecks("instagram", "post", { text: tags, media: [img()] }))[0]).toMatch(/31/);
    expect(failing(contentChecks("youtube", "short", { text: "x", media: [v(170)] }))).toEqual([]);
    // Bluesky: image ≤ 2 MB; Viber: one JPEG ≤ 1 MB; VK story ≤ 15 s; Instagram carousel ≤ 20
    expect(failing(contentChecks("bluesky", "post", { text: "x", media: [img(3)] }))[0]).toMatch(/больше 2 МБ/);
    expect(failing(contentChecks("viber", "post", { text: "x", media: [img(), img()] }))[0]).toMatch(/Не больше 1 фото/);
    expect(failing(contentChecks("vk", "story", { text: "", media: [v(20)] }))[0]).toMatch(/дольше 15 с/);
    expect(failing(contentChecks("instagram", "post", { text: "x", media: Array.from({ length: 21 }, () => img()) }))[0]).toMatch(/Не больше 20 фото/);
  });

  it("article, link and thread checks", () => {
    expect(failing(contentChecks("devto", "article", { text: "body", title: "", media: [] }))).toEqual(["error: Статья: нужен заголовок"]);
    expect(failing(contentChecks("devto", "article", { text: "body", title: "T", media: [img()] }))).toEqual([]);
    expect(failing(contentChecks("hackernews", "link", { text: "no address", title: "Show HN: x", media: [] }))[0]).toMatch(/нет адреса/);
    expect(failing(contentChecks("hackernews", "link", { text: "https://restoapp.org", title: "Show HN: x", media: [] }))).toEqual([]);
    expect(failing(contentChecks("bluesky", "thread", { text: "one", media: [] }))[0]).toMatch(/меньше двух частей/);
    expect(failing(contentChecks("bluesky", "thread", { text: "one\n\ntwo", media: [] }))).toEqual([]);
  });

  it("new networks have formats", () => {
    expect(formatsOf("rutube")).toEqual(["video", "short"]);
    expect(formatLabel("rutube", "short")).toBe("Shorts");
    expect(formatsOf("mastodon")).toEqual(["post"]);
  });
});
