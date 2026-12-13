/* 4. Задания: список и доска (UI-v2 §4). Route /p/:projectId/tasks */
import { useLiveRefresh } from "@/lib/live";
import * as React from "react";
import { AlertTriangle, Ban, LayoutGrid, List, Plus, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TaskStatusBadge, TaskTypeBadge } from "@/components/v2";
import { navigate } from "@/lib/navigation";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { TASK_STATUS_META, TASK_TYPE_META } from "@/v2/statuses";
import { TASK_STATUSES, TASK_TYPES, type TaskStatus } from "@/v2/types";
import { formatShortDateTime, shortId } from "@/v2/format";
import { ACCOUNT_FIELDS, errorText, gql, qStr, syncQuery, TASK_FIELDS, useGql, WORKER_FIELDS, type GAccount, type GTask, type GWorker } from "@/v2/g3/api";
import { ConfirmDialog, EmptyBlock, ErrorBlock, FilterBar, FilterSelect, LoadingBlock, Pager, SOURCE_LABELS, Spinner } from "@/v2/g3/ui";
import {
  AccountIcons,
  CANCEL_TASK,
  isLeaseStale,
  REASSIGN_TASK,
  retryTask,
  canRetryTask,
  SourceBadge,
  taskAge,
  taskHref,
  useAccountsMap,
  WorkerLabel,
} from "@/v2/g3/tasks";
import { UnsentEdits } from "@/v2/g3/UnsentEdits";
import { TaskProgressLine, taskAlert, useNow } from "@/v2/g3/TaskProgress";

const PAGE = 50;
const BOARD_LIMIT = 50;
const BOARD_COLUMNS: TaskStatus[] = ["pending", "claimed", "done", "failed", "cancelled"];

const LOOKUPS = `query G3TaskLookups($projectId: ID!) { accounts(projectId: $projectId) { ${ACCOUNT_FIELDS} } workers { ${WORKER_FIELDS} } }`;
const TASKS = `query G3Tasks($filter: TaskFilterInput) { tasks(filter: $filter) { total items { ${TASK_FIELDS} } } }`;

interface Filter {
  type: string;
  status: string;
  worker: string;
  source: string;
}

interface TaskPage {
  items: GTask[];
  total: number;
}

/**
 * The API orders tasks by runAt ASC and has no sort argument. For «сначала новые» we read the total
 * first and request the page from the end, then reverse it.
 */
async function fetchNewest(filter: Record<string, unknown>, limit: number, offset: number): Promise<TaskPage> {
  const head = await gql<{ tasks: TaskPage }>(TASKS, { filter: { ...filter, limit: 1, offset: 0 } });
  const total = head.tasks.total;
  const end = total - offset;
  if (end <= 0) return { items: [], total };
  const start = Math.max(0, end - limit);
  const page = await gql<{ tasks: TaskPage }>(TASKS, { filter: { ...filter, limit: end - start, offset: start } });
  return { items: [...page.tasks.items].reverse(), total };
}

