/* Screen 9 «История версий» on its own route (the editor has the same panel as a tab). */
import { shortId } from "@/v2/format";
import { useLiveRefresh } from "@/lib/live";
import * as React from "react";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { MediaPublicationContext, NetworkIcon, ShareButton, VariantStatusBadge } from "@/components/v2";
import { networkMeta } from "@/v2/networks";
import { routes } from "@/v2/routes";
import { setUrlModels, setUrlParams } from "@/v2/url";
import type { V2ServerProps } from "@/v2/V2Page";
import { errorMessage, fetchPublication, fetchWorkers, mutations, idParam, type GMedia, type GPublication, type GRevision } from "./api";
import { G2Page, useReloadShell } from "./G2Page";
import { HistoryPanel } from "./HistoryPanel";
import { ErrorState, LoadingState, networkOf } from "./ui";

export function HistoryScreenPage({ server }: { server: V2ServerProps }) {
  const publicationId = idParam(server.params.publicationId);
  return (
    <G2Page server={server} section="review" title="История версий">
      {publicationId && server.projectId ? (
        <HistoryScreen server={server} projectId={server.projectId} publicationId={publicationId} />
      ) : (
        <ErrorState message="Публикация не найдена" />
      )}
    </G2Page>
  );
}

const EDITABLE = new Set(["draft", "generating", "pending_review", "changes_requested", "approved"]);

function HistoryScreen({ server, projectId, publicationId }: { server: V2ServerProps; projectId: string; publicationId: string }) {
  const reloadShell = useReloadShell();
  const [pub, setPub] = React.useState<GPublication | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [activeId, setActiveId] = React.useState<string | null>(idParam(server.query.variant));
  const [workerNames, setWorkerNames] = React.useState<Record<string, string>>({});

  const load = React.useCallback(async () => {
    try {
      setPub(await fetchPublication(publicationId));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [publicationId]);

  useLiveRefresh(() => void load());

  React.useEffect(() => {
    void load();
    fetchWorkers()
      .then((ws) => setWorkerNames(Object.fromEntries(ws.map((w) => [w.id, w.name]))))
      .catch(() => undefined);
  }, [load]);

  React.useEffect(() => {
    const shown = pub?.variants.find((v) => v.id === activeId) ?? pub?.variants[0];
    if (shown) setUrlModels({ publication: publicationId, account: shown.accountId, variant: shown.id });
  }, [activeId, pub, publicationId]);

  const userNames = React.useMemo<Record<string, string>>(() => {
    const id = Number(server.user.id);
    return Number.isFinite(id) ? { [id]: server.user.name || server.user.email || "Вы" } : {};
  }, [server.user]);

  if (error && !pub) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!pub) return <LoadingState />;

  const variant = pub.variants.find((v) => v.id === activeId) ?? pub.variants[0];
  if (!variant) return <ErrorState message="В публикации нет вариантов" />;

  const mediaById: Record<string, GMedia> = {};
  for (const v of pub.variants) for (const r of v.revisions) for (const m of r.media) mediaById[m.id] = m;

  const restore = async (r: GRevision) => {
    try {
      await mutations.saveRevision({
        variantId: variant.id,
        expectedRevisionId: variant.currentRevisionId,
        content: r.content,
        title: r.title,
        mediaIds: r.mediaIds,
        note: `Возврат к ревизии ${r.number}`,
        approve: false,
      });
    } catch (e) {
      throw new Error(errorMessage(e));
    }
    toast.success(`Ревизия ${r.number} возвращена как новая`);
    await load();
    reloadShell();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <a href={routes.publication(projectId, pub.id, variant.id)} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" aria-hidden />
          К редактору
        </a>
        <h1 className="text-lg font-semibold">
          Публикация #{shortId(pub.id)} · {pub.name}
        </h1>
        <ShareButton className="ml-auto" title={pub.name} />
      </div>
      <div role="tablist" aria-label="Площадки" className="flex flex-wrap gap-1.5">
        {pub.variants.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={v.id === variant.id}
            onClick={() => {
              setUrlModels({ revision: null });
              setUrlParams({ base: null });
              setActiveId(v.id);
            }}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              v.id === variant.id ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
            )}
          >
            <NetworkIcon network={networkOf(v)} url={v.account?.url} size="xs" decorative className="rounded-full" />
            {v.account?.name ?? networkMeta(networkOf(v)).label}
            <VariantStatusBadge status={v.status} size="sm" iconOnly />
          </button>
        ))}
      </div>
      <MediaPublicationContext.Provider
        value={{
          projectId,
          publicationId: pub.id,
          variantId: variant.id,
          status: variant.status,
          editorHref: routes.publication(projectId, pub.id, variant.id),
          editorLabel: "Перейти в редактор",
          onMutated: async () => {
            await load();
            reloadShell();
          },
          userNames,
          workerNames,
        }}
      >
        <HistoryPanel
          key={variant.id}
          variant={variant}
          account={variant.account}
          mediaById={mediaById}
          userNames={userNames}
          workerNames={workerNames}
          onRestore={EDITABLE.has(variant.status) ? restore : undefined}
          wide
        />
      </MediaPublicationContext.Provider>
    </div>
  );
}
