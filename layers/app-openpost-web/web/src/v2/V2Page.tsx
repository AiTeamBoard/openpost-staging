import * as React from "react";
import { shortId } from "@/v2/format";
import { useLiveRefresh } from "@/lib/live";
import { AppShellV2, ConnectionOverlay, type ShellBuild, type ShellCount, type ShellNotification, type ShellProject } from "@/components/v2";
import { graphqlRequest } from "@/lib/graphql";
import type { ShellSection } from "@/v2/routes";
import { routes } from "@/v2/routes";

/** Server props every v2 page gets (layers/app-openpost-web/v2pages/common.ts). */
export interface V2ServerProps {
  user: { id: number | string; email?: string; name?: string };
  projectId: string | null;
  params: Record<string, string>;
  query: Record<string, unknown>;
  now: string;
  build?: ShellBuild;
}

interface ShellData {
  projects: Array<{ id: string; name: string; counters: { tasksOpen: number; pendingReview: number; needsHelp: number } }>;
  notifications: Array<{
    id: string; key: string; kind: string; createdAt: string; projectId: string; publicationId: string | null; publicationName: string | null;
    variantId: string | null; taskId: string | null; taskTitle: string | null; accountName: string | null; comment: string | null;
  }>;
}

const SHELL_QUERY = `query V2Shell { projects { id name counters { tasksOpen pendingReview needsHelp } }
  notifications(limit: 20) { id key kind createdAt projectId publicationId publicationName variantId taskId taskTitle accountName comment } }`;

const KIND: Record<string, ShellNotification["kind"]> = {
  submitted: "review_pending",
  publish_failed: "publish_failed",
  task_failed: "task_failed",
  task_error: "task_failed",
  task_question: "agent_question",
};

const TASK_PREFIX: Record<string, string> = { task_failed: "Не выполнено", task_error: "Агент не смог", task_question: "Агент спрашивает" };

/** Shell data (project rail, counters, bell). Re-fetch with `reload()` after mutations that change counters. */
export function useShellData() {
  const [data, setData] = React.useState<ShellData | null>(null);
  const reload = React.useCallback(() => {
    graphqlRequest<ShellData>(SHELL_QUERY).then(setData).catch(() => undefined);
  }, []);
  React.useEffect(reload, [reload]);
  // Counters/bell follow backend changes (agents, scheduler, other tabs).
  useLiveRefresh(reload);
  return { data, reload };
}

interface V2ShellContextValue {
  /** Re-fetch rail/counters/bell after a mutation that changes them. */
  reloadShell: () => void;
}

const V2ShellContext = React.createContext<V2ShellContextValue>({ reloadShell: () => undefined });

/** Inside a V2Page: `const { reloadShell } = useV2Shell()`. */
export function useV2Shell(): V2ShellContextValue {
  return React.useContext(V2ShellContext);
}

export interface V2PageProps extends React.PropsWithChildren {
  server: V2ServerProps;
  section?: ShellSection;
  title?: React.ReactNode;
  headerActions?: React.ReactNode;
  padded?: boolean;
  /** Turn off the assistant panel and its header button (the «Ассистент» page is the chat itself). */
  assistant?: boolean;
  /** «+ проект» on the rail (shown only when set). */
  onCreateProject?: () => void;
}

/** Every v2 screen renders inside this: AppShellV2 + live counters/notifications. */
export function V2Page({ server, section, title, headerActions, padded, assistant, onCreateProject, children }: V2PageProps) {
  const { data, reload } = useShellData();
  const ctx = React.useMemo(() => ({ reloadShell: reload }), [reload]);
  const projects: ShellProject[] = (data?.projects ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    attention: p.counters.pendingReview + p.counters.needsHelp,
  }));
  const current = data?.projects.find((p) => p.id === server.projectId);
  const counts: Partial<Record<ShellSection, ShellCount>> | undefined = current
    ? {
        tasks: current.counters.tasksOpen,
        review: { value: current.counters.pendingReview, tone: "warning" },
        published: { value: current.counters.needsHelp, tone: "danger" },
      }
    : undefined;
  const notifications: ShellNotification[] = (data?.notifications ?? []).map((n) => ({
    id: n.key,
    kind: KIND[n.kind] ?? "review_pending",
    title:
      n.taskId != null
        ? `${TASK_PREFIX[n.kind] ?? "Задание"}: ${n.taskTitle ?? `#${shortId(n.taskId)}`}${n.accountName ? ` · ${n.accountName}` : ""}`
        : `${n.publicationName ?? "Публикация"}${n.accountName ? ` · ${n.accountName}` : ""}`,
    description: n.comment ?? undefined,
    href:
      n.taskId != null
        ? routes.task(n.projectId, n.taskId)
        : n.publicationId != null
          ? routes.publication(n.projectId, n.publicationId, n.variantId ?? undefined)
          : routes.tasks(n.projectId),
    createdAt: n.createdAt,
  }));
  return (
    <AppShellV2
      projects={projects}
      currentProjectId={server.projectId}
      activeSection={section}
      counts={counts}
      title={title}
      headerActions={headerActions}
      notifications={notifications}
      user={{ name: server.user.name ?? server.user.email ?? "", email: server.user.email }}
      now={server.now}
      build={server.build}
      padded={padded}
      assistant={assistant}
      onCreateProject={onCreateProject}
    >
      <V2ShellContext.Provider value={ctx}>{children}</V2ShellContext.Provider>
      {/* Server down/updating → «Идёт загрузка»; back on a new version → page reload (lib/live.ts). */}
      <ConnectionOverlay />
    </AppShellV2>
  );
}
