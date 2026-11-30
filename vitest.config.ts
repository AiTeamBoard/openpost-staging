import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // adminizer and @nodeknit/* import without file extensions, which Node's ESM loader rejects; run them through Vite.
    server: { deps: { inline: ["adminizer", /@nodeknit\//] } },
    include: ["layers/**/*.{test,spec}.ts", "tests/**/*.{test,spec}.ts"],
    exclude: ["**/node_modules/**", "layers/app-openpost-web/web/**"],
    pool: "forks",
  },
});
