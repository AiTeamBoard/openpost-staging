/* 11. Публикации — реестр результатов «публикация × площадка» (UI-v2 §11). Route /p/:projectId/published */
import { urlId, useUrlEntity } from "@/v2/url";
import * as React from "react";
import { AlertTriangle, Download, ExternalLink, Hand } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NetworkBadge, VariantStatusBadge } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { VARIANT_STATUS_META } from "@/v2/statuses";
import { formatShortDateTime } from "@/v2/format";
import type { VariantStatus } from "@/v2/types";
import { ACCOUNT_FIELDS, errorText, gql, plannedAt, qInt, qStr, syncQuery, useGql, VARIANT_FIELDS, WORKER_FIELDS, type GAccount, type GVariant, type GWorker } from "@/v2/g3/api";
import { FailureActions } from "@/v2/g3/FailureActions";
import { EmptyBlock, ErrorBlock, FilterBar, FilterSelect, LoadingBlock, Pager, Spinner } from "@/v2/g3/ui";

const PAGE = 50;

const LOOKUPS = `query G3RegistryLookups($projectId: Int!) { accounts(projectId: $projectId) { ${ACCOUNT_FIELDS} } workers { ${WORKER_FIELDS} } }`;
const VARIANTS = `query G3Registry($filter: VariantFilterInput) { variants(filter: $filter) { total items { ${VARIANT_FIELDS} } } }`;