export default function TasksPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const [view, setView] = React.useState<"list" | "board">(qStr(props.query, "view") === "board" ? "board" : "list");
  const [filter, setFilter] = React.useState<Filter>({
    type: qStr(props.query, "type"),
    status: qStr(props.query, "status"),
    worker: qStr(props.query, "worker"),
    source: qStr(props.query, "source"),
  });
  const [offset, setOffset] = React.useState(0);
  const lookups = useGql<{ accounts: GAccount[]; workers: GWorker[] }>(LOOKUPS, { projectId });
  const accounts = useAccountsMap(lookups.data?.accounts);

  React.useEffect(() => syncQuery({ view: view === "board" ? "board" : null, ...filter }), [view, filter]);

  const set = (k: keyof Filter) => (v: string) => {
    setFilter((f) => ({ ...f, [k]: v }));
    setOffset(0);
  };

  const baseFilter = React.useMemo(() => {
    const f: Record<string, unknown> = { projectId };
    if (filter.type) f.type = [filter.type];
    if (filter.worker) f.workerId = filter.worker;
    return f;
  }, [projectId, filter.type, filter.worker]);

  return (
    <V2Page
      server={props}
      section="tasks"
      title="Задания"
      headerActions={
        <Button size="sm" asChild>
          <a href={routes.newTask(projectId)}>
            <Plus aria-hidden /> Задание
          </a>
        </Button>
      }
    >
      <UnsentEdits projectId={projectId} />
      <FilterBar>
        <ToggleGroup
          type="single"
          value={view}
          onValueChange={(v) => v && setView(v as "list" | "board")}
          className="mr-2 rounded-md border p-0.5"
          aria-label="Вид"
        >
          <ToggleGroupItem value="list" size="sm" aria-label="Список">
            <List className="h-4 w-4" aria-hidden /> Список
          </ToggleGroupItem>
          <ToggleGroupItem value="board" size="sm" aria-label="Доска">
            <LayoutGrid className="h-4 w-4" aria-hidden /> Доска
          </ToggleGroupItem>
        </ToggleGroup>
        <FilterSelect label="Тип" value={filter.type} onChange={set("type")} options={TASK_TYPES.map((t) => ({ value: t, label: TASK_TYPE_META[t].label }))} />
        {view === "list" && (
          <FilterSelect
            label="Статус"
            value={filter.status}
            onChange={set("status")}
            options={[{ value: "open", label: "В работе (очередь + агент)" }, { value: "stuck", label: "Зависшие: агент молчит / ждут агента" }, ...TASK_STATUSES.map((s) => ({ value: s, label: TASK_STATUS_META[s].label }))]}
          />
        )}
        <FilterSelect
          label="Агент"
          value={filter.worker}
          onChange={set("worker")}
          options={(lookups.data?.workers ?? []).map((w) => ({ value: String(w.id), label: w.name }))}
        />
        <FilterSelect label="Источник" value={filter.source} onChange={set("source")} options={Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label }))} />
      </FilterBar>
      {lookups.error && <ErrorBlock message={lookups.error} onRetry={lookups.reload} className="mb-3" />}
      {view === "list" ? (
        <TaskList
          projectId={projectId}
          baseFilter={baseFilter}
          status={filter.status}
          source={filter.source}
          offset={offset}
          onOffset={setOffset}
          accounts={accounts}
          workers={lookups.data?.workers ?? []}
          now={props.now}
        />
      ) : (
        <TaskBoard projectId={projectId} baseFilter={baseFilter} source={filter.source} accounts={accounts} workers={lookups.data?.workers ?? []} now={props.now} />
      )}
    </V2Page>
  );
}

// ---- data hook ----------------------------------------------------------------------------

