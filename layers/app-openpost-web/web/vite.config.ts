import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ isSsrBuild }) => {
  const rootDir = path.resolve(import.meta.dirname);

  return {
    root: rootDir,
    publicDir: path.resolve(rootDir, "public"),
    base: "/openpost-assets/",
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(rootDir, "src"),
      },
      dedupe: ["react", "react-dom", "@inertiajs/react"],
    },
    build: isSsrBuild
      ? {
          outDir: path.resolve(rootDir, "dist/server"),
          emptyOutDir: true,
          ssrEmitAssets: true,
          rollupOptions: {
            output: {
              entryFileNames: "ssr.js",
              format: "es",
            },
          },
        }
      : {
          manifest: "manifest.json",
          outDir: path.resolve(rootDir, "dist/client"),
          emptyOutDir: true,
          rollupOptions: {
            input: path.resolve(rootDir, "src/app.tsx"),
            output: {
              entryFileNames: "[name].js",
              chunkFileNames: "assets/[name]-[hash].js",
              assetFileNames: "assets/[name]-[hash][extname]",
            },
          },
        },
  };
});
