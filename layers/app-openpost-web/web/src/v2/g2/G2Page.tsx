/*
 * Same as V2Page (v2/V2Page.tsx) plus `useReloadShell()` for children: G2 screens must refresh the
 * menu counters and the bell after every decision, and V2Page keeps its `reload` private.
 * Props are V2PageProps, so switching back to <V2Page> is a one-line change once V2Page exposes it.
 */
import * as React from "react";
import { AppShellV2, type ShellCount, type ShellNotification, type ShellProject } from "@/components/v2";
import { useShellData, type V2PageProps } from "@/v2/V2Page";
import { routes, type ShellSection } from "@/v2/routes";

const ReloadShellContext = React.createContext<() => void>(() => undefined);

/** Re-fetch shell counters / notifications (call after mutations). */
export function useReloadShell(): () => void {
  return React.useContext(ReloadShellContext);
}

const KIND: Record<string, ShellNotification["kind"]> = {
  submitted: "review_pending",
  publish_failed: "publish_failed",
};

export function G2Page({ server, section, title, headerActions, padded, children }: V2PageProps) {
  const { data, reload } = useShellData();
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
    id: n.id,
    kind: KIND[n.kind] ?? "review_pending",
    title: `${n.publicationName}${n.accountName ? ` · ${n.accountName}` : ""}`,
    description: n.comment ?? undefined,
    href: routes.publication(n.projectId, n.publicationId, n.variantId),
    createdAt: n.createdAt,
  }));
  return (
    <ReloadShellContext.Provider value={reload}>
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
      >
        {children}
      </AppShellV2>
    </ReloadShellContext.Provider>
  );
}
