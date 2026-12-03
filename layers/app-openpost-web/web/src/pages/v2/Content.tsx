/* 10. Контент: доска, день, неделя, месяц (UI-v2 §10). Route /p/:projectId/content/:view */
import { useLiveRefresh } from "@/lib/live";
import * as React from "react";
import {
  addDays,
  addMonths,
  addWeeks,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  parseISO,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { ru } from "date-fns/locale";
import { ChevronLeft, ChevronRight, Plus, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { FormatBadge, NetworkBadge, NetworkIcon, VariantStatusBadge } from "@/components/v2";
import { formatLabel, normalizeFormat } from "@/v2/formats";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { SCHEDULED_WHERE, VARIANT_STATUS_META, VARIANT_STATUS_ORDER, variantStatusHint } from "@/v2/statuses";
import { VARIANT_STATUSES, type VariantStatus } from "@/v2/types";
import { formatShortDateTime, formatTime } from "@/v2/format";
import { ACCOUNT_FIELDS, errorText, gql, plannedAt, qInt, qStr, snippet, syncQuery, useGql, VARIANT_FIELDS, type GAccount, type GTopic, type GVariant } from "@/v2/g3/api";
import { EmptyBlock, ErrorBlock, FilterBar, FilterSelect, LoadingBlock, Spinner } from "@/v2/g3/ui";

type View = "board" | "day" | "week" | "month";
const VIEWS: Array<{ value: View; label: string }> = [
  { value: "board", label: "Доска" },
  { value: "day", label: "День" },
  { value: "week", label: "Неделя" },
  { value: "month", label: "Месяц" },
];

const LOOKUPS = `query G3ContentLookups($projectId: Int!) {
  accounts(projectId: $projectId) { ${ACCOUNT_FIELDS} }
  topics(projectId: $projectId) { id name color prompt expectedOutput formats }
}`;

const BOARD_PAGE = 100;
const PUBLICATIONS = `query G3Publications($projectId: Int!, $limit: Int, $offset: Int) {
  publications(projectId: $projectId, limit: $limit, offset: $offset) {
    total
    items { id name topicId scheduledAt rollup
      variants { id status content accountId account { id name socialNetwork category } effectiveScheduledAt platformScheduledAt publishMode format publishedAt errorReason } }
  }
}`;

const CALENDAR = `query G3Calendar($projectId: Int!, $from: String!, $to: String!, $accountId: Int, $status: [String!]) {
  calendar(projectId: $projectId, from: $from, to: $to, accountId: $accountId, status: $status) { ${VARIANT_FIELDS} }
}`;

interface BoardVariant {
  id: number;
  status: VariantStatus;
  content: string;
  accountId: number | null;
  account: GAccount | null;
  effectiveScheduledAt: string | null;
  platformScheduledAt: string | null;
  publishMode: string;
  format?: string;
  publishedAt: string | null;
  errorReason: string | null;
}
interface BoardPublication {
  id: number;
  name: string;
  topicId: number | null;
  scheduledAt: string | null;
  rollup: string;
  variants: BoardVariant[];
}

interface Filters {
  account: string;
  topic: string;
  status: string;
}

export default function ContentPage(props: V2ServerProps) {
  const projectId = Number(props.projectId ?? props.params.projectId);
  const initialView = (VIEWS.some((v) => v.value === props.params.view) ? props.params.view : "board") as View;
  const [view, setViewState] = React.useState<View>(initialView);
  const [anchor, setAnchor] = React.useState<Date>(() => {
    const d = qStr(props.query, "date");
    const parsed = d ? parseISO(d) : new Date(props.now);
    return Number.isNaN(parsed.getTime()) ? new Date(props.now) : startOfDay(parsed);
  });
  const [filters, setFilters] = React.useState<Filters>({
    account: qInt(props.query, "account") ? String(qInt(props.query, "account")) : "",
    topic: qStr(props.query, "topic"),
    status: qStr(props.query, "status"),
  });
  const lookups = useGql<{ accounts: GAccount[]; topics: GTopic[] }>(LOOKUPS, { projectId });

  const setView = (v: View) => {
    setViewState(v);
    if (typeof window !== "undefined") window.history.replaceState(window.history.state, "", routes.content(projectId, v) + window.location.search);
  };
  React.useEffect(() => {
    syncQuery({ date: view === "board" ? null : format(anchor, "yyyy-MM-dd"), ...filters });
  }, [view, anchor, filters]);

  const set = (k: keyof Filters) => (v: string) => setFilters((f) => ({ ...f, [k]: v }));

  return (
    <V2Page
      server={props}
      section="content"
      title="Контент"
      headerActions={
        <>
          <Button size="sm" variant="outline" asChild>
            <a href={routes.newTask(projectId)}>
              <Sparkles aria-hidden /> Задание агенту
            </a>
          </Button>
          <Button size="sm" asChild>
            <a href={`/p/${projectId}/publications/new`}>
              <Plus aria-hidden /> Пост
            </a>
          </Button>
        </>
      }
    >
      <FilterBar>
        <div role="tablist" aria-label="Вид" className="mr-2 inline-flex rounded-md border p-0.5">
          {VIEWS.map((v) => (
            <button
              key={v.value}
              role="tab"
              aria-selected={view === v.value}
              onClick={() => setView(v.value)}
              className={cn("h-8 rounded px-3 text-sm", view === v.value ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
            >
              {v.label}
            </button>
          ))}
        </div>
        <FilterSelect
          label="Площадка"
          value={filters.account}
          onChange={set("account")}
          options={(lookups.data?.accounts ?? []).map((a) => ({ value: String(a.id), label: a.name }))}
        />
        {view === "board" && (
          <FilterSelect label="Тема" value={filters.topic} onChange={set("topic")} options={(lookups.data?.topics ?? []).map((t) => ({ value: String(t.id), label: t.name }))} />
        )}
        <FilterSelect label="Статус" value={filters.status} onChange={set("status")} options={VARIANT_STATUSES.map((s) => ({ value: s, label: VARIANT_STATUS_META[s].label }))} />
      </FilterBar>
      {lookups.error && <ErrorBlock message={lookups.error} onRetry={lookups.reload} className="mb-3" />}
      {view === "board" ? (
        <Board projectId={projectId} filters={filters} topics={lookups.data?.topics ?? []} />
      ) : (
        <CalendarView projectId={projectId} view={view} anchor={anchor} onAnchor={setAnchor} filters={filters} now={props.now} onOpenDay={(d) => { setAnchor(d); setView("day"); }} />
      )}
    </V2Page>
  );
}

// ---- board --------------------------------------------------------------------------------

type ColumnKey = "draft" | "generating" | "review" | "revise" | "approved" | "scheduled" | "published" | "failed" | "closed";
const COLUMNS: Array<{ key: ColumnKey; label: string; status: VariantStatus; optional?: boolean }> = [
  { key: "draft", label: "Черновики", status: "draft", optional: true },
  { key: "generating", label: "Генерация", status: "generating" },
  { key: "review", label: "На согласовании", status: "pending_review" },
  { key: "revise", label: "На доработке", status: "changes_requested" },
  { key: "approved", label: "Утверждено", status: "approved" },
  { key: "scheduled", label: "Запланировано", status: "scheduled" },
  { key: "published", label: "Опубликовано", status: "published" },
  { key: "failed", label: "Ошибка", status: "failed" },
  { key: "closed", label: "Снято", status: "rejected", optional: true },
];
const STATUS_COLUMN: Record<VariantStatus, ColumnKey> = {
  draft: "draft",
  generating: "generating",
  pending_review: "review",
  changes_requested: "revise",
  approved: "approved",
  publishing: "approved",
  scheduled: "scheduled",
  published: "published",
  failed: "failed",
  rejected: "closed",
  cancelled: "closed",
};

/** UI-v2 §10: a publication sits in the column of its most lagging live variant. */
function columnOf(p: BoardPublication): ColumnKey {
  const live = p.variants.filter((v) => v.status !== "rejected" && v.status !== "cancelled");
  if (!live.length) return p.variants.length ? "closed" : "draft";
  const lagging = live.reduce((a, b) => (VARIANT_STATUS_ORDER[b.status] < VARIANT_STATUS_ORDER[a.status] ? b : a));
  return STATUS_COLUMN[lagging.status];
}

function Board({ projectId, filters, topics }: { projectId: number; filters: Filters; topics: GTopic[] }) {
  const [items, setItems] = React.useState<BoardPublication[] | null>(null);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  const silentRef = React.useRef(false);
  const loadedRef = React.useRef(0);
  loadedRef.current = items?.length ?? 0;
  useLiveRefresh(() => {
    silentRef.current = true;
    setTick((t) => t + 1);
  });

  React.useEffect(() => {
    let alive = true;
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) setItems(null);
    const limit = silent ? Math.max(BOARD_PAGE, loadedRef.current) : BOARD_PAGE;
    gql<{ publications: { items: BoardPublication[]; total: number } }>(PUBLICATIONS, { projectId, limit, offset: 0 })
      .then((r) => {
        if (!alive) return;
        setItems(r.publications.items);
        setTotal(r.publications.total);
        setError(null);
      })
      .catch((e) => alive && !silent && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [projectId, tick]);

  const more = async () => {
    setLoadingMore(true);
    try {
      const r = await gql<{ publications: { items: BoardPublication[]; total: number } }>(PUBLICATIONS, { projectId, limit: BOARD_PAGE, offset: items?.length ?? 0 });
      setItems((prev) => [...(prev ?? []), ...r.publications.items.filter((p) => !(prev ?? []).some((x) => x.id === p.id))]);
      setTotal(r.publications.total);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoadingMore(false);
    }
  };

  if (error && !items) return <ErrorBlock message={error} onRetry={() => setTick((t) => t + 1)} />;
  if (!items) return <LoadingBlock rows={4} />;
  if (!items.length) {
    return (
      <EmptyBlock title="Публикаций пока нет">
        <p>Дайте задание агенту или создайте пост вручную.</p>
      </EmptyBlock>
    );
  }

  const accountId = filters.account ? Number(filters.account) : null;
  const topicId = filters.topic ? Number(filters.topic) : null;
  const filtered = items.filter(
    (p) =>
      (topicId == null || p.topicId === topicId) &&
      (accountId == null || p.variants.some((v) => v.accountId === accountId)) &&
      (!filters.status || p.variants.some((v) => v.status === filters.status)),
  );
  const byColumn = new Map<ColumnKey, BoardPublication[]>();
  for (const p of filtered) {
    const k = columnOf(p);
    byColumn.set(k, [...(byColumn.get(k) ?? []), p]);
  }
  const topicById = new Map(topics.map((t) => [t.id, t]));

  return (
    <>
      {error && <ErrorBlock message={error} className="mb-3" />}
      <div className="flex gap-3 overflow-x-auto pb-2">
        {COLUMNS.filter((c) => !c.optional || byColumn.get(c.key)?.length).map((c) => {
          const list = byColumn.get(c.key) ?? [];
          return (
            <section key={c.key} className="flex w-72 shrink-0 flex-col rounded-xl border bg-muted/40" aria-label={c.label}>
              <header className="flex items-center gap-2 px-3 py-2">
                <VariantStatusBadge status={c.status} size="sm" iconOnly />
                <span className="text-sm font-medium">{c.label}</span>
                <span className="text-xs text-muted-foreground">{list.length}</span>
              </header>
              <div className="flex min-h-24 flex-col gap-2 px-2 pb-2">
                {list.length === 0 && <p className="py-4 text-center text-xs text-muted-foreground">Пусто</p>}
                {list.map((p) => (
                  <PublicationCard key={p.id} p={p} projectId={projectId} topic={p.topicId != null ? topicById.get(p.topicId) : undefined} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
      {items.length < total && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <Button variant="outline" size="sm" onClick={more} disabled={loadingMore}>
            {loadingMore && <Spinner />} Показать ещё
          </Button>
          <span className="text-muted-foreground">
            загружено {items.length} из {total}
          </span>
        </div>
      )}
    </>
  );
}

function PublicationCard({ p, projectId, topic }: { p: BoardPublication; projectId: number; topic?: GTopic }) {
  const text = snippet(p.variants.find((v) => v.content)?.content, 120);
  const when = p.variants.map((v) => v.publishedAt ?? plannedAt(v)).filter(Boolean).sort()[0] ?? p.scheduledAt;
  const error = p.variants.find((v) => v.status === "failed" && v.errorReason)?.errorReason;
  return (
    <a href={routes.publication(projectId, p.id)} className="block rounded-lg border bg-card p-2.5 text-sm shadow-sm hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex items-start gap-2">
        <span className="line-clamp-2 min-w-0 flex-1 font-medium">{p.name}</span>
        <span className="text-xs text-muted-foreground">#{p.id}</span>
      </div>
      {topic && (
        <span className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
          <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: topic.color || "#94a3b8" }} />
          {topic.name}
        </span>
      )}
      {text && <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{text}</p>}
      {error && <p className="mt-1 line-clamp-2 text-xs text-red-700 dark:text-red-300">⚠ {error}</p>}
      <div className="mt-2 flex flex-wrap gap-1">
        {p.variants.map((v) =>
          v.account ? (
            <NetworkBadge
              key={v.id}
              network={v.account.socialNetwork}
              label={v.format && v.format !== "post" ? `${v.account.name} · ${formatLabel(v.account.socialNetwork, normalizeFormat(v.format))}` : v.account.name}
              status={v.status}
              size="sm"
            />
          ) : (
            <VariantStatusBadge key={v.id} status={v.status} size="sm" />
          ),
        )}
      </div>
      {when && <p className="mt-1.5 text-xs text-muted-foreground">{formatShortDateTime(when)}</p>}
    </a>
  );
}

// ---- calendar -----------------------------------------------------------------------------

function rangeOf(view: Exclude<View, "board">, anchor: Date): { from: Date; to: Date } {
  if (view === "day") return { from: startOfDay(anchor), to: addDays(startOfDay(anchor), 1) };
  if (view === "week") {
    const from = startOfWeek(anchor, { weekStartsOn: 1 });
    return { from, to: addDays(from, 7) };
  }
  const from = startOfWeek(startOfMonth(anchor), { weekStartsOn: 1 });
  return { from, to: addDays(endOfWeek(endOfMonth(anchor), { weekStartsOn: 1 }), 1) };
}

/** Scheduled variants sit at platformScheduledAt (the time they are queued for). */
function whenOf(v: GVariant): string | null {
  return v.publishedAt ?? plannedAt(v);
}

function CalendarView({
  projectId,
  view,
  anchor,
  onAnchor,
  filters,
  now,
  onOpenDay,
}: {
  projectId: number;
  view: Exclude<View, "board">;
  anchor: Date;
  onAnchor: (d: Date) => void;
  filters: Filters;
  now: string;
  onOpenDay: (d: Date) => void;
}) {
  const { from, to } = rangeOf(view, anchor);
  const vars = {
    projectId,
    from: from.toISOString(),
    to: to.toISOString(),
    accountId: filters.account ? Number(filters.account) : null,
    status: filters.status ? [filters.status] : null,
  };
  const state = useGql<{ calendar: GVariant[] }>(CALENDAR, vars);
  const step = (dir: 1 | -1) => onAnchor(view === "day" ? addDays(anchor, dir) : view === "week" ? addWeeks(anchor, dir) : addMonths(anchor, dir));
  const byDay = React.useMemo(() => {
    const m = new Map<string, GVariant[]>();
    for (const v of state.data?.calendar ?? []) {
      const w = whenOf(v);
      if (!w) continue;
      const k = format(new Date(w), "yyyy-MM-dd");
      m.set(k, [...(m.get(k) ?? []), v]);
    }
    for (const list of m.values()) list.sort((a, b) => (whenOf(a) ?? "").localeCompare(whenOf(b) ?? ""));
    return m;
  }, [state.data]);

  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const today = new Date(now);
  // Dates depend on the browser timezone: render the calendar only on the client (no SSR mismatch).
  if (!mounted) return <LoadingBlock rows={5} />;
  const caption =
    view === "day"
      ? format(anchor, "EEEE, d MMMM yyyy", { locale: ru })
      : view === "week"
        ? `${format(from, "d MMM", { locale: ru })} — ${format(addDays(to, -1), "d MMM yyyy", { locale: ru })}`
        : format(anchor, "LLLL yyyy", { locale: ru });

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <div className="min-w-0 flex-1">
        <div className="mb-3 flex items-center gap-2">
          <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Назад" onClick={() => step(-1)}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button size="sm" variant="outline" onClick={() => onAnchor(startOfDay(new Date()))}>
            Сегодня
          </Button>
          <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Вперёд" onClick={() => step(1)}>
            <ChevronRight aria-hidden />
          </Button>
          <h2 className="ml-2 text-base font-semibold first-letter:uppercase">{caption}</h2>
          {state.loading && state.data && <Spinner className="ml-2 text-muted-foreground" />}
        </div>
        {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
        {!state.data && !state.error ? (
          <LoadingBlock rows={5} />
        ) : view === "month" ? (
          <MonthGrid from={from} to={to} anchor={anchor} today={today} byDay={byDay} projectId={projectId} onOpenDay={onOpenDay} />
        ) : view === "week" ? (
          <WeekGrid from={from} today={today} byDay={byDay} projectId={projectId} onOpenDay={onOpenDay} />
        ) : (
          <DayList day={anchor} list={byDay.get(format(anchor, "yyyy-MM-dd")) ?? []} projectId={projectId} />
        )}
      </div>
      <aside className="shrink-0 lg:w-72">
        <div className="rounded-xl border bg-card">
          <Calendar
            mode="single"
            locale={ru}
            weekStartsOn={1}
            selected={anchor}
            month={anchor}
            onMonthChange={(m) => onAnchor(startOfMonth(m))}
            onSelect={(d) => d && onAnchor(startOfDay(d))}
          />
        </div>
      </aside>
    </div>
  );
}

function VariantChip({ v, projectId, compact }: { v: GVariant; projectId: number; compact?: boolean }) {
  const w = whenOf(v);
  return (
    <a
      href={routes.publication(projectId, v.publicationId, v.id)}
      title={`${v.publication.name}${v.account ? ` · ${v.account.name}` : ""}: ${
        v.status === "scheduled" ? variantStatusHint(v.status, v.publishMode) : (VARIANT_STATUS_META[v.status]?.label ?? v.status)
      }`}
      className={cn(
        "block rounded-md border bg-card text-xs shadow-sm hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        compact ? "px-1.5 py-1" : "p-2",
        v.status === "failed" && "border-red-200 dark:border-red-800 bg-red-50/60 dark:bg-red-950/40",
        v.status === "scheduled" && "border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/40",
      )}
    >
      <span className="flex items-center gap-1">
        {v.account && <NetworkIcon network={v.account.socialNetwork} size="xs" decorative />}
        {v.account && <FormatBadge network={v.account.socialNetwork} format={v.format} size="xs" iconOnly />}
        <VariantStatusBadge status={v.status} publishMode={v.publishMode} size="sm" iconOnly />
        <span className="text-muted-foreground">{formatTime(w)}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{v.publication.name}</span>
      </span>
      {v.status === "scheduled" && (
        <span className="mt-0.5 block truncate text-[11px] font-medium text-blue-700 dark:text-blue-300">
          запланировано{!compact && (v.publishMode === "agent" || v.publishMode === "openpost") ? ` ${SCHEDULED_WHERE[v.publishMode]}` : ""}
        </span>
      )}
      {!compact && v.content && <span className="mt-1 line-clamp-2 block text-muted-foreground">{snippet(v.content, 120)}</span>}
    </a>
  );
}

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function MonthGrid({
  from,
  to,
  anchor,
  today,
  byDay,
  projectId,
  onOpenDay,
}: {
  from: Date;
  to: Date;
  anchor: Date;
  today: Date;
  byDay: Map<string, GVariant[]>;
  projectId: number;
  onOpenDay: (d: Date) => void;
}) {
  const days: Date[] = [];
  for (let d = from; d < to; d = addDays(d, 1)) days.push(d);
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[720px] grid-cols-7 overflow-hidden rounded-xl border bg-border gap-px">
        {WEEKDAYS.map((w) => (
          <div key={w} className="bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
            {w}
          </div>
        ))}
        {days.map((d) => {
          const list = byDay.get(format(d, "yyyy-MM-dd")) ?? [];
          return (
            <div key={d.toISOString()} className={cn("min-h-28 bg-card p-1", !isSameMonth(d, anchor) && "bg-muted/40")}>
              <button
                type="button"
                onClick={() => onOpenDay(d)}
                className={cn(
                  "mb-1 flex h-6 w-6 items-center justify-center rounded-full text-xs hover:bg-muted",
                  isSameDay(d, today) && "bg-primary text-primary-foreground hover:bg-primary",
                  !isSameMonth(d, anchor) && "text-muted-foreground",
                )}
                aria-label={format(d, "d MMMM", { locale: ru })}
              >
                {format(d, "d")}
              </button>
              <div className="space-y-1">
                {list.slice(0, 3).map((v) => (
                  <VariantChip key={v.id} v={v} projectId={projectId} compact />
                ))}
                {list.length > 3 && (
                  <button type="button" className="px-1 text-xs text-sky-700 dark:text-sky-300 hover:underline" onClick={() => onOpenDay(d)}>
                    ещё {list.length - 3}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekGrid({
  from,
  today,
  byDay,
  projectId,
  onOpenDay,
}: {
  from: Date;
  today: Date;
  byDay: Map<string, GVariant[]>;
  projectId: number;
  onOpenDay: (d: Date) => void;
}) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[840px] grid-cols-7 gap-2">
        {days.map((d) => {
          const list = byDay.get(format(d, "yyyy-MM-dd")) ?? [];
          return (
            <section key={d.toISOString()} className="flex min-h-64 flex-col rounded-xl border bg-muted/30">
              <button
                type="button"
                onClick={() => onOpenDay(d)}
                className={cn("border-b px-2 py-1.5 text-left text-xs font-medium hover:bg-muted", isSameDay(d, today) && "text-primary")}
              >
                {format(d, "EEEEEE, d MMM", { locale: ru })}
              </button>
              <div className="flex flex-col gap-1.5 p-1.5">
                {list.length === 0 && <span className="py-2 text-center text-xs text-muted-foreground">—</span>}
                {list.map((v) => (
                  <VariantChip key={v.id} v={v} projectId={projectId} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function DayList({ day, list, projectId }: { day: Date; list: GVariant[]; projectId: number }) {
  if (!list.length) return <EmptyBlock title={`На ${format(day, "d MMMM", { locale: ru })} ничего не запланировано`} />;
  return (
    <ol className="space-y-2">
      {list.map((v) => (
        <li key={v.id} className="flex gap-3">
          <span className="w-12 shrink-0 pt-2 text-right text-sm font-medium tabular-nums">{formatTime(whenOf(v))}</span>
          <div className="min-w-0 flex-1">
            <VariantChip v={v} projectId={projectId} />
          </div>
        </li>
      ))}
    </ol>
  );
}
