import * as React from "react";
import { addDays, isValid, parseISO } from "date-fns";
import { AlertTriangle, ArrowDown, ArrowDownUp, ArrowUp, Ban, LayoutGrid, List, Plus, RotateCcw, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ShareButton, TaskStatusBadge, TaskTypeBadge, useMediaViewer } from "@/components/v2";
import { navigate } from "@/lib/navigation";
import { V2Page, useV2Shell, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { TASK_STATUS_META, TASK_TYPE_META } from "@/v2/statuses";
import { SOCIAL_NETWORKS, TASK_STATUSES, TASK_TYPES, type TaskStatus } from "@/v2/types";
import { formatShortDateTime, shortId } from "@/v2/format";
import { networkMeta } from "@/v2/networks";
import { ACCOUNT_FIELDS, errorText, gql, qId, qStr, syncQuery, TASK_FIELDS, useGql, WORKER_FIELDS, type GAccount, type GTask, type GWorker } from "@/v2/g3/api";
import { EmptyBlock, ErrorBlock, FilterBar, FilterSelect, LoadingBlock, Pager, SOURCE_LABELS, Spinner } from "@/v2/g3/ui";
import {
  AccountIcons, isLeaseStale, REASSIGN_TASK, retryTask, canRetryTask, SourceBadge,
  TaskCloseDialog, taskAge, taskHref, useAccountsMap, WorkerLabel,
} from "@/v2/g3/tasks";
import { UnsentEdits } from "@/v2/g3/UnsentEdits";
import { TaskProgressLine, useNow } from "@/v2/g3/TaskProgress";

const PAGE = 30;
const BOARD_PAGE = 10;
const ACTIVE_STATUSES: TaskStatus[] = ["pending", "claimed"];
const STATUS_OPTIONS = [
  { value: "open", label: "Активные" },
  { value: "stuck", label: "Требуют внимания" },
  ...TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_META[s].label })),
];
const TYPE_OPTIONS = TASK_TYPES.map((t) => ({ value: t, label: TASK_TYPE_META[t].label }));
const SOURCE_OPTIONS = Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label }));
const PERIOD_OPTIONS = [
  { value: "recent", label: "Последние 3 дня" },
  { value: "month", label: "Последние 30 дней" },
  { value: "all", label: "Всё время" },
  { value: "range", label: "Диапазон дат" },
];
const SORT_OPTIONS = [
  { value: "runAt", label: "Запуск" },
  { value: "title", label: "Задание" },
  { value: "status", label: "Статус" },
];

const LOOKUPS = `query G3TaskLookups($projectId: ID!) { accounts(projectId: $projectId) { ${ACCOUNT_FIELDS} } workers { ${WORKER_FIELDS} } }`;
const TASKS = `query G3Tasks($filter: TaskFilterInput) { tasks(filter: $filter) { total items { ${TASK_FIELDS} thumbnailUrl } } }`;

const DEFAULT_FILTER = { type: "", status: "", worker: "", source: "", platform: "", period: "recent", from: "", to: "" };
type Filter = typeof DEFAULT_FILTER;
type View = "list" | "board";
type Sort = { field: string; direction: "asc" | "desc" };
type ListedTask = GTask & { thumbnailUrl: string | null };
type TaskQuery = Record<string, unknown>;

function validOption(options: { value: string }[], value: string) {
  return options.some((option) => option.value === value) ? value : "";
}

function readDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parseISO(value)) ? value : "";
}

export default function TasksPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  return (
    <V2Page server={props} section="tasks" title="Задания" headerActions={
      <>
        <ShareButton title="Задания" />
        <Button size="sm" asChild><a href={routes.newTask(projectId)}><Plus aria-hidden /> Задание</a></Button>
      </>
    }>
      <TasksContent key={projectId} projectId={projectId} query={props.query} />
    </V2Page>
  );
}

