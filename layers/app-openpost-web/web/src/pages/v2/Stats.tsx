/* «Статистика»: опубликованные посты рядом — какие сработали лучше и хуже. Route /project/:projectId/stats */
import * as React from "react";
import { ExternalLink } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NetworkBadge } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { cn } from "@/lib/utils";
import { formatShortDateTime } from "@/v2/format";
import type { SocialNetwork } from "@/v2/types";
import { qStr, syncQuery, useGql } from "@/v2/g3/api";
import { EmptyBlock, ErrorBlock, FilterBar, FilterSelect, LoadingBlock } from "@/v2/g3/ui";
import { compareRows, defaultAge, MIN_GROUP, sortRows, STATS_AGES, verdictOf, type StatsAge, type StatsOrder } from "@/v2/statsCompare";

const POINT = "{ day reach engagement }";
const QUERY = `query G3Stats($projectId: ID!) {
  project(id: $projectId) { statsSchedule { enabled time } }
  statsBoard(projectId: $projectId) {
    variantId publicationId title accountId accountName socialNetwork url publishedAt ageDays
    now ${POINT} day1 ${POINT} day7 ${POINT} day30 ${POINT} day90 ${POINT}
  }
}`;

type Point = { day: number; reach: number | null; engagement: number | null };
type Row = {
  variantId: string;
  publicationId: string;
  title: string;
  accountId: string | null;
  accountName: string | null;
  socialNetwork: SocialNetwork | null;
  url: string | null;
  publishedAt: string;
  ageDays: number;
} & Record<StatsAge, Point | null>;

const ORDERS: Array<{ value: StatsOrder; label: string }> = [
  { value: "best", label: "Сначала лучшие" },
  { value: "worst", label: "Сначала худшие" },
  { value: "new", label: "Сначала новые" },
];

const VERDICTS = {
  better: { label: "лучше обычного", className: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" },
  usual: { label: "как обычно", className: "bg-muted text-muted-foreground" },
  worse: { label: "хуже обычного", className: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" },
};

const number = (value: number | null | undefined) => (value == null ? "—" : value.toLocaleString("ru-RU"));

export default function StatsPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const [account, setAccount] = React.useState(qStr(props.query, "account"));
  const [chosenAge, setAge] = React.useState(STATS_AGES.find((a) => a.value === qStr(props.query, "age"))?.value ?? null);
  const [order, setOrder] = React.useState<StatsOrder>(ORDERS.find((o) => o.value === qStr(props.query, "order"))?.value ?? "best");
  const state = useGql<{ project: { statsSchedule: { enabled: boolean; time: string } }; statsBoard: Row[] }>(QUERY, { projectId });

  React.useEffect(() => syncQuery({ account, age: chosenAge, order: order === "best" ? null : order }), [account, chosenAge, order]);

  const all = state.data?.statsBoard;
  const age = chosenAge ?? defaultAge(all ?? []);
  // the usual result of a platform comes from all its posts, whatever is filtered
  const rows = React.useMemo(() => sortRows(compareRows(all ?? [], age).filter((r) => !account || r.accountId === account), order), [all, age, account, order]);
  const accounts = [...new Map((all ?? []).flatMap((r) => (r.accountId ? [[r.accountId, r.accountName ?? r.accountId] as const] : []))).entries()];
  const schedule = state.data?.project.statsSchedule;
  const chosen = (key: StatsAge) => (key === age ? "bg-muted/60 font-semibold" : undefined);

  return (
    <V2Page server={props} section="stats" title="Статистика">
      <FilterBar>
        <FilterSelect label="Площадка" value={account} onChange={setAccount} options={accounts.map(([value, label]) => ({ value, label }))} />
        <FilterSelect label="Сравнивать за" value={age} onChange={(v) => setAge(v as StatsAge)} options={STATS_AGES} allLabel={null} />
        <FilterSelect label="Порядок" value={order} onChange={(v) => setOrder(v as StatsOrder)} options={ORDERS} allLabel={null} />
      </FilterBar>
      <div className="mb-3 space-y-1 text-sm text-muted-foreground">
        <p>
          Просмотры поста (где площадка их не показывает — охват) против обычного результата той же площадки за такой же срок. Для
          сравнения нужно не меньше {MIN_GROUP} постов с цифрами.
          {age === "now" && " «Сейчас» сравнивает посты разного возраста: у старых было больше времени."}
        </p>
        {schedule && (
          <p>
            {schedule.enabled
              ? `Сбор по расписанию в ${schedule.time}: первую неделю после выхода каждый день, потом на 30-й и 90-й день.`
              : "Сбор по расписанию выключен. "}
            {!schedule.enabled && (
              <a href={routes.settings(projectId)} className="text-primary hover:underline">
                Включить в настройках проекта
              </a>
            )}
          </p>
        )}
      </div>
      {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
      {!all ? (
        !state.error && <LoadingBlock rows={8} />
      ) : rows.length === 0 ? (
        <EmptyBlock title="Сравнивать пока нечего">
          <p>Здесь появятся опубликованные посты и их цифры.</p>
        </EmptyBlock>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Пост</TableHead>
                <TableHead>Площадка</TableHead>
                <TableHead>Результат</TableHead>
                {STATS_AGES.map((a) => (
                  <TableHead key={a.value} className={cn("text-right", chosen(a.value))}>
                    {a.label}
                  </TableHead>
                ))}
                <TableHead className="text-right" title="Лайки, комментарии, репосты и сохранения за выбранный срок">
                  Реакции
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const verdict = verdictOf(r.ratio);
                return (
                  <TableRow key={r.variantId}>
                    <TableCell className="min-w-48 max-w-72">
                      <a href={routes.publication(projectId, r.publicationId, r.variantId)} className="line-clamp-2 font-medium hover:underline">
                        {r.title}
                      </a>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {formatShortDateTime(r.publishedAt)}
                        {r.url && (
                          <a href={r.url} target="_blank" rel="noreferrer" aria-label="Открыть пост на площадке" className="hover:text-foreground">
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                          </a>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {r.socialNetwork && <NetworkBadge network={r.socialNetwork} />}
                      <div className="text-xs text-muted-foreground">{r.accountName}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {verdict ? (
                        <span className={cn("inline-block rounded-full px-2 py-0.5 text-xs font-medium", VERDICTS[verdict].className)}>
                          ×{r.ratio!.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} {VERDICTS[verdict].label}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">{r.value === null ? "нет цифр" : "мало постов"}</span>
                      )}
                    </TableCell>
                    {STATS_AGES.map((a) => (
                      <TableCell key={a.value} className={cn("text-right tabular-nums", chosen(a.value))}>
                        {number(r[a.value]?.reach)}
                      </TableCell>
                    ))}
                    <TableCell className="text-right tabular-nums">{number(r[age]?.engagement)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </V2Page>
  );
}
