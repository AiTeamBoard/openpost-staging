import { createInertiaApp } from "@inertiajs/react";
import { hydrateRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MediaViewerProvider } from "@/components/v2/media/MediaViewerProvider";
import { watchTheme } from "@/lib/theme";
import "./index.css";

watchTheme();

createInertiaApp({
  resolve: async (name) => {
    const pages = import.meta.glob("./pages/**/*.tsx");
    const page = pages[`./pages/${name}.tsx`];

    if (!page) {
      throw new Error(`Page not found: ${name}`);
    }

    return (await page()) as { default: unknown };
  },
  setup({ el, App, props }) {
    hydrateRoot(
      el,
      <TooltipProvider>
        <MediaViewerProvider>
          <App {...props} />
        </MediaViewerProvider>
        <Toaster />
        <Sonner />
      </TooltipProvider>,
    );
  },
});
