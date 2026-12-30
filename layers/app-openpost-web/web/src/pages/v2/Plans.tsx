// Screen 13 «Контент-планы» (UI-v2 §13): list + form (no canvas). Agent G1.
// The form opens in place: /project/:projectId/plans?plan=new | /plans/content-plan/<id> [?tab=runs].
import { asId, urlId } from "@/v2/url";
import * as React from "react";
import { CalendarClock, Loader2, MoreHorizontal, Pencil, Play, Plus, Trash2, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { NetworkIcon, ShareButton, TaskStatusBadge } from "@/components/v2";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { formatAgo, shortId } from "@/v2/format";
import type { TaskStatus } from "@/v2/types";
import {
  ACCOUNT_FIELDS,
  errorText,
  gql,
  PLAN_FIELDS,
  TOPIC_FIELDS,
  useGql,
  type AccountGroupRow,
  type PlanRow,
  type TopicRow,
} from "@/v2/g1/api";
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from "@/v2/g1/ui";
import { PlanEditor } from "@/v2/g1/PlanEditor";
import { describeSchedule, formatRun } from "@/v2/g1/schedule";

type PlanWithLast = PlanRow & { runs: Array<{ id: string; status: string; createdAt: string }> };

interface PlansData {
  project: { id: string; timezone: string } | null;
  contentPlans: PlanWithLast[];
  accountGroups: AccountGroupRow[];
  topics: TopicRow[];
}

const QUERY = `query G1Plans($projectId: ID!) {
  project(id: $projectId) { id timezone }
  contentPlans(projectId: $projectId) { ${PLAN_FIELDS} runs(limit: 1) { id status createdAt } }
  accountGroups(projectId: $projectId) { category accounts { ${ACCOUNT_FIELDS} } }
  topics(projectId: $projectId) { ${TOPIC_FIELDS} }
}`;

type Selection = { kind: "list" } | { kind: "new" } | { kind: "plan"; id: string; tab: "form" | "runs" };

function selectionFromQuery(query: Record<string, unknown>): Selection {
  const plan = typeof query.plan === "string" ? query.plan : null;
  if (plan === "new") return { kind: "new" };
  if (plan && asId(plan)) return { kind: "plan", id: asId(plan)!, tab: query.tab === "runs" ? "runs" : "form" };
  return { kind: "list" };
}

function urlFor(projectId: string, s: Selection): string {
  const base = routes.plans(projectId);
  if (s.kind === "new") return `${base}?plan=new`;
  if (s.kind === "plan") return `${base}/content-plan/${s.id}${s.tab === "runs" ? "?tab=runs" : ""}`;
  return base;
}

function PlanRowView({
  plan,
  projectId,
  timezone,
  now,
  onOpen,
  onToggle,
  onRun,
  onDelete,
}: {
  plan: PlanWithLast;
  projectId: string;
  timezone: string;
  now: string;
  onOpen: (tab: "form" | "runs") => void;
  onToggle: (v: boolean) => Promise<void>;
  onRun: () => Promise<void>;
  onDelete: () => void;
}) {
  const [toggling, setToggling] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const last = plan.runs[0] ?? null;
  return (
    <tr className={cn("align-top", !plan.isActive && "text-muted-foreground")}>
      <td className="px-3 py-3">
        <Switch
          checked={plan.isActive}
          disabled={toggling}
          aria-label={`${plan.name}: ${plan.isActive ? "включён" : "выключен"}`}
          onCheckedChange={async (v) => {
            setToggling(true);
            await onToggle(v);
            setToggling(false);
          }}
        />
      </td>
      <td className="px-3 py-3">
        <button type="button" onClick={() => onOpen("form")} className="text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:underline">
          {plan.name}
        </button>
        {plan.topic && (
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: plan.topic.color ?? "#94A3B8" }} />
            {plan.topic.name}
          </span>
        )}
      </td>
      <td className="px-3 py-3 text-sm">{describeSchedule(plan.schedule, plan.cron)}</td>
      <td className="px-3 py-3">
        {plan.postType && <span className="mb-1 block text-xs font-medium text-muted-foreground">{plan.postType.name}</span>}
        {plan.accounts.length === 0 ? (
          <span className="text-xs text-muted-foreground">не выбраны</span>
        ) : (
          <div className="flex flex-wrap gap-1">
            {plan.accounts.map((a) => (
              <NetworkIcon key={a.id} network={a.socialNetwork} size="sm" title={a.name} aria-label={a.name} />
            ))}
          </div>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-3 text-sm tabular-nums">
        {plan.isActive && plan.nextRunAt ? (
          <>
            {formatRun(plan.nextRunAt, timezone)}
            <span className="block text-xs text-muted-foreground">{formatAgo(plan.nextRunAt, now)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-3 text-sm">
        {last ? (
          <div className="space-y-1">
            <TaskStatusBadge status={last.status as TaskStatus} size="sm" />
            <a href={routes.task(projectId, last.id)} className="block text-xs text-sky-700 dark:text-sky-300 hover:underline">
              задание #{shortId(last.id)} · {formatAgo(last.createdAt, now)}
            </a>
          </div>
        ) : (
          <span className="text-muted-foreground">не запускался</span>
        )}
      </td>
      <td className="px-3 py-3 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Действия: ${plan.name}`} disabled={running}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <MoreHorizontal className="h-4 w-4" aria-hidden />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={async () => {
                setRunning(true);
                await onRun();
                setRunning(false);
              }}
            >
              <Play className="mr-2 h-4 w-4" aria-hidden /> Запустить сейчас
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpen("form")}>
              <Pencil className="mr-2 h-4 w-4" aria-hidden /> Изменить
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpen("runs")}>
              <History className="mr-2 h-4 w-4" aria-hidden /> История запусков
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDelete} className="text-red-700 dark:text-red-300 focus:text-red-700 dark:focus:text-red-300">
              <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Удалить
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </td>
    </tr>
  );
}

