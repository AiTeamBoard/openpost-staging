import { v2Page, type V2PageDef } from "./common.js";

/** Screens of agent G3 (see ai-notes/UI-v2.md, «Разбиение на субагентов»). Only G3 edits this file. */
export const G3_PAGES: V2PageDef[] = [
  v2Page("/p/:projectId", "v2/ProjectHome", "Главная проекта"),
  v2Page("/p/:projectId/tasks", "v2/Tasks", "Задания"),
  // Before /tasks/:taskId so «new» is not taken for an id.
  v2Page("/p/:projectId/tasks/new", "v2/TaskNew", "Новое задание"),
  v2Page("/p/:projectId/tasks/:taskId", "v2/Task", "Задание"),
  v2Page("/p/:projectId/content", "v2/Content", "Контент"),
  v2Page("/p/:projectId/content/:view", "v2/Content", "Контент"),
  v2Page("/p/:projectId/published", "v2/Published", "Публикации"),
  v2Page("/p/:projectId/media", "v2/Media", "Медиатека"),
  v2Page("/p/:projectId/notifications", "v2/Notifications", "Уведомления"),
];
