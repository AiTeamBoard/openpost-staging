import { v2ModelPages, v2Page, type V2PageDef } from "./common.js";

/** Screens of agent G1. Only G1 edits this file. */
export const G1_PAGES: V2PageDef[] = [
  // Screen 2: the projects list.
  v2Page("/", "v2/Projects", "Проекты"),
  ...v2ModelPages("/project/:projectId/plans", [["content-plan", "contentPlanId"]], "v2/Plans", "Контент-планы"),
  ...v2ModelPages("/project/:projectId/accounts", [["account", "accountId"]], "v2/Accounts", "Площадки"),
  ...v2ModelPages("/project/:projectId/topics", [["topic", "topicId"]], "v2/Topics", "Темы"),
  ...v2ModelPages("/project/:projectId/chunks", [["chunk", "chunkId"]], "v2/Chunks", "Чанки"),
  v2Page("/project/:projectId/bindings", "v2/Bindings", "Проверка привязок"),
  v2Page("/project/:projectId/notes", "v2/Notes", "Заметки"),
  v2Page("/project/:projectId/consult", "v2/Consult", "Беседы"),
  v2Page("/project/:projectId/settings", "v2/ProjectSettings", "Настройки проекта"),
  ...v2ModelPages("/agents", [["agent", "agentId"]], "v2/Agents", "Агенты"),
  v2Page("/profile", "v2/Profile", "Профиль"),
  v2Page("/profile/app", "v2/ConnectApp", "Подключить приложение"),
  v2Page("/assistant", "v2/Assistant", "Ассистент"),
];
