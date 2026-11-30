import React, { ReactNode } from "react";
import { AuthProvider, AuthUser } from "@/contexts/AuthContext";
import { ProjectsProvider, DashboardQueryResponse } from "@/contexts/ProjectsContext";

// Shared provider stack for authenticated pages. `user` and `dashboard` come
// from server-rendered Inertia props.
export function AppProviders({
  user,
  dashboard,
  children,
}: {
  user: AuthUser | null;
  dashboard?: DashboardQueryResponse | null;
  children: ReactNode;
}) {
  return (
    <AuthProvider user={user}>
      <ProjectsProvider initialDashboard={dashboard}>{children}</ProjectsProvider>
    </AuthProvider>
  );
}
