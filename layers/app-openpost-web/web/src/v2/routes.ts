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
  | "stats"
  | "media"
  | "plans"
  | "accounts"
  | "topics"
  | "chunks"
  | "bindings"
  | "notes"
  | "consult"
  | "agents"
  | "settings";

type Id = number | string;

export const routes = {
  projects: () => "/",
  project: (projectId: Id) => `/project/${projectId}`,
  tasks: (projectId: Id) => `/project/${projectId}/tasks`,
  newTask: (projectId: Id) => `/project/${projectId}/tasks/new`,
  task: (projectId: Id, taskId: Id) => `/project/${projectId}/task/${taskId}`,
  review: (projectId: Id) => `/project/${projectId}/review`,
  /** The screen completes the address with the platform and the version once it has loaded them. */
  publication: (projectId: Id, publicationId: Id, variantId?: Id) =>
    `/project/${projectId}/publication/${publicationId}${variantId !== undefined && variantId !== null ? `/variant/${variantId}` : ""}`,
  newPublication: (projectId: Id) => `/project/${projectId}/publication/new`,
  history: (projectId: Id, publicationId: Id, variantId: Id) => `/project/${projectId}/publication/${publicationId}/variant/${variantId}/history`,
  content: (projectId: Id, view: "board" | "day" | "week" | "month" = "board") => `/project/${projectId}/content/${view}`,
  published: (projectId: Id) => `/project/${projectId}/published`,
  stats: (projectId: Id) => `/project/${projectId}/stats`,
  media: (projectId: Id) => `/project/${projectId}/media`,
  plans: (projectId: Id) => `/project/${projectId}/plans`,
  accounts: (projectId: Id) => `/project/${projectId}/accounts`,
  /** One platform: the «Площадки» page with its dialog open. */
  account: (projectId: Id, accountId: Id) => `/project/${projectId}/accounts/account/${accountId}`,
  topics: (projectId: Id) => `/project/${projectId}/topics`,
  chunks: (projectId: Id) => `/project/${projectId}/chunks`,
  bindings: (projectId: Id) => `/project/${projectId}/bindings`,
  /** «Заметки»: `?path=<file>&version=<n>` opens one note (and an old version of it). */
  notes: (projectId: Id, path?: string) => `/project/${projectId}/notes${path ? `?path=${encodeURIComponent(path)}` : ""}`,
  /** «Беседы»: ChatGPT's conversations with the project's agent; `?thread=<id>` opens one. */
  consult: (projectId: Id, threadId?: Id) => `/project/${projectId}/consult${threadId ? `?thread=${threadId}` : ""}`,
  settings: (projectId: Id) => `/project/${projectId}/settings`,
  agents: () => "/agents",
  profile: () => "/profile",
  /** «Подключить приложение»: QR for the mobile app and the connected devices. */
  connectApp: () => "/profile/app",
  /** «Ассистент»: the in-app assistant; `?c=<conversation id>` opens one of the person's conversations. */
  assistant: (conversationId?: string) => (conversationId ? `/assistant?c=${encodeURIComponent(conversationId)}` : "/assistant"),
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
