import { v2Page, type V2PageDef } from "./common.js";

/** Screens of agent G1 (see ai-notes/UI-v2.md, «Разбиение на субагентов»). Only G1 edits this file. */
export const G1_PAGES: V2PageDef[] = [
  // Screen 2. "/" still serves the v1 Projects page; the v2 list lives at /v2 until "/" switches.
  v2Page("/v2", "v2/Projects", "Проекты"),
  v2Page("/p/:projectId/plans", "v2/Plans", "Контент-планы"),
  v2Page("/p/:projectId/accounts", "v2/Accounts", "Площадки"),
  v2Page("/p/:projectId/topics", "v2/Topics", "Темы"),
  v2Page("/p/:projectId/settings", "v2/ProjectSettings", "Настройки проекта"),
  v2Page("/agents", "v2/Agents", "Агенты"),
  v2Page("/profile", "v2/Profile", "Профиль"),
];
