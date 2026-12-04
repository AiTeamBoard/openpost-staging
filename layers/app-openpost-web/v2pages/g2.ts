import { v2ModelPages, v2Page, type V2PageDef } from "./common.js";

/** Screens of agent G2. Only G2 edits this file. */
const VERSION_MODELS: Array<[string, string]> = [
  ["account", "accountId"],
  ["variant", "variantId"],
  ["revision", "revisionId"],
  ["note", "noteId"],
];

export const G2_PAGES: V2PageDef[] = [
  ...v2ModelPages("/project/:projectId/review", [["publication", "publicationId"], ...VERSION_MODELS], "v2/Review", "Согласование"),
  // `new` must be registered before `:publicationId`.
  v2Page("/project/:projectId/publication/new", "v2/PublicationNew", "Новый пост"),
  ...v2ModelPages("/project/:projectId/publication/:publicationId", VERSION_MODELS, "v2/History", "История версий", "/history"),
  ...v2ModelPages("/project/:projectId/publication/:publicationId", VERSION_MODELS, "v2/Publication", "Редактор публикации"),
];