/** Registry presets: what «результат» means here (post-approval statuses). */
const STATUS_PRESETS: Record<string, { label: string; status?: VariantStatus[]; needsHuman?: boolean }> = {
  results: { label: "Все результаты", status: ["approved", "publishing", "scheduled", "published", "failed"] },
  published: { label: "Опубликовано", status: ["published"] },
  failed: { label: "Ошибка", status: ["failed"] },
  needs_human: { label: "Требует помощи", needsHuman: true },
  publishing: { label: "Публикуется", status: ["publishing"] },
  scheduled: { label: "Запланировано", status: ["scheduled"] },
  approved: { label: "Ждёт публикации", status: ["approved"] },
  cancelled: { label: "Отменено", status: ["cancelled"] },
  all: { label: "Все варианты" },
};

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function PublishedPage(props: V2ServerProps) {
  const projectId = Number(props.projectId ?? props.params.projectId);
  const [preset, setPreset] = React.useState(STATUS_PRESETS[qStr(props.query, "status")] ? qStr(props.query, "status") : "results");
  const [account, setAccount] = React.useState(qInt(props.query, "account") ? String(qInt(props.query, "account")) : "");
  const [offset, setOffset] = React.useState(0);
  const [shot, setShot] = React.useState<GVariant | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState<string | null>(null);

  const lookups = useGql<{ accounts: GAccount[]; workers: GWorker[] }>(LOOKUPS, { projectId });
  const filter = React.useMemo(() => {
    const p = STATUS_PRESETS[preset];
    return {
      projectId,
      ...(p.status ? { status: p.status } : {}),
      ...(p.needsHuman ? { needsHuman: true } : {}),
      ...(account ? { accountId: Number(account) } : {}),
    };
  }, [projectId, preset, account]);
  const state = useGql<{ variants: { items: GVariant[]; total: number } }>(VARIANTS, { filter: { ...filter, limit: PAGE, offset } });

  React.useEffect(() => syncQuery({ status: preset === "results" ? null : preset, account, shot: urlId("shot") }), [preset, account]);

  useUrlEntity<GVariant>("shot", state.data?.variants.items, shot?.id ?? null, setShot, async (id) =>
    (await gql<{ variant: GVariant }>(`query G3PublishedShot($id: Int!) { variant(id: $id) { ${VARIANT_FIELDS} } }`, { id })).variant,
  );

  const replace = (v: GVariant) =>
    state.setData((d) => (d ? { variants: { ...d.variants, items: d.variants.items.map((x) => (x.id === v.id ? v : x)) } } : d));

  const exportCsv = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const r = await gql<{ variants: { items: GVariant[] } }>(VARIANTS, { filter: { ...filter, limit: 500, offset: 0 } });
      const header = ["Публикация", "ID публикации", "Площадка", "Сеть", "Статус", "Дата и время", "Ссылка", "Скриншот", "Причина", "Требует помощи"];
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const rows = r.variants.items.map((v) => [
        v.publication.name,
        v.publicationId,
        v.account?.name ?? "",
        v.account?.socialNetwork ?? "",
        VARIANT_STATUS_META[v.status]?.label ?? v.status,
        v.publishedAt ? formatShortDateTime(v.publishedAt) : plannedAt(v) ? `план: ${formatShortDateTime(plannedAt(v))}` : "",
        v.externalUrl ?? "",
        v.screenshotUrl ? origin + v.screenshotUrl : "",
        v.errorReason ?? "",
        v.needsHuman ? "да" : "",
      ]);
      const csv = "﻿" + [header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `publications-${projectId}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setExportError(errorText(e));
    } finally {
      setExporting(false);
    }
  };

  const data = state.data?.variants;
  return (
    <V2Page
      server={props}
      section="published"
      title="Публикации"
      headerActions={
        <Button size="sm" variant="outline" onClick={exportCsv} disabled={exporting || !data?.total} title="До 500 строк с текущими фильтрами">
          {exporting ? <Spinner /> : <Download aria-hidden />} CSV
        </Button>
      }
    >
      <FilterBar>
        <FilterSelect
          label="Статус"
          value={preset}
          allLabel={null}
          onChange={(v) => {
            setPreset(v);
            setOffset(0);
          }}
          options={Object.entries(STATUS_PRESETS).map(([value, p]) => ({ value, label: p.label }))}
        />
        <FilterSelect
          label="Площадка"
          value={account}
          onChange={(v) => {
            setAccount(v);
            setOffset(0);
          }}
          options={(lookups.data?.accounts ?? []).map((a) => ({ value: String(a.id), label: a.name }))}
        />
        {state.loading && data && <Spinner className="mb-2.5 text-muted-foreground" />}
      </FilterBar>
      {exportError && <ErrorBlock message={exportError} className="mb-3" />}
      {lookups.error && <ErrorBlock message={lookups.error} onRetry={lookups.reload} className="mb-3" />}
      {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
      {!data ? (
        !state.error && <LoadingBlock rows={8} />
      ) : data.total === 0 ? (
        <EmptyBlock title="Ничего не найдено">
          <p>Здесь появятся опубликованные посты и ошибки публикации.</p>
        </EmptyBlock>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Публикация</TableHead>
                  <TableHead>Площадка</TableHead>
                  <TableHead>Статус</TableHead>
                  <TableHead>Дата и время</TableHead>
                  <TableHead>Ссылка</TableHead>
                  <TableHead>Скриншот</TableHead>
                  <TableHead>Причина</TableHead>
                  <TableHead>Действия</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((v) => (
                  <TableRow key={v.id} className={v.needsHuman || v.status === "failed" ? "bg-red-50/40 dark:bg-red-950/40" : undefined}>
                    <TableCell className="max-w-56">
                      <a href={routes.publication(projectId, v.publicationId, v.id)} className="line-clamp-2 font-medium hover:underline">
                        {v.publication.name}
                      </a>
                      <span className="text-xs text-muted-foreground">#{v.publicationId}</span>
                    </TableCell>
                    <TableCell>{v.account ? <NetworkBadge network={v.account.socialNetwork} label={v.account.name} size="sm" /> : "—"}</TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <VariantStatusBadge status={v.status} publishMode={v.publishMode} size="sm" />
                        {v.needsHuman && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 dark:text-red-300">
                            <Hand className="h-3 w-3" aria-hidden /> нужен человек
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm">
                      {v.publishedAt ? (
                        formatShortDateTime(v.publishedAt)
                      ) : v.status === "scheduled" && v.platformScheduledAt ? (
                        <span className="text-blue-800 dark:text-blue-200" title={v.publishMode === "openpost" ? "В очереди OpenPost" : "Запланировано на площадке"}>
                          <span className="mr-1 rounded bg-blue-50 dark:bg-blue-950/40 px-1 text-[11px] font-medium text-blue-700 dark:text-blue-300 ring-1 ring-blue-200 dark:ring-blue-800">план</span>
                          {formatShortDateTime(v.platformScheduledAt)}
                        </span>
                      ) : v.effectiveScheduledAt ? (
                        <span className="text-muted-foreground" title="Запланировано">
                          план: {formatShortDateTime(v.effectiveScheduledAt)}
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      {v.externalUrl ? (
                        <a href={v.externalUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline" title={v.externalUrl}>
                          Открыть <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                        </a>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      {v.screenshotUrl ? (
                        <button type="button" onClick={() => setShot(v)} className="block h-12 w-16 overflow-hidden rounded border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Открыть скриншот">
                          <img src={v.screenshotUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                        </button>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="max-w-64 text-sm">
                      {v.errorReason ? (
                        <span className="inline-flex gap-1 text-red-800 dark:text-red-200">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                          <span className="line-clamp-3" title={v.errorReason}>
                            {v.errorReason}
                          </span>
                        </span>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <FailureActions variant={v} projectId={projectId} workers={lookups.data?.workers ?? []} onChanged={replace} size="xs" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pager total={data.total} limit={PAGE} offset={offset} onChange={setOffset} />
        </>
      )}
      <Dialog open={!!shot} onOpenChange={(o) => !o && setShot(null)}>
        <DialogContent className="max-h-[95vh] max-w-[95vw] overflow-auto p-2 sm:max-w-5xl">
          <DialogTitle className="px-2 pt-1 text-sm">
            {shot ? `${shot.publication.name}${shot.account ? ` · ${shot.account.name}` : ""}` : "Скриншот"}
          </DialogTitle>
          {shot?.screenshotUrl && <img src={shot.screenshotUrl} alt="Скриншот публикации" className="mx-auto h-auto max-w-full" />}
        </DialogContent>
      </Dialog>
    </V2Page>
  );
}
