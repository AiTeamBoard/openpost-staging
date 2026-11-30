// Screen 2 «Проекты» (UI-v2 §2). Agent G1.
import * as React from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, FolderOpen, Hourglass, ListTodo, MoreHorizontal, Pencil, Plus, Settings, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { NetworkIcon } from "@/components/v2";
import { cn } from "@/lib/utils";
import { navigate } from "@/lib/navigation";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { colorFromString, formatAgo, formatShortDateTime, initials } from "@/v2/format";
import { gql, PROJECT_FIELDS, useGql, type ProjectRow } from "@/v2/g1/api";
import { ProjectDialog } from "@/v2/g1/ProjectDialog";
import { ConfirmDialog, EmptyState, ErrorState, LoadingState } from "@/v2/g1/ui";

const QUERY = `query G1Projects { projects { ${PROJECT_FIELDS} } }`;

function Counter({
  icon: Icon,
  value,
  label,
  tone,
  href,
}: {
  icon: React.ComponentType<{ className?: string }>;
  value: number;
  label: string;
  tone: "warning" | "danger" | "success" | "neutral";
  href: string;
}) {
  const active = value > 0;
  const toneClass = !active
    ? "text-muted-foreground"
    : tone === "warning"
      ? "text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800"
      : tone === "danger"
        ? "text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800"
        : tone === "success"
          ? "text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800"
          : "text-slate-800 dark:text-slate-200 bg-slate-50 dark:bg-slate-900/50 border-slate-200 dark:border-slate-700";
  return (
    <a
      href={href}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-xs transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        toneClass,
      )}
    >
      <span className="flex items-center gap-1 text-lg font-semibold tabular-nums leading-none">
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {value}
      </span>
      <span className="leading-tight">{label}</span>
    </a>
  );
}

function ProjectCard({
  project,
  now,
  onEdit,
  onDelete,
}: {
  project: ProjectRow;
  now: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const href = routes.project(project.id);
  const c = project.counters;
  return (
    <article className="group relative flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-md">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-sm font-semibold text-white"
          style={{ backgroundColor: colorFromString(project.name) }}
        >
          {initials(project.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">
            <a href={href} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:underline">
              {project.name}
            </a>
          </h2>
          <p className="line-clamp-2 text-sm text-muted-foreground">{project.description || project.timezone}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="relative z-10 h-8 w-8" aria-label={`Действия с проектом ${project.name}`}>
              <MoreHorizontal className="h-4 w-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => navigate(href)}>
              <FolderOpen className="mr-2 h-4 w-4" aria-hidden /> Открыть
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil className="mr-2 h-4 w-4" aria-hidden /> Изменить
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate(routes.settings(project.id))}>
              <Settings className="mr-2 h-4 w-4" aria-hidden /> Настройки
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDelete} className="text-red-700 dark:text-red-300 focus:text-red-700 dark:focus:text-red-300">
              <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Удалить
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex min-h-6 flex-wrap items-center gap-1">
        {project.networks.length === 0 ? (
          <a href={routes.accounts(project.id)} className="relative z-10 text-xs text-sky-700 dark:text-sky-300 hover:underline">
            + Добавить площадки
          </a>
        ) : (
          project.networks.map((n) => <NetworkIcon key={n} network={n} size="md" />)
        )}
      </div>

      <div className="relative z-10 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Counter icon={Hourglass} value={c.pendingReview} label="ждут согласования" tone="warning" href={routes.review(project.id)} />
        <Counter icon={AlertTriangle} value={c.needsHelp} label="ошибки" tone="danger" href={routes.published(project.id)} />
        <Counter icon={CheckCircle2} value={c.publishedLast7d} label="опубл. за 7 дней" tone="success" href={routes.published(project.id)} />
        <Counter icon={ListTodo} value={c.tasksOpen} label="заданий в работе" tone="neutral" href={routes.tasks(project.id)} />
      </div>

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarClock className="h-3.5 w-3.5" aria-hidden />
        {project.nextPlanRunAt ? (
          <span>
            Ближайший запуск плана: {formatShortDateTime(project.nextPlanRunAt)} ({formatAgo(project.nextPlanRunAt, now)})
          </span>
        ) : (
          <a href={routes.plans(project.id)} className="relative z-10 hover:underline">
            Нет активных контент-планов
          </a>
        )}
      </p>
    </article>
  );
}

export default function ProjectsPage(props: V2ServerProps) {
  const { data, error, loading, reload } = useGql<{ projects: ProjectRow[] }>(QUERY, undefined, []);
  const [editing, setEditing] = React.useState<ProjectRow | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState<ProjectRow | null>(null);

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const projects = data?.projects ?? [];

  return (
    <V2Page
      server={props}
      title="Проекты"
      headerActions={
        <Button size="sm" onClick={openCreate}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Проект
        </Button>
      }
    >
      {loading && !data ? (
        <LoadingState label="Загружаем проекты…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : projects.length === 0 ? (
        <EmptyState
          icon={FolderOpen}
          title="Проектов пока нет"
          description="Проект — это бренд или заведение: свои площадки, темы, контент-планы и промпт для агента."
          action={
            <Button onClick={openCreate}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Создать проект
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {projects.map((p) => (
            <ProjectCard
              key={p.id}
              project={p}
              now={props.now}
              onEdit={() => {
                setEditing(p);
                setDialogOpen(true);
              }}
              onDelete={() => setDeleting(p)}
            />
          ))}
        </div>
      )}

      <ProjectDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        project={editing}
        onSaved={(saved) => {
          toast.success(editing ? "Проект сохранён" : `Проект «${saved.name}» создан`);
          if (!editing) {
            // A fresh project has no platforms yet: start there.
            navigate(routes.accounts(saved.id));
            return;
          }
          void reload();
        }}
      />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Удалить проект «${deleting?.name ?? ""}»?`}
        description={
          <p>
            Удалятся площадки, темы, контент-планы, задания, публикации и медиа проекта. Это действие нельзя отменить.
          </p>
        }
        confirmLabel="Удалить проект"
        destructive
        requireText={deleting?.name}
        onConfirm={async () => {
          if (!deleting) return;
          await gql(`mutation G1DeleteProject($id: Int!) { deleteProject(id: $id) }`, { id: deleting.id });
          toast.success(`Проект «${deleting.name}» удалён`);
          // Full reload: the project rail in the shell keeps its own copy of the list.
          navigate(window.location.pathname);
        }}
      />
    </V2Page>
  );
}
