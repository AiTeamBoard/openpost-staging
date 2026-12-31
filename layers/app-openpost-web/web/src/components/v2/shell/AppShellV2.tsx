import * as React from "react";
import {
  AlertTriangle,
  Bell,
  Bot,
  CalendarClock,
  ClipboardCheck,
  Home,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  ListTodo,
  LogOut,
  Menu,
  Plus,
  Send,
  Settings,
  Store,
  Puzzle,
  NotebookPen,
  MessagesSquare,
  Tags,
  Smartphone,
  Sparkles,
  User,
  WifiOff,
  Hourglass,
  BellRing,
  CalendarX,
  type LucideIcon,
  HelpCircle,
  BarChart3,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { navigate } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { routes, sectionHref, type ShellSection } from "@/v2/routes";
import { AssistantProvider, AssistantToggle, AssistantViewport, useAssistantPanel } from "@/v2/assistant/AssistantPanel";
import { MediaViewerProvider } from "../media/MediaViewerProvider";
import { AppSettings } from "./AppSettings";
import { colorFromString, formatAgo, formatBuildDate, initials } from "@/v2/format";

// ---- types -------------------------------------------------------------------------------

export interface ShellProject {
  id: string;
  name: string;
  avatarUrl?: string | null;
  /** Avatar background; derived from the name when absent. */
  color?: string;
  /** Red dot on the rail avatar (e.g. failed publications or pending reviews). */
  attention?: number;
}

export type CountTone = "default" | "warning" | "danger";
export type ShellCount = number | { value: number; tone?: CountTone };

export type ShellNotificationKind = "review_pending" | "review_reminder" | "publish_failed" | "agent_offline" | "plan_failed" | "task_failed" | "agent_question";

export interface ShellNotification {
  id: string;
  kind: ShellNotificationKind;
  title: string;
  description?: string;
  /** Where a click leads (UI-v2: «Клик ведёт к объекту»). */
  href: string;
  createdAt: string;
  read?: boolean;
}

export interface ShellUser {
  name: string;
  email?: string;
}

export interface ShellBuild {
  version: string;
  commit: string | null;
  builtAt: string | null;
}

export interface AppShellV2Props {
  projects: ShellProject[];
  currentProjectId: string | null;
  activeSection?: ShellSection;
  /** Menu counters. `review` defaults to the warning tone, `published` (failures) to danger. */
  counts?: Partial<Record<ShellSection, ShellCount>>;
  /** Screen title in the header. */
  title?: React.ReactNode;
  /** View switches / screen actions, right of the title. */
  headerActions?: React.ReactNode;
  notifications?: ShellNotification[];
  user?: ShellUser;
  /** Reference time for «2 ч назад» (pass server time to keep SSR and hydration equal). */
  now?: string | Date;
  /** Running version, shown at the bottom of the project menu. */
  build?: ShellBuild;
  /** Intercept navigation (default: full page load via lib/navigation). */
  onNavigate?: (href: string) => void;
  /** «+ проект». */
  onCreateProject?: () => void;
  onNotificationClick?: (n: ShellNotification) => void;
  onMarkAllNotificationsRead?: () => void;
  /** Default: POST /auth/logout. */
  onLogout?: () => void;
  /** Main area padding; set false for full-bleed screens (editor, boards). */
  padded?: boolean;
  /** The assistant panel on the right and its button in the header (default on). The «Ассистент» page is the chat itself, so it turns this off. */
  assistant?: boolean;
  children: React.ReactNode;
}

// ---- menu definition ---------------------------------------------------------------------

interface MenuItem {
  section: ShellSection;
  label: string;
  icon: LucideIcon;
  defaultTone?: CountTone;
}

export const SHELL_MENU: MenuItem[] = [
  { section: "home", label: "Главная", icon: Home },
  { section: "tasks", label: "Задания", icon: ListTodo },
  { section: "review", label: "На согласовании", icon: ClipboardCheck, defaultTone: "warning" },
  { section: "content", label: "Контент", icon: LayoutGrid },
  { section: "published", label: "Публикации", icon: Send, defaultTone: "danger" },
  { section: "stats", label: "Статистика", icon: BarChart3 },
  { section: "media", label: "Медиа", icon: ImageIcon },
  { section: "plans", label: "Контент-планы", icon: CalendarClock },
  { section: "accounts", label: "Площадки", icon: Store },
  { section: "topics", label: "Темы", icon: Tags },
  { section: "chunks", label: "Чанки", icon: Puzzle },
  { section: "bindings", label: "Привязки", icon: Link2 },
  { section: "notes", label: "Заметки", icon: NotebookPen },
  { section: "consult", label: "Беседы", icon: MessagesSquare },
  { section: "agents", label: "Агенты", icon: Bot },
  { section: "settings", label: "Настройки", icon: Settings },
];

const COUNT_TONE_CLASSES: Record<CountTone, string> = {
  default: "bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200",
  warning: "bg-amber-400 text-amber-950",
  danger: "bg-red-600 text-white",
};

const COUNT_ARIA: Partial<Record<ShellSection, string>> = {
  tasks: "в работе",
  review: "ждут решения",
  published: "ошибок публикации",
};

function normalizeCount(count: ShellCount | undefined, fallbackTone: CountTone = "default"): { value: number; tone: CountTone } | null {
  if (count === undefined) return null;
  const c = typeof count === "number" ? { value: count } : count;
  if (!c.value) return null;
  return { value: c.value, tone: c.tone ?? fallbackTone };
}

function useNav(onNavigate?: (href: string) => void) {
  return React.useCallback(
    (e: React.MouseEvent, href: string) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      (onNavigate ?? navigate)(href);
    },
    [onNavigate],
  );
}

