import { Loader2 } from "lucide-react";
import { useLiveStatus } from "@/lib/live";

/**
 * Full-screen «Идёт загрузка, подождите…» while the server is unreachable (deploy, restart,
 * network). The page underneath is kept as is: when the same server version comes back the
 * overlay just disappears and data refetches; a new version reloads the page (lib/live.ts).
 */
export function ConnectionOverlay() {
  const status = useLiveStatus();
  if (status !== "offline") return null;
  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-busy="true"
      aria-label="Идёт загрузка, подождите"
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-background/70 backdrop-blur-sm"
    >
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-lg border bg-card px-8 py-6 text-center shadow-lg">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" aria-hidden="true" />
        <div className="text-base font-medium">Идёт загрузка, подождите…</div>
        <div className="text-sm text-muted-foreground">
          Сервер обновляется или временно недоступен. Страница продолжит работу сама, как только связь восстановится.
        </div>
      </div>
    </div>
  );
}
