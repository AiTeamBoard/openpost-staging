import { BarChart3, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatShortDateTime, shortId } from "@/v2/format";
import { routes } from "@/v2/routes";
import { STAT_METRICS, STAT_SOURCE_LABELS, statValue } from "@/v2/stats";
import type { GVariantFull } from "./api";

/** «Статистика» of a published post: the latest measurement, its history and «collect them now». */
export function StatsPanel({ variant, projectId, onCollect }: { variant: GVariantFull; projectId: string; onCollect: () => void }) {
  if (variant.status !== "published") return null;
  const history = [...(variant.stats ?? [])].reverse(); // newest first
  const latest = history[0];
  const shown = latest ? STAT_METRICS.filter((m) => latest[m.key] !== null) : [];
  const columns = STAT_METRICS.filter((m) => history.some((s) => s[m.key] !== null));
  const extra = Object.entries(latest?.extra ?? {});

  return (
    <section aria-label="Статистика" className="space-y-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <BarChart3 className="h-4 w-4" aria-hidden /> Статистика
        </h3>
        {variant.statsTaskId ? (
          <a href={routes.task(projectId, variant.statsTaskId)} className="inline-flex items-center gap-1.5 text-xs text-sky-700 dark:text-sky-300 hover:underline">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Агент собирает · задание #{shortId(variant.statsTaskId)}
          </a>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={onCollect}
            disabled={!variant.externalUrl}
            title={variant.externalUrl ? "Агент откроет пост и снимет цифры, на площадке ничего не изменит" : "Нет ссылки на вышедший пост"}
          >
            Собрать статистику
          </Button>
        )}
      </div>

      {!latest ? (
        <p className="text-xs text-muted-foreground">Замеров ещё нет.</p>
      ) : (
        <>
          {shown.length > 0 && (
            <dl className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {shown.map((m) => (
                <div key={m.key} className="flex flex-col-reverse rounded-md bg-muted/50 px-2 py-1">
                  <dt className="text-[11px] leading-tight text-muted-foreground">{m.label}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{statValue(latest[m.key])}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="text-xs text-muted-foreground">
            Замер {formatShortDateTime(latest.measuredAt)} · {STAT_SOURCE_LABELS[latest.source] ?? latest.source}
            {latest.authorName ? ` · ${latest.authorName}` : ""}
          </p>
          {latest.note && <p className="whitespace-pre-wrap text-xs">{latest.note}</p>}
          {extra.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">Ещё цифры площадки</summary>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3">
                {extra.map(([name, value]) => (
                  <div key={name} className="contents">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          {history.length > 1 && columns.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">История замеров ({history.length})</summary>
              <div className="mt-1 overflow-x-auto">
                <table className="w-full whitespace-nowrap text-right tabular-nums">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="pr-3 text-left font-normal">Когда</th>
                      {columns.map((m) => (
                        <th key={m.key} className="pl-3 font-normal">{m.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((s) => (
                      <tr key={s.id} className="border-t">
                        <td className="pr-3 text-left" title={STAT_SOURCE_LABELS[s.source] ?? s.source}>{formatShortDateTime(s.measuredAt)}</td>
                        {columns.map((m) => (
                          <td key={m.key} className="pl-3">{statValue(s[m.key])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
