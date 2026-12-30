import { createInertiaApp } from "@inertiajs/react";
import { renderToString } from "react-dom/server";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MediaViewerProvider } from "@/components/v2/media/MediaViewerProvider";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./index.css";

export async function renderPage(page: {
  component: string;
  props: Record<string, unknown>;
  url: string;
  version: string;
}): Promise<{ html: string; head: string[] }> {
  const result = await createInertiaApp({
    page: {
      clearHistory: false,
      encryptHistory: false,
      flash: {},
      rememberedState: {},
      ...page,
      props: { errors: {}, ...page.props },
    },
    render: renderToString,
    resolve: async (name) => {
      const pages = import.meta.glob("./pages/**/*.tsx", { eager: true });
      const module = pages[`./pages/${name}.tsx`] as { default: unknown } | undefined;

      if (!module) {
        throw new Error(`Page not found: ${name}`);
      }

      return module;
    },
    setup({ App, props }) {
      return (
        <TooltipProvider>
          <MediaViewerProvider>
            <App {...props} />
          </MediaViewerProvider>
          <Toaster />
          <Sonner />
        </TooltipProvider>
      );
    },
  });

  return {
    html: result.body,
    head: [`<script>${THEME_INIT_SCRIPT}</script>`, ...result.head],
  };
}