function TasksContent({ projectId, query }: { projectId: string; query: V2ServerProps["query"] }) {
  const [view, setView] = React.useState<View>(qStr(query, "view") === "board" ? "board" : "list");
  const [filter, setFilter] = React.useState<Filter>(() => ({
    type: validOption(TYPE_OPTIONS, qStr(query, "type")),
    status: validOption(STATUS_OPTIONS, qStr(query, "status")),
    worker: qId(query, "worker") ?? "",
    source: validOption(SOURCE_OPTIONS, qStr(query, "source")),
    platform: SOCIAL_NETWORKS.find((network) => network === qStr(query, "platform")) ?? "",
    period: validOption(PERIOD_OPTIONS, qStr(query, "period")) || DEFAULT_FILTER.period,
    from: readDate(qStr(query, "from")),
    to: readDate(qStr(query, "to")),
  }));
  const [sort, setSort] = React.useState<Sort>({
    field: validOption(SORT_OPTIONS, qStr(query, "sort")) || "runAt",
    direction: qStr(query, "direction") === "asc" ? "asc" : "desc",
  });
  const lookups = useGql<{ accounts: GAccount[]; workers: GWorker[] }>(LOOKUPS, { projectId });
  const accounts = useAccountsMap(lookups.data?.accounts);
  const { reloadShell } = useV2Shell();
  const [revision, refresh] = React.useReducer((n: number) => n + 1, 0);
  const now = useNow();

  React.useEffect(() => syncQuery({
    ...filter,
    view: view === "board" ? view : null,
    period: filter.period === DEFAULT_FILTER.period ? null : filter.period,
    from: filter.period === "range" ? filter.from : null,
    to: filter.period === "range" ? filter.to : null,
    sort: sort.field === "runAt" ? null : sort.field,
    direction: sort.direction === "desc" ? null : sort.direction,
  }), [view, filter, sort]);

  const set = (field: keyof Filter) => (value: string) => setFilter((current) => ({ ...current, [field]: value }));
  const changeSort = (field: string) => {
    setSort((current) => ({ field, direction: current.field === field && current.direction === "asc" ? "desc" : "asc" }));
  };
  const statuses = filter.status === "open" || filter.status === "stuck"
    ? ACTIVE_STATUSES
    : TASK_STATUSES.filter((status) => !filter.status || status === filter.status);
  const customRange = filter.period === "range";
  const invalidRange = customRange && !!filter.from && !!filter.to && filter.from > filter.to;
  const taskFilter: TaskQuery = {
    projectId,
    status: statuses,
    type: filter.type ? [filter.type] : undefined,
    effectiveWorkerId: filter.worker || undefined,
    source: filter.source || undefined,
    socialNetwork: filter.platform || undefined,
    needsAttention: filter.status === "stuck",
    hideCompletedSystemTasks: filter.type !== "collect_stats",
    historyDays: filter.period === "recent" ? 3 : filter.period === "month" ? 30 : undefined,
    publishedDays: filter.period === "recent" ? 2 : undefined,
    from: customRange && filter.from ? parseISO(filter.from).toISOString() : undefined,
    before: customRange && filter.to ? addDays(parseISO(filter.to), 1).toISOString() : undefined,
    sortBy: sort.field,
    sortDirection: sort.direction,
  };
  const changed = () => {
    refresh();
    reloadShell();
  };
  const configuredNetworks = new Set([...accounts.values()].map((a) => a.socialNetwork));
  if (filter.platform) configuredNetworks.add(filter.platform);
  const networkOptions = [...configuredNetworks]
    .map((value) => ({ value, label: networkMeta(value).label }))
    .sort((a, b) => a.label.localeCompare(b.label, "ru"));
  const filtered = Object.keys(DEFAULT_FILTER).some((key) => {
    const field = key as keyof Filter;
    return ((field !== "from" && field !== "to") || customRange) && filter[field] !== DEFAULT_FILTER[field];
  });

  return (
    <>
      <div className="mb-4 rounded-xl border bg-card px-3 py-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup type="single" value={view} onValueChange={(v) => v && setView(v as View)} className="rounded-lg border bg-muted/40 p-0.5" aria-label="Вид заданий">
            <ToggleGroupItem value="list" size="sm" className="h-8 gap-1.5 px-3 data-[state=on]:bg-background data-[state=on]:shadow-sm">
              <List className="h-4 w-4" aria-hidden /> Список
            </ToggleGroupItem>
            <ToggleGroupItem value="board" size="sm" className="h-8 gap-1.5 px-3 data-[state=on]:bg-background data-[state=on]:shadow-sm">
              <LayoutGrid className="h-4 w-4" aria-hidden /> Доска
            </ToggleGroupItem>
          </ToggleGroup>
          {filtered && (
            <Button size="sm" variant="ghost" aria-label="Сбросить фильтры" onClick={() => setFilter(DEFAULT_FILTER)}><X aria-hidden /> Сбросить</Button>
          )}
        </div>
        <FilterBar className="mb-0 grid grid-cols-2 gap-2.5 sm:flex [&_select]:min-w-0 sm:[&_select]:min-w-36">
          <FilterSelect label="Статус" value={filter.status} onChange={set("status")} options={STATUS_OPTIONS} />
          <FilterSelect label="Площадка" value={filter.platform} onChange={set("platform")} options={networkOptions} allLabel="Все площадки" />
          <FilterSelect label="Период" value={filter.period} onChange={set("period")} options={PERIOD_OPTIONS} allLabel={null} />
          {customRange && (
            <div className="col-span-2 grid grid-cols-2 gap-2.5 sm:flex">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                С даты
                <Input type="date" className="h-9 min-w-0 sm:w-auto" value={filter.from} onChange={(e) => set("from")(readDate(e.target.value))} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                По дату
                <Input type="date" className="h-9 min-w-0 sm:w-auto" value={filter.to} onChange={(e) => set("to")(readDate(e.target.value))} aria-invalid={invalidRange} />
              </label>
            </div>
          )}
          <FilterSelect label="Тип" value={filter.type} onChange={set("type")} options={TYPE_OPTIONS} />
          <FilterSelect label="Агент" value={filter.worker} onChange={set("worker")} options={(lookups.data?.workers ?? []).map((w) => ({ value: w.id, label: w.name }))} />
          <FilterSelect label="Источник" value={filter.source} onChange={set("source")} options={SOURCE_OPTIONS} />
          {view === "board" && (
            <FilterSelect label="По времени запуска" value={sort.direction} onChange={(direction) => setSort({ field: "runAt", direction: direction === "asc" ? "asc" : "desc" })}
              options={[{ value: "desc", label: "Сначала новые" }, { value: "asc", label: "Сначала старые" }]} allLabel={null} />
          )}
          {view === "list" && (
            <div className="flex items-end gap-1.5 sm:hidden">
              <FilterSelect label="Сортировка" value={sort.field} onChange={changeSort} options={SORT_OPTIONS} allLabel={null} className="min-w-0 flex-1" />
              <Button size="icon" variant="outline" className="size-9" onClick={() => changeSort(sort.field)}
                aria-label={sort.direction === "asc" ? "Поменять порядок на убывающий" : "Поменять порядок на возрастающий"}>
                {sort.direction === "asc" ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />}
              </Button>
            </div>
          )}
        </FilterBar>
        {!filter.type && <p className="mt-2 text-xs text-muted-foreground">Выполненные служебные задания скрыты. Чтобы их увидеть, выберите тип «Служебные».</p>}
        {filter.period === "recent" && <p className="mt-2 text-xs text-muted-foreground">Готовые публикации видны за 2 дня, остальные закрытые задания — за 3 дня. Активные задания и ошибки видны за всё время.</p>}
        {filter.period === "month" && <p className="mt-2 text-xs text-muted-foreground">Период ограничивает историю закрытых заданий. Активные задания и ошибки видны за всё время.</p>}
        {customRange && <p className="mt-2 text-xs text-muted-foreground">По дате завершения или планового запуска открытого задания.</p>}
      </div>

      <UnsentEdits projectId={projectId} />
      {lookups.error && <ErrorBlock message={lookups.error} onRetry={lookups.reload} className="mb-3" />}
      {invalidRange ? (
        <ErrorBlock message="Дата окончания должна быть не раньше даты начала." />
      ) : view === "list" ? (
        <TaskList key={JSON.stringify(taskFilter)} filter={taskFilter} accounts={accounts} now={now} sort={sort}
          onSort={changeSort} revision={revision} onChanged={changed} />
      ) : (
        <div className="grid auto-cols-[minmax(15.5rem,1fr)] grid-flow-col items-start gap-3 overflow-x-auto pb-3">
          {statuses.map((status) => {
            const columnFilter = { ...taskFilter, status: [status], sortBy: "runAt" };
            return <BoardColumn key={JSON.stringify(columnFilter)} status={status} filter={columnFilter} accounts={accounts} now={now}
              revision={revision} onChanged={changed} />;
          })}
        </div>
      )}
    </>
  );
}