export default function PlansPage(props: V2ServerProps) {
  const projectId = String(props.projectId);
  const { data, error, loading, reload, setData } = useGql<PlansData>(QUERY, { projectId }, [projectId]);
  const [selection, setSelection] = React.useState<Selection>(() => selectionFromQuery(props.query));
  const [deleting, setDeleting] = React.useState<PlanWithLast | null>(null);

  const go = React.useCallback(
    (s: Selection) => {
      setSelection(s);
      if (typeof window !== "undefined") window.history.pushState(null, "", urlFor(projectId, s));
    },
    [projectId],
  );

  React.useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      const id = urlId("content-plan");
      setSelection(selectionFromQuery({ ...Object.fromEntries(params.entries()), ...(id ? { plan: String(id) } : {}) }));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const timezone = data?.project?.timezone ?? "UTC";
  const plans = data?.contentPlans ?? [];

  const toggle = async (plan: PlanWithLast, isActive: boolean) => {
    try {
      const r = await gql<{ updateContentPlan: PlanRow }>(
        `mutation G1TogglePlan($id: ID!, $input: ContentPlanInput!) { updateContentPlan(id: $id, input: $input) { ${PLAN_FIELDS} } }`,
        { id: plan.id, input: { isActive } },
      );
      setData((d) => (d ? { ...d, contentPlans: d.contentPlans.map((p) => (p.id === plan.id ? { ...p, ...r.updateContentPlan } : p)) } : d));
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const run = async (plan: PlanWithLast) => {
    try {
      const r = await gql<{ runPlanNow: { taskId: string } }>(`mutation G1RunPlanFromList($id: ID!) { runPlanNow(id: $id) { taskId ranAt } }`, { id: plan.id });
      toast.success(`«${plan.name}»: создано задание #${shortId(r.runPlanNow.taskId)}`, {
        action: { label: "Открыть", onClick: () => window.location.assign(routes.task(projectId, r.runPlanNow.taskId)) },
      });
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  let body: React.ReactNode;
  if (loading && !data) {
    body = <LoadingState label="Загружаем контент-планы…" />;
  } else if (error && !data) {
    body = <ErrorState error={error} onRetry={reload} />;
  } else if (data && !data.project) {
    body = <ErrorState error={new Error("Проект не найден или нет доступа")} />;
  } else if (selection.kind !== "list") {
    const plan = selection.kind === "plan" ? plans.find((p) => p.id === selection.id) ?? null : null;
    if (selection.kind === "plan" && !plan) {
      body = (
        <EmptyState
          icon={CalendarClock}
          title="План не найден"
          description="Возможно, он удалён."
          action={<Button onClick={() => go({ kind: "list" })}>К списку планов</Button>}
        />
      );
    } else {
      body = (
        <PlanEditor
          key={selection.kind === "plan" ? selection.id : "new"}
          projectId={projectId}
          timezone={timezone}
          plan={plan}
          groups={data?.accountGroups ?? []}
          topics={data?.topics ?? []}
          initialTab={selection.kind === "plan" ? selection.tab : "form"}
          onBack={() => go({ kind: "list" })}
          onSaved={(saved, created) => {
            void reload();
            if (created) go({ kind: "plan", id: saved.id, tab: "form" });
          }}
          onDeleted={() => {
            go({ kind: "list" });
            void reload();
          }}
        />
      );
    }
  } else if (plans.length === 0) {
    body = (
      <EmptyState
        icon={CalendarClock}
        title="Контент-планов пока нет"
        description="План по расписанию создаёт задание агенту: например, «каждый понедельник в 10:00 — статья в блог». Без канвасов, обычная форма."
        action={
          <Button onClick={() => go({ kind: "new" })}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Создать план
          </Button>
        }
      />
    );
  } else {
    body = (
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full min-w-[56rem]">
          <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="w-14 px-3 py-2 font-medium">Вкл</th>
              <th scope="col" className="px-3 py-2 font-medium">Название</th>
              <th scope="col" className="px-3 py-2 font-medium">Расписание</th>
              <th scope="col" className="px-3 py-2 font-medium">Площадки</th>
              <th scope="col" className="px-3 py-2 font-medium">Следующий запуск</th>
              <th scope="col" className="px-3 py-2 font-medium">Последний запуск</th>
              <th scope="col" className="w-12 px-3 py-2">
                <span className="sr-only">Действия</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {plans.map((p) => (
              <PlanRowView
                key={p.id}
                plan={p}
                projectId={projectId}
                timezone={timezone}
                now={props.now}
                onOpen={(tab) => go({ kind: "plan", id: p.id, tab })}
                onToggle={(v) => toggle(p, v)}
                onRun={() => run(p)}
                onDelete={() => setDeleting(p)}
              />
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <V2Page
      server={props}
      section="plans"
      title="Контент-планы"
      headerActions={
        selection.kind === "list" ? (
          <div className="flex items-center gap-2">
            <ShareButton title="Контент-планы" />
            <Button size="sm" onClick={() => go({ kind: "new" })}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden /> План
            </Button>
          </div>
        ) : undefined
      }
    >
      {body}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить план «${deleting?.name ?? ""}»?`}
        description={<p>План перестанет создавать задания. Уже созданные задания останутся.</p>}
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          await gql(`mutation G1DeletePlanFromList($id: ID!) { deleteContentPlan(id: $id) }`, { id: deleting.id });
          toast.success("План удалён");
          await reload();
        }}
      />
    </V2Page>
  );
}