// ---- project rail ------------------------------------------------------------------------

export interface ProjectRailProps {
  projects: ShellProject[];
  currentProjectId: string | null;
  onNavigate?: (href: string) => void;
  onCreateProject?: () => void;
  className?: string;
}

export function ProjectRail({ projects, currentProjectId, onNavigate, onCreateProject, className }: ProjectRailProps) {
  const go = useNav(onNavigate);
  return (
    <nav aria-label="Проекты" className={cn("flex w-16 shrink-0 flex-col items-center gap-2 bg-slate-900 py-3", className)}>
      <a
        href={routes.projects()}
        onClick={(e) => go(e, routes.projects())}
        className="mb-1 flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-xs font-bold text-white hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        title="Все проекты"
      >
        OP
        <span className="sr-only">: все проекты</span>
      </a>
      <ul className="flex flex-1 flex-col items-center gap-2 overflow-y-auto">
        {projects.map((p) => {
          const active = String(p.id) === String(currentProjectId);
          const href = routes.project(p.id);
          return (
            <li key={p.id} className="relative">
              <a
                href={href}
                onClick={(e) => go(e, href)}
                aria-current={active ? "page" : undefined}
                title={p.name}
                className={cn(
                  "flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl text-sm font-semibold text-white transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900",
                  active ? "ring-2 ring-white ring-offset-2 ring-offset-slate-900" : "opacity-80 hover:rounded-lg hover:opacity-100",
                )}
                style={{ backgroundColor: p.avatarUrl ? undefined : p.color ?? colorFromString(p.name) }}
              >
                {p.avatarUrl ? <img src={p.avatarUrl} alt="" className="h-full w-full object-cover" /> : <span aria-hidden>{initials(p.name)}</span>}
                <span className="sr-only">
                  {p.name}
                  {p.attention ? `, требует внимания: ${p.attention}` : ""}
                </span>
              </a>
              {!!p.attention && (
                <span aria-hidden className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white ring-2 ring-slate-900">
                  {p.attention > 9 ? "9+" : p.attention}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {onCreateProject && (
        <button
          type="button"
          onClick={onCreateProject}
          title="Новый проект"
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-dashed border-white/30 text-white/70 hover:border-white/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <Plus className="h-5 w-5" aria-hidden />
          <span className="sr-only">Новый проект</span>
        </button>
      )}
    </nav>
  );
}

// ---- project menu ------------------------------------------------------------------------

export interface ProjectMenuProps {
  projectName?: string;
  projectId: string | null;
  activeSection?: ShellSection;
  counts?: Partial<Record<ShellSection, ShellCount>>;
  build?: ShellBuild;
  onNavigate?: (href: string) => void;
  className?: string;
}

export function ProjectMenu({ projectName, projectId, activeSection, counts, build, onNavigate, className }: ProjectMenuProps) {
  const go = useNav(onNavigate);
  return (
    <nav aria-label="Разделы проекта" className={cn("flex w-56 shrink-0 flex-col border-r bg-card", className)}>
      <div className="flex h-14 items-center border-b px-4">
        <span className="truncate font-semibold" title={projectName}>
          {projectName ?? "Проект не выбран"}
        </span>
      </div>
      <ul className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {SHELL_MENU.map((item) => {
          const disabled = projectId === null && item.section !== "agents";
          const href = item.section === "agents" ? routes.agents() : projectId !== null ? sectionHref(item.section, projectId) : "#";
          const active = item.section === activeSection;
          const count = normalizeCount(counts?.[item.section], item.defaultTone);
          const Icon = item.icon;
          return (
            <li key={item.section}>
              {item.section === "agents" && <div className="mx-2 my-2 border-t" aria-hidden />}
              <a
                href={disabled ? undefined : href}
                aria-disabled={disabled || undefined}
                aria-current={active ? "page" : undefined}
                onClick={(e) => (disabled ? e.preventDefault() : go(e, href))}
                className={cn(
                  "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active ? "bg-secondary font-medium text-secondary-foreground" : "text-foreground/80 hover:bg-accent hover:text-foreground",
                  disabled && "pointer-events-none opacity-50",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span className="flex-1 truncate">{item.label}</span>
                {count && (
                  <span
                    className={cn("inline-flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-full px-1.5 text-[11px] font-semibold tabular-nums", COUNT_TONE_CLASSES[count.tone])}
                  >
                    {count.tone === "danger" && <AlertTriangle className="h-3 w-3" aria-hidden />}
                    {count.value > 99 ? "99+" : count.value}
                    <span className="sr-only"> {COUNT_ARIA[item.section] ?? ""}</span>
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </ul>
      <div className="shrink-0 border-t p-2">
        <AppSettings />
      </div>
      {build && <BuildStamp build={build} />}
    </nav>
  );
}

function BuildStamp({ build }: { build: ShellBuild }) {
  // Formatted after mount: the date is in the browser's time zone, which SSR does not know.
  const [builtAt, setBuiltAt] = React.useState<string | null>(null);
  React.useEffect(() => setBuiltAt(build.builtAt ? formatBuildDate(build.builtAt) : null), [build.builtAt]);
  return (
    <div className="shrink-0 border-t px-4 py-2 text-[11px] leading-4 text-muted-foreground">
      <div className="truncate">
        Версия {build.version}
        {build.commit && ` · ${build.commit}`}
      </div>
      {builtAt && <div className="truncate">Собрано {builtAt}</div>}
    </div>
  );
}

// ---- notifications -----------------------------------------------------------------------

const NOTIFICATION_ICONS: Record<ShellNotificationKind, { icon: LucideIcon; className: string }> = {
  review_pending: { icon: Hourglass, className: "bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200" },
  review_reminder: { icon: BellRing, className: "bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200" },
  publish_failed: { icon: AlertTriangle, className: "bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300" },
  agent_offline: { icon: WifiOff, className: "bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300" },
  plan_failed: { icon: CalendarX, className: "bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300" },
  task_failed: { icon: AlertTriangle, className: "bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300" },
  agent_question: { icon: HelpCircle, className: "bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200" },
};

export interface NotificationBellProps {
  notifications: ShellNotification[];
  now?: string | Date;
  onNotificationClick?: (n: ShellNotification) => void;
  onMarkAllRead?: () => void;
  onNavigate?: (href: string) => void;
}

export function NotificationBell({ notifications, now, onNotificationClick, onMarkAllRead, onNavigate }: NotificationBellProps) {
  const unread = notifications.filter((n) => !n.read).length;
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative h-9 w-9" aria-label={`Уведомления${unread ? `: ${unread} новых` : ""}`}>
          <Bell className="h-5 w-5" aria-hidden />
          {unread > 0 && (
            <span aria-hidden className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-semibold">Уведомления</span>
          {onMarkAllRead && unread > 0 && (
            <button type="button" onClick={onMarkAllRead} className="text-xs text-sky-700 dark:text-sky-300 hover:underline">
              Прочитать все
            </button>
          )}
        </div>
        {notifications.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">Нет уведомлений</p>
        ) : (
          <ul className="max-h-96 overflow-y-auto py-1">
            {notifications.map((n) => {
              const { icon: Icon, className } = NOTIFICATION_ICONS[n.kind] ?? NOTIFICATION_ICONS.review_pending;
              return (
                <li key={n.id}>
                  <a
                    href={n.href}
                    onClick={(e) => {
                      setOpen(false);
                      if (onNotificationClick) {
                        e.preventDefault();
                        onNotificationClick(n);
                      } else if (onNavigate) {
                        e.preventDefault();
                        onNavigate(n.href);
                      }
                    }}
                    className={cn("flex gap-2.5 px-3 py-2 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none", !n.read && "bg-sky-50/60 dark:bg-sky-950/40")}
                  >
                    <span aria-hidden className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", className)}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium leading-snug">
                        {!n.read && <span className="sr-only">Новое: </span>}
                        {n.title}
                      </span>
                      {n.description && <span className="block truncate text-xs text-muted-foreground">{n.description}</span>}
                      <span className="block text-[11px] text-muted-foreground">{formatAgo(n.createdAt, now)}</span>
                    </span>
                    {!n.read && <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-sky-500" />}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

// ---- user menu ---------------------------------------------------------------------------

function defaultLogout() {
  if (typeof document === "undefined") return;
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/auth/logout";
  document.body.appendChild(form);
  form.submit();
}

function UserMenu({ user, onNavigate, onLogout }: { user: ShellUser; onNavigate?: (href: string) => void; onLogout?: () => void }) {
  const go = onNavigate ?? navigate;
  const assistant = useAssistantPanel();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" aria-label={`Меню пользователя: ${user.name}`}>
          <span
            aria-hidden
            className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold text-white"
            style={{ backgroundColor: colorFromString(user.name) }}
          >
            {initials(user.name)}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <div className="truncate">{user.name}</div>
          {user.email && <div className="truncate text-xs font-normal text-muted-foreground">{user.email}</div>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => go(routes.profile())}>
          <User className="mr-2 h-4 w-4" aria-hidden /> Профиль и Telegram
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => go(routes.connectApp())}>
          <Smartphone className="mr-2 h-4 w-4" aria-hidden /> Подключить приложение
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => (assistant ? assistant.openPanel() : go(routes.assistant()))}>
          <Sparkles className="mr-2 h-4 w-4" aria-hidden /> Ассистент
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => go(routes.agents())}>
          <Bot className="mr-2 h-4 w-4" aria-hidden /> Агенты
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => (onLogout ?? defaultLogout)()}>
          <LogOut className="mr-2 h-4 w-4" aria-hidden /> Выйти
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---- shell -------------------------------------------------------------------------------

/**
 * v2 app frame (UI-v2 «Каркас»): project rail, project menu with counters, header with title,
 * actions, bell and user menu. Purely props-driven; data fetching stays in the page.
 */
export function AppShellV2({
  projects,
  currentProjectId,
  activeSection,
  counts,
  title,
  headerActions,
  notifications = [],
  user,
  now,
  build,
  onNavigate,
  onCreateProject,
  onNotificationClick,
  onMarkAllNotificationsRead,
  onLogout,
  padded = true,
  assistant = true,
  children,
}: AppShellV2Props) {
  const current = projects.find((p) => String(p.id) === String(currentProjectId));
  const sidebar = (
    <>
      <ProjectRail projects={projects} currentProjectId={currentProjectId} onNavigate={onNavigate} onCreateProject={onCreateProject} />
      <ProjectMenu
        projectName={current?.name}
        projectId={currentProjectId}
        activeSection={activeSection}
        counts={counts}
        build={build}
        onNavigate={onNavigate}
      />
    </>
  );

  const Frame = assistant ? AssistantViewport : "div";
  const frame = (
    <Frame className="flex h-screen min-h-0 bg-background">
      <a
        href="#v2-main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-card focus:px-3 focus:py-2 focus:shadow"
      >
        К содержимому
      </a>
      <div className="hidden md:flex">{sidebar}</div>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1.5 border-b bg-card px-3 sm:gap-3 md:px-4">
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="h-9 w-9 md:hidden" aria-label="Открыть меню">
                <Menu className="h-5 w-5" aria-hidden />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="flex w-auto max-w-none p-0">
              <SheetTitle className="sr-only">Навигация</SheetTitle>
              {sidebar}
            </SheetContent>
          </Sheet>
          <div className="min-w-0 flex-1 truncate text-base font-semibold">{title}</div>
          {headerActions && <div className="flex shrink-0 items-center gap-2">{headerActions}</div>}
          {assistant && <AssistantToggle />}
          <NotificationBell
            notifications={notifications}
            now={now}
            onNotificationClick={onNotificationClick}
            onMarkAllRead={onMarkAllNotificationsRead}
            onNavigate={onNavigate}
          />
          {user && <UserMenu user={user} onNavigate={onNavigate} onLogout={onLogout} />}
        </header>
        <main id="v2-main" tabIndex={-1} className={cn("min-h-0 flex-1 overflow-auto focus:outline-none", padded && "p-4 md:p-6")}>
          {children}
        </main>
      </div>
    </Frame>
  );
  const wrapped = assistant ? <AssistantProvider>{frame}</AssistantProvider> : frame;
  return <MediaViewerProvider>{wrapped}</MediaViewerProvider>;
}