function useTaskPage(filter: TaskQuery, limit: number, revision: number, now: Date) {
  const [offset, setOffset] = React.useState(0);
  const variables = { filter: { ...filter, limit, offset } };
  const minute = filter.needsAttention ? Math.floor(now.getTime() / 60_000) : null;
  const query = useGql<{ tasks: { items: ListedTask[]; total: number } }>(TASKS, variables, JSON.stringify([variables, revision, minute]));
  const data = query.data?.tasks;
  React.useEffect(() => {
    if (!query.loading && data && offset > 0 && offset >= data.total) {
      setOffset(Math.max(0, Math.ceil(data.total / limit) - 1) * limit);
    }
  }, [query.loading, data, offset, limit]);
  return { ...query, data, offset, setOffset };
}

function TaskActions({ task, now, onChanged }: { task: GTask; now: Date; onChanged: () => void }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const stale = isLeaseStale(task, now);
  const retry = canRetryTask(task);
  const canClose = task.status === "pending" || task.status === "claimed" || task.status === "failed";
  const size = "h-7 gap-1.5 px-2 text-xs";

  async function act(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  if (!canClose && !retry && !stale) return null;
  return (
    <div className="space-y-1" onClick={(event) => event.stopPropagation()}>
      <div className="flex flex-wrap gap-1">
        {stale && (
          <Button size="sm" variant="outline" className={size} disabled={!!busy} onClick={() => act("requeue", async () => {
            await gql(REASSIGN_TASK, { id: task.id, workerId: null });
            onChanged();
          })}>
            {busy === "requeue" ? <Spinner /> : <Undo2 aria-hidden />} В очередь
          </Button>
        )}
        {retry && (
          <Button size="sm" variant="outline" className={size} disabled={!!busy} onClick={() => act("retry", async () => navigate(await retryTask(task)))}>
            {busy === "retry" ? <Spinner /> : <RotateCcw aria-hidden />} Повторить
          </Button>
        )}
        {canClose && (
          <Button size="sm" variant="ghost" className={`${size} text-red-700 dark:text-red-300`} disabled={!!busy} onClick={() => setConfirm(true)}>
            <Ban aria-hidden /> {task.status === "failed" ? "Отклонить" : "Отменить"}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="max-w-52 text-xs text-red-700 dark:text-red-300">{error}</p>}
      <TaskCloseDialog task={task} open={confirm} onOpenChange={setConfirm} onChanged={onChanged} />
    </div>
  );
}

function TaskSummary({ task, now, board = false }: { task: ListedTask; now: Date; board?: boolean }) {
  const [broken, setBroken] = React.useState<string | null>(null);
  const viewer = useMediaViewer();
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      {task.thumbnailUrl && task.thumbnailUrl !== broken && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (!viewer || !task.thumbnailUrl) return;
            const mediaId = task.thumbnailUrl.match(/^\/media\/([0-9a-f-]{36})/i)?.[1];
            viewer.openMedia({
              items: [{ id: mediaId, url: task.thumbnailUrl, kind: "image", name: task.title }],
              index: 0,
              publication:
                task.variantId != null
                  ? {
                      projectId: task.projectId,
                      publicationId: task.publicationId,
                      variantId: task.variantId,
                    }
                  : null,
            });
          }}
          aria-label={`Открыть миниатюру «${task.title}» на весь экран`}
          className="size-11 shrink-0 cursor-zoom-in overflow-hidden rounded-md border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <img
            src={task.thumbnailUrl}
            alt=""
            loading="lazy"
            decoding="async"
            width={44}
            height={44}
            onError={() => setBroken(task.thumbnailUrl)}
            className="h-full w-full object-cover"
          />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <a href={taskHref(task)} title={task.title} className={`line-clamp-2 font-medium leading-snug hover:underline ${board ? "" : "sm:block sm:truncate"}`}
          onClick={(event) => event.stopPropagation()}>{task.title}</a>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <TaskTypeBadge type={task.type} size="sm" />
          <SourceBadge source={task.source} />
          <span className="tabular-nums">#{shortId(task.id)}</span>
        </div>
        {task.lastError && (
          <div className="mt-1 flex items-center gap-1 text-xs text-red-700 dark:text-red-300" title={task.lastError}>
            <AlertTriangle className="size-3 shrink-0" aria-hidden /> <span className={board ? "line-clamp-2" : "truncate"}>{task.lastError}</span>
          </div>
        )}
        <TaskProgressLine task={task} now={now} className="mt-1 max-w-md" />
      </div>
    </div>
  );
}

