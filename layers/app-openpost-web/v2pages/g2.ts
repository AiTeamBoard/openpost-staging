import { v2Page, type V2PageDef } from "./common.js";

/** Screens of agent G2 (see ai-notes/UI-v2.md, «Разбиение на субагентов»). Only G2 edits this file. */
export const G2_PAGES: V2PageDef[] = [
  v2Page("/p/:projectId/review", "v2/Review", "Согласование"),
  // `new` must be registered before `:publicationId`.
  v2Page("/p/:projectId/publications/new", "v2/PublicationNew", "Новый пост"),
  v2Page("/p/:projectId/publications/:publicationId/history", "v2/History", "История версий"),
  v2Page("/p/:projectId/publications/:publicationId", "v2/Publication", "Редактор публикации"),
];
