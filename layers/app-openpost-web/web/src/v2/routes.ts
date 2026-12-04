/*
 * v2 URLs from UI-v2 «Список экранов». Screens are registered by the screen agents in
 * layers/app-openpost-web/index.ts (inertiaPages); this file is the single place that knows the paths.
 */

export type ShellSection =
  | "home"
  | "tasks"
  | "review"
  | "content"
  | "published"
  | "media"
  | "plans"
  | "accounts"
  | "topics"
  | "chunks"
  | "agents"
  | "settings";

type Id = number | string;

export const routes = {
  projects: () => "/",
  project: (projectId: Id) => `/p/${projectId}`,
  tasks: (projectId: Id) => `/p/${projectId}/tasks`,
  newTask: (projectId: Id) => `/p/${projectId}/tasks/new`,
  task: (projectId: Id, taskId: Id) => `/p/${projectId}/tasks/${taskId}`,
  review: (projectId: Id) => `/p/${projectId}/review`,
  publication: (projectId: Id, publicationId: Id, variantId?: Id) =>
    `/p/${projectId}/publications/${publicationId}${variantId !== undefined ? `?variant=${variantId}` : ""}`,
  content: (projectId: Id, view: "board" | "day" | "week" | "month" = "board") => `/p/${projectId}/content/${view}`,
  published: (projectId: Id) => `/p/${projectId}/published`,
  media: (projectId: Id) => `/p/${projectId}/media`,
  plans: (projectId: Id) => `/p/${projectId}/plans`,
  accounts: (projectId: Id) => `/p/${projectId}/accounts`,
  topics: (projectId: Id) => `/p/${projectId}/topics`,
  chunks: (projectId: Id) => `/p/${projectId}/chunks`,
  settings: (projectId: Id) => `/p/${projectId}/settings`,
  agents: () => "/agents",
  profile: () => "/profile",
  kit: () => "/v2/kit",
};

export function sectionHref(section: ShellSection, projectId: Id): string {
  switch (section) {
    case "home":
      return routes.project(projectId);
    case "content":
      return routes.content(projectId);
    case "agents":
      return routes.agents();
    default:
      return routes[section](projectId);
  }
}