interface ViewProps {
  filter: TaskQuery;
  accounts: Map<string, GAccount>;
  now: Date;
  revision: number;
  onChanged: () => void;
}

function SortHeading({ field, sort, onSort, children }: React.PropsWithChildren<{ field: string; sort: Sort; onSort: (field: string) => void }>) {
  const selected = sort.field === field;
  const Icon = selected ? (sort.direction === "asc" ? ArrowUp : ArrowDown) : ArrowDownUp;
  return (
    <TableHead className="h-9 px-3" aria-sort={selected ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}>
      <button type="button" className="inline-flex items-center gap-1 text-xs hover:text-foreground" onClick={() => onSort(field)}>
        {children} <Icon className={`size-3.5 ${selected ? "text-primary" : "opacity-60"}`} aria-hidden />
      </button>
    </TableHead>
  );
}

function TaskList({ filter, accounts, now, revision, onChanged, sort, onSort }: ViewProps & { sort: Sort; onSort: (field: string) => void }) {
  const { data, error, loading, reload, offset, setOffset } = useTaskPage(filter, PAGE, revision, now);
  if (error) return <ErrorBlock message={error} onRetry={reload} />;
  if (!data) return <LoadingBlock rows={6} />;
  if (!data.total) return <EmptyBlock title="Задания не найдены"><p>Выберите другой период или сбросьте фильтры.</p></EmptyBlock>;
  return (
    <>
      <div className="overflow-hidden rounded-xl border bg-card" aria-busy={loading}>
        <Table className="block sm:table sm:min-w-[50rem] sm:table-fixed">
          <colgroup className="hidden sm:table-column-group">
            <col />
            <col className="w-28" />
            <col className="w-24" />
            <col className="w-36" />
            <col className="w-28" />
            <col className="w-[12.5rem]" />
          </colgroup>
          <TableHeader className="hidden bg-muted/50 text-xs sm:table-header-group">
            <TableRow>
              <SortHeading field="title" sort={sort} onSort={onSort}>Задание</SortHeading>
              <SortHeading field="status" sort={sort} onSort={onSort}>Статус</SortHeading>
              <TableHead className="h-9 px-3">Площадки</TableHead>
              <TableHead className="h-9 px-3">Агент</TableHead>
              <SortHeading field="runAt" sort={sort} onSort={onSort}>Запуск</SortHeading>
              <TableHead className="h-9 px-3">Действия</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="block sm:table-row-group">
            {data.items.map((task) => (
              <TableRow key={task.id}
                className="grid cursor-pointer grid-cols-[auto_auto_1fr] items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:table-row sm:p-0 sm:[&>td]:px-3 sm:[&>td]:py-2 [&>td]:p-0"
                onClick={() => navigate(taskHref(task))}>
                <TableCell className="col-span-full min-w-0"><TaskSummary task={task} now={now} /></TableCell>
                <TableCell>
                  <TaskStatusBadge status={task.status} size="sm" />
                  {isLeaseStale(task, now) && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Аренда истекла</p>}
                </TableCell>
                <TableCell><AccountIcons ids={task.accountIds} accounts={accounts} max={3} /></TableCell>
                <TableCell className="col-span-2 row-start-3 min-w-0"><WorkerLabel task={task} className="flex-wrap" /></TableCell>
                <TableCell className="whitespace-nowrap text-xs tabular-nums">
                  <div>{formatShortDateTime(task.runAt)}</div>
                  <div className="mt-0.5 text-muted-foreground">{taskAge(task, now)}</div>
                </TableCell>
                <TableCell className="col-span-full empty:hidden sm:empty:table-cell"><TaskActions task={task} now={now} onChanged={onChanged} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pager total={data.total} limit={PAGE} offset={offset} onChange={setOffset} />
    </>
  );
}

function BoardColumn({ status, filter, accounts, now, revision, onChanged }: ViewProps & { status: TaskStatus }) {
  const { data, error, loading, reload, offset, setOffset } = useTaskPage(filter, BOARD_PAGE, revision, now);
  return (
    <section className="min-w-0 rounded-xl border bg-muted/30" aria-label={TASK_STATUS_META[status].label} aria-busy={loading}>
      <header className="flex items-center justify-between gap-2 border-b px-3 py-2.5">
        <TaskStatusBadge status={status} size="sm" />
        {data && <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">{data.total}</span>}
      </header>
      <div className="space-y-2 p-2">
        {error && <ErrorBlock message={error} onRetry={reload} />}
        {!data && !error && <LoadingBlock rows={2} />}
        {data?.total === 0 && <p className="py-4 text-center text-xs text-muted-foreground">Нет заданий</p>}
        {data?.items.map((task) => (
          <article key={task.id} className="space-y-2 rounded-lg border bg-card p-2.5 text-sm">
            <TaskSummary task={task} now={now} board />
            <div className="flex items-center justify-between gap-1.5 text-xs text-muted-foreground">
              <AccountIcons ids={task.accountIds} accounts={accounts} max={3} />
              <span className="text-right" title={formatShortDateTime(task.runAt)}>{taskAge(task, now)}</span>
            </div>
            <WorkerLabel task={task} className="flex-wrap" />
            <TaskActions task={task} now={now} onChanged={onChanged} />
          </article>
        ))}
        {data && data.total > BOARD_PAGE && (
          <nav className="flex items-center justify-between gap-1 pt-1 text-xs" aria-label={`Страницы колонки «${TASK_STATUS_META[status].label}»`}>
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={loading || offset === 0} onClick={() => setOffset(offset - BOARD_PAGE)}>Назад</Button>
            <span className="whitespace-nowrap text-muted-foreground">{offset + 1}–{Math.min(offset + BOARD_PAGE, data.total)}</span>
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={loading || offset + BOARD_PAGE >= data.total} onClick={() => setOffset(offset + BOARD_PAGE)}>Дальше</Button>
          </nav>
        )}
      </div>
    </section>
  );
}
