import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";
import path from "node:path";

describe("review queue server rendering", () => {
  it("renders the initial page for a project", async () => {
    const vite = await createServer({
      configFile: path.resolve("layers/app-openpost-web/web/vite.config.ts"),
      server: { middlewareMode: true },
      appType: "custom",
    });
    try {
      const { ReviewQueuePage } = await vite.ssrLoadModule("/src/v2/g2/ReviewQueue.tsx");
      const html = renderToString(createElement(ReviewQueuePage, {
        server: { projectId: "project-id", user: { id: 1, name: "User" }, params: {}, query: {}, now: "2026-12-25T00:00:00Z" },
      }));
      expect(html).toContain("Согласование");
    } finally {
      await vite.close();
    }
  }, 30000);
});
