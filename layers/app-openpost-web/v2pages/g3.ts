import { v2ModelPages, v2Page, type V2PageDef } from "./common.js";

/** Screens of agent G3. Only G3 edits this file. */
export const G3_PAGES: V2PageDef[] = [
  v2Page("/project/:projectId", "v2/ProjectHome", "Главная проекта"),
  v2Page("/project/:projectId/tasks", "v2/Tasks", "Задания"),
  // Before /task/:taskId so «new» is not taken for an id.
  v2Page("/project/:projectId/tasks/new", "v2/TaskNew", "Новое задание"),
  v2Page("/project/:projectId/task/:taskId", "v2/Task", "Задание"),
  v2Page("/project/:projectId/content", "v2/Content", "Контент"),
  v2Page("/project/:projectId/content/:view", "v2/Content", "Контент"),
  ...v2ModelPages("/project/:projectId/published", [["variant", "variantId"]], "v2/Published", "Публикации"),
  v2Page("/project/:projectId/stats", "v2/Stats", "Статистика"),
  ...v2ModelPages("/project/:projectId/media", [["media-file", "mediaId"]], "v2/Media", "Медиатека"),
  v2Page("/project/:projectId/notifications", "v2/Notifications", "Уведомления"),
];