function useTaskPage(filter: Record<string, unknown>, limit: number, offset: number, newest: boolean) {
  const [data, setData] = React.useState<TaskPage | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  const key = JSON.stringify([filter, limit, offset, newest]);
  const silentRef = React.useRef(false);
  React.useEffect(() => {
    let alive = true;
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) setData(null);
    (newest
      ? fetchNewest(filter, limit, offset)
      : gql<{ tasks: TaskPage }>(TASKS, { filter: { ...filter, limit, offset } }).then((r) => r.tasks)
    )
      .then((d) => {
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => alive && !silent && setError(errorText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key covers filter/limit/offset/newest
  }, [key, tick]);
  const reload = React.useCallback(() => setTick((t) => t + 1), []);
  useLiveRefresh(() => {
    silentRef.current = true;
    setTick((t) => t + 1);
  });
  return { data, error, reload };
}

// ---- row actions --------------------------------------------------------------------------

function TaskActions({ task, onChanged, compact }: { task: GTask; onChanged: () => void; compact?: boolean; now: string }) {
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const stale = isLeaseStale(task, new Date());
  const open = task.status === "pending" || task.status === "claimed";
  const finished = task.status === "failed" || task.status === "cancelled";
  const size = compact ? "h-7 px-2 text-xs" : "h-8 px-2.5";

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!open && !finished) return null;
  return (
    <div className="flex flex-col items-start gap-1" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap gap-1">
        {stale && (
          <Button
            size="sm"
            variant="outline"
            className={size}
            disabled={!!busy}
            title="Агент не продлил аренду: вернуть задание в очередь"
            onClick={() =>
              run("requeue", async () => {
                await gql(REASSIGN_TASK, { id: task.id, workerId: null });
                onChanged();
              })
            }
          >
            {busy === "requeue" ? <Spinner /> : <Undo2 aria-hidden />} Вернуть в очередь
          </Button>
        )}
        {finished && canRetryTask(task) && (
          <Button
            size="sm"
            variant="outline"
            className={size}
            disabled={!!busy}
            onClick={() => run("retry", async () => navigate(await retryTask(task)))}
          >
            {busy === "retry" ? <Spinner /> : <RotateCcw aria-hidden />} Повторить
          </Button>
        )}
        {open && (
          <Button size="sm" variant="ghost" className={`${size} text-red-700 dark:text-red-300`} disabled={!!busy} onClick={() => setCancelOpen(true)}>
            <Ban aria-hidden /> Отменить
          </Button>
        )}
      </div>
      {error && <span className="text-xs text-red-700 dark:text-red-300">{error}</span>}
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Отменить задание?"
        description={`«${task.title}» будет отменено${task.status === "claimed" ? ", агент перестанет над ним работать" : ""}.`}
        confirmLabel="Отменить задание"
        destructive
        onConfirm={async () => {
          await gql(CANCEL_TASK, { id: task.id });
          onChanged();
        }}
      />
    </div>
  );
}

// ---- list ---------------------------------------------------------------------------------

function TaskList({
  projectId,
  baseFilter,
  status,
  source,
  offset,
  onOffset,
  accounts,
  now,
}: {
  projectId: string;
  baseFilter: Record<string, unknown>;
  status: string;
  source: string;
  offset: number;
  onOffset: (o: number) => void;
  accounts: Map<string, GAccount>;
  workers: GWorker[];
  now: string;
}) {
  const filter = React.useMemo(
    () => ({ ...baseFilter, ...(status === "open" || status === "stuck" ? { status: ["pending", "claimed"] } : status ? { status: [status] } : {}) }),
    [baseFilter, status],
  );
  const { data, error, reload } = useTaskPage(filter, PAGE, offset, true);
  const liveNow = useNow();
  if (error && !data) return <ErrorBlock message={error} onRetry={reload} />;
  if (!data) return <LoadingBlock rows={6} />;
  const items = (source ? data.items.filter((t) => t.source === source) : data.items).filter((t) => status !== "stuck" || taskAlert(t, liveNow));
  if (!data.total) {
    return (
      <EmptyBlock title="Заданий нет">
        <p>Дайте агенту задание или настройте контент-план.</p>
        <Button size="sm" asChild className="mt-2">
          <a href={routes.newTask(projectId)}>
            <Plus aria-hidden /> Новое задание
          </a>
        </Button>
      </EmptyBlock>
    );
  }
  return (
    <>
      {(source || status === "stuck") && (
        <p className="mb-2 text-xs text-muted-foreground">
          {status === "stuck"
            ? "Зависшие: агент взял задание и молчит дольше 10 минут (или не прислал план), либо задание ждёт агента дольше 15 минут. Отбор по загруженной странице."
            : "Фильтр по источнику применяется к загруженной странице."}
        </p>
      )}
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Задание</TableHead>
              <TableHead>Статус</TableHead>
              <TableHead>Площадки</TableHead>
              <TableHead>Агент</TableHead>
              <TableHead>Запуск</TableHead>
              <TableHead className="w-0">Действия</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                  {status === "stuck" ? "Зависших заданий нет" : "На этой странице нет заданий с таким источником"}
                </TableCell>
              </TableRow>
            )}
            {items.map((t) => (
              <TableRow key={t.id} className="cursor-pointer" onClick={() => navigate(taskHref(t))}>
                <TableCell className="max-w-md">
                  <div className="flex items-center gap-2">
                    <TaskTypeBadge type={t.type} size="sm" />
                    <a href={taskHref(t)} className="truncate font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                      {t.title}
                    </a>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    <span>#{shortId(t.id)}</span>
                    <SourceBadge source={t.source} />
                    {t.lastError && (
                      <span className="inline-flex min-w-0 items-center gap-1 truncate text-red-700 dark:text-red-300" title={t.lastError}>
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden /> {t.lastError}
                      </span>
                    )}
                  </div>
                  <TaskProgressLine task={t} now={liveNow} className="mt-1.5 max-w-sm" />
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <TaskStatusBadge status={t.status} size="sm" />
                    {isLeaseStale(t, now) && <span className="text-xs text-amber-700 dark:text-amber-300">аренда истекла</span>}
                  </div>
                </TableCell>
                <TableCell>
                  <AccountIcons ids={t.accountIds} accounts={accounts} />
                </TableCell>
                <TableCell>
                  <WorkerLabel task={t} />
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs">
                  <div>{formatShortDateTime(t.runAt)}</div>
                  <div className="text-muted-foreground">{taskAge(t, now)}</div>
                </TableCell>
                <TableCell>
                  <TaskActions task={t} onChanged={reload} compact now={now} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pager total={data.total} limit={PAGE} offset={offset} onChange={onOffset} />
    </>
  );
}

// ---- board --------------------------------------------------------------------------------

function TaskBoard({
  projectId,
  baseFilter,
  source,
  accounts,
  now,
}: {
  projectId: string;
  baseFilter: Record<string, unknown>;
  source: string;
  accounts: Map<string, GAccount>;
  workers: GWorker[];
  now: string;
}) {
  const [tick, setTick] = React.useState(0);
  const reload = () => setTick((t) => t + 1);
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {BOARD_COLUMNS.map((s) => (
        <BoardColumn
          key={`${s}-${tick}`}
          status={s}
          projectId={projectId}
          filter={baseFilter}
          source={source}
          accounts={accounts}
          now={now}
          onChanged={reload}
        />
      ))}
    </div>
  );
}

function BoardColumn({
  status,
  filter,
  source,
  accounts,
  now,
  onChanged,
}: {
  status: TaskStatus;
  projectId: string;
  filter: Record<string, unknown>;
  source: string;
  accounts: Map<string, GAccount>;
  now: string;
  onChanged: () => void;
}) {
  const f = React.useMemo(() => ({ ...filter, status: [status] }), [filter, status]);
  // Queue columns read in queue order; finished ones newest first.
  const { data, error, reload } = useTaskPage(f, BOARD_LIMIT, 0, status !== "pending" && status !== "claimed");
  const items = data ? (source ? data.items.filter((t) => t.source === source) : data.items) : [];
  const liveNow = useNow();
  return (
    <section className="flex w-72 shrink-0 flex-col rounded-xl border bg-muted/40" aria-label={TASK_STATUS_META[status].label}>
      <header className="flex items-center gap-2 px-3 py-2">
        <TaskStatusBadge status={status} size="sm" />
        <span className="text-xs text-muted-foreground">{data ? data.total : "…"}</span>
      </header>
      <div className="flex min-h-24 flex-col gap-2 px-2 pb-2">
        {error && <ErrorBlock message={error} onRetry={reload} />}
        {!data && !error && <LoadingBlock rows={2} />}
        {data && items.length === 0 && <p className="px-1 py-4 text-center text-xs text-muted-foreground">Пусто</p>}
        {items.map((t) => (
          <article key={t.id} className="rounded-lg border bg-card p-2.5 text-sm shadow-sm">
            <div className="flex items-center gap-1.5">
              <TaskTypeBadge type={t.type} size="sm" />
              <SourceBadge source={t.source} />
              <span className="ml-auto text-xs text-muted-foreground">#{shortId(t.id)}</span>
            </div>
            <a href={taskHref(t)} className="mt-1.5 line-clamp-2 block font-medium hover:underline">
              {t.title}
            </a>
            {t.instructions && t.instructions !== t.title && (
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{t.instructions}</p>
            )}
            {t.lastError && <p className="mt-1 line-clamp-2 text-xs text-red-700 dark:text-red-300">{t.lastError}</p>}
            <TaskProgressLine task={t} now={liveNow} className="mt-2" />
            <div className="mt-2 flex items-center gap-2">
              <AccountIcons ids={t.accountIds} accounts={accounts} max={4} />
              <span className="ml-auto text-xs text-muted-foreground">{taskAge(t, now)}</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <WorkerLabel task={t} />
              {isLeaseStale(t, now) && <span className="text-xs text-amber-700 dark:text-amber-300">аренда истекла</span>}
            </div>
            <div className="mt-2">
              <TaskActions task={t} onChanged={onChanged} compact now={now} />
            </div>
          </article>
        ))}
        {data && data.total > data.items.length && (
          <p className="px-1 text-center text-xs text-muted-foreground">
            Показаны {data.items.length} из {data.total}; остальные — в списке
          </p>
        )}
      </div>
    </section>
  );
}
