import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import path from "node:path";

describe("media fullscreen viewer & lightbox", () => {
  it("computes zoom steps, clamps bounds, and zooms toward cursor point", async () => {
    const vite = await createServer({
      configFile: path.resolve("layers/app-openpost-web/web/vite.config.ts"),
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
    });
    try {
      const mod = await vite.ssrLoadModule("/src/components/v2/media/context.ts");

      expect(mod.clampZoom(0.2)).toBe(1);
      expect(mod.clampZoom(20)).toBe(8);
      expect(mod.clampZoom(20, 4)).toBe(4);
      expect(mod.clampZoom(Number.NaN)).toBe(1);

      expect(mod.nextZoomStep(1, 1)).toBeCloseTo(1.4, 2);
      expect(mod.nextZoomStep(1.1, -1)).toBe(1);

      // Zooming toward a point to the right of center shifts offset left so that point stays under cursor.
      const zoomed = mod.zoomTowardPoint({
        state: { scale: 1, offset: { x: 0, y: 0 } },
        nextScale: 2,
        point: { x: 600, y: 300 },
        center: { x: 500, y: 300 },
      });
      expect(zoomed.scale).toBe(2);
      expect(zoomed.offset.x).toBeCloseTo(-100, 5);
      expect(zoomed.offset.y).toBeCloseTo(0, 5);

      // Returning to 1x resets offset to zero.
      const reset = mod.zoomTowardPoint({
        state: zoomed,
        nextScale: 1,
        point: { x: 600, y: 300 },
        center: { x: 500, y: 300 },
      });
      expect(reset).toEqual({ scale: 1, offset: { x: 0, y: 0 } });
    } finally {
      await vite.close();
    }
  }, 30000);

  it("shows right edits/editor sidebar only when post is NOT published", async () => {
    const vite = await createServer({
      configFile: path.resolve("layers/app-openpost-web/web/vite.config.ts"),
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
    });
    try {
      const mod = await vite.ssrLoadModule("/src/components/v2/media/context.ts");

      expect(mod.shouldShowPublicationSidebar("published")).toBe(false);
      expect(mod.shouldShowPublicationSidebar("draft")).toBe(true);
      expect(mod.shouldShowPublicationSidebar("pending_review")).toBe(true);
      expect(mod.shouldShowPublicationSidebar("changes_requested")).toBe(true);
      expect(mod.shouldShowPublicationSidebar("approved")).toBe(true);
      expect(mod.shouldShowPublicationSidebar("scheduled")).toBe(true);
      expect(mod.shouldShowPublicationSidebar("failed")).toBe(true);
      expect(mod.shouldShowPublicationSidebar("draft", true)).toBe(false);
      expect(mod.shouldShowPublicationSidebar(null)).toBe(false);

      expect(mod.toViewerItem({ id: "1", url: "/media/1", kind: "image", name: "photo.jpg" })).toMatchObject({
        id: "1",
        url: "/media/1",
        kind: "image",
        name: "photo.jpg",
      });
      expect(mod.toViewerItem({ id: "2", url: "/media/2", playUrl: "/media/2?variant=play", kind: "video", name: "clip.mp4" })).toMatchObject({
        id: "2",
        playUrl: "/media/2?variant=play",
        kind: "video",
      });
      expect(mod.toViewerItem({ id: "3", url: "/media/3", kind: "other", name: "doc.pdf" })).toBeNull();
    } finally {
      await vite.close();
    }
  }, 30000);

  it("renders clickable fullscreen triggers on images and videos in PostPreview and SSRs v2 pages cleanly", async () => {
    const vite = await createServer({
      configFile: path.resolve("layers/app-openpost-web/web/vite.config.ts"),
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
    });
    try {
      const { MediaViewerProvider, PostPreview } = await vite.ssrLoadModule("/src/components/v2/index.ts");
      const { PublicationEditorPage } = await vite.ssrLoadModule("/src/v2/g2/PublicationEditor.tsx");
      const { default: MediaPage } = await vite.ssrLoadModule("/src/pages/v2/Media.tsx");
      const { default: PublishedPage } = await vite.ssrLoadModule("/src/pages/v2/Published.tsx");

      const previewHtml = renderToString(
        createElement(
          MediaViewerProvider,
          null,
          createElement(PostPreview, {
            network: "telegram",
            content: "Пост с фото и видео",
            media: [
              { id: "img-1", url: "/media/img-1", kind: "image", name: "cover.png" },
              { id: "vid-1", url: "/media/vid-1", kind: "video", name: "reel.mp4" },
            ],
          }),
        ),
      );
      expect(previewHtml).toContain("Открыть на весь экран: cover.png");
      expect(previewHtml).toContain("Открыть и воспроизвести: reel.mp4");

      const server = {
        projectId: "00000000-0000-0000-0000-000000000001",
        user: { id: 1, name: "User" },
        params: { publicationId: "00000000-0000-0000-0000-000000000002" },
        query: {},
        now: "2026-12-25T00:00:00Z",
      };
      expect(renderToString(createElement(PublicationEditorPage, { server }))).toContain("Редактор публикации");
      expect(renderToString(createElement(MediaPage, server))).toContain("Медиатека");
      expect(renderToString(createElement(PublishedPage, server))).toContain("Публикации");
    } finally {
      await vite.close();
    }
  }, 30000);
});
