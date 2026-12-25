import * as React from "react";
import { MediaLightbox } from "./MediaLightbox";
import { MediaViewerContext, type MediaViewerContextValue, type MediaViewerRequest } from "./context";

const InsideProviderContext = React.createContext(false);

/**
 * Mounts one global fullscreen MediaLightbox for the whole app.
 * Safe to place in both app.tsx/ssr.tsx and AppShellV2: nested providers are no-ops.
 */
export function MediaViewerProvider({ children, userNames }: { children: React.ReactNode; userNames?: Record<string, string> }) {
  const alreadyMounted = React.useContext(InsideProviderContext);
  const [request, setRequest] = React.useState<MediaViewerRequest | null>(null);
  const [index, setIndex] = React.useState(0);

  const openMedia = React.useCallback((next: MediaViewerRequest) => {
    if (!next.items.length) return;
    const clamped = Math.max(0, Math.min(next.index ?? 0, next.items.length - 1));
    setIndex(clamped);
    setRequest(next);
  }, []);

  const closeMedia = React.useCallback(() => {
    setRequest((cur) => {
      cur?.onClose?.();
      return null;
    });
  }, []);

  const value = React.useMemo<MediaViewerContextValue>(
    () => ({ openMedia, closeMedia, isOpen: request !== null }),
    [openMedia, closeMedia, request],
  );

  if (alreadyMounted) {
    return <>{children}</>;
  }

  return (
    <InsideProviderContext.Provider value={true}>
      <MediaViewerContext.Provider value={value}>
        {children}
        {request && (
          <MediaLightbox
            open
            items={request.items}
            index={index}
            onIndexChange={(nextIndex) => {
              setIndex(nextIndex);
              const item = request.items[nextIndex];
              if (item) request.onIndexChange?.(nextIndex, item);
            }}
            onClose={closeMedia}
            publication={
              request.publication
                ? {
                    ...request.publication,
                    userNames: request.publication.userNames ?? userNames,
                  }
                : null
            }
            meta={request.meta}
            defaultUserNames={userNames}
          />
        )}
      </MediaViewerContext.Provider>
    </InsideProviderContext.Provider>
  );
}
