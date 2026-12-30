/*
 * Everything a screen shows is written to the address bar, so a copied link opens the same thing.
 * Entities are in the path as `<model>/<id>` pairs, in a fixed order:
 *   /project/1/review/publication/12/account/3/variant/45/revision/7/note/9
 * View state (tab, filters) stays in the query string.
 */
import * as React from "react";

export type UrlPatch = Record<string, string | number | null | undefined>;

export const URL_MODELS = ["publication", "account", "variant", "revision", "note", "topic", "chunk", "media-file", "content-plan", "agent"] as const;
export type UrlModel = (typeof URL_MODELS)[number];

const isModel = (s: string): s is UrlModel => (URL_MODELS as readonly string[]).includes(s);

function parsePath(pathname: string) {
  const parts = pathname.split("/").filter(Boolean);
  const head: string[] = [];
  const tail: string[] = [];
  const models: Partial<Record<UrlModel, string>> = {};
  // `/project/<id>` is the head; the pairs start after it (and after the screen name).
  let i = parts[0] === "project" ? 2 : 0;
  head.push(...parts.slice(0, i));
  let seen = false;
  while (i < parts.length) {
    const part = parts[i];
    if (isModel(part) && /^[0-9a-f-]+$/i.test(parts[i + 1] ?? "")) {
      models[part] = parts[i + 1];
      seen = true;
      i += 2;
    } else {
      (seen ? tail : head).push(part);
      i += 1;
    }
  }
  return { head, models, tail };
}

/** Put (or remove, with null) `<model>/<id>` pairs in the address without reloading. */
export function setUrlModels(patch: Partial<Record<UrlModel, string | number | null | undefined>>): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const { head, models, tail } = parsePath(url.pathname);
  for (const [key, value] of Object.entries(patch) as [UrlModel, string | number | null | undefined][]) {
    if (value === null || value === undefined || value === "") delete models[key];
    else models[key] = String(value);
  }
  // Links of the former shape (`?variant=4`) move into the path.
  if ("variant" in patch) url.searchParams.delete("variant");
  const pairs = URL_MODELS.flatMap((m) => (models[m] ? [m, models[m]!] : []));
  url.pathname = `/${[...head, ...pairs, ...tail].join("/")}`;
  window.history.replaceState(window.history.state, "", url.toString());
}

/** Merge view state into the query string; null / "" removes a param. */
export function setUrlParams(patch: UrlPatch): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === "") url.searchParams.delete(key);
    else url.searchParams.set(key, String(value));
  }
  window.history.replaceState(window.history.state, "", url.toString());
}

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id (uuid) from a link, a query or a form field → itself, else null. */
export function asId(value: unknown): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" && ID_RE.test(v) ? v.toLowerCase() : null;
}

/** The id of a model named in the address. */
export function urlId(model: UrlModel): string | null {
  if (typeof window === "undefined") return null;
  return asId(parsePath(window.location.pathname).models[model]);
}

/**
 * A dialog about one entity, addressed as `…/<model>/<id>`: opens it once the list is loaded, then keeps
 * the address in step with the dialog. `openId` is the entity shown now (null: closed or a new one).
 * `fetchById` is for paginated lists, where the linked entity may not be on the loaded page.
 */
export function useUrlEntity<T extends { id: string }>(
  key: UrlModel,
  items: T[] | null | undefined,
  openId: string | null,
  open: (item: T) => void,
  fetchById?: (id: string) => Promise<T>,
): void {
  const [restored, setRestored] = React.useState(false);
  React.useEffect(() => {
    if (restored || !items) return;
    const id = urlId(key);
    const found = items.find((i) => i.id === id);
    if (!found && id !== null && fetchById) {
      // Not found by id either (deleted, no access): the param is dropped.
      void fetchById(id)
        .then(open)
        .catch(() => undefined)
        .finally(() => setRestored(true));
      return;
    }
    if (found) open(found);
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchById is only used once
  }, [restored, items, key, open]);
  React.useEffect(() => {
    if (restored) setUrlModels({ [key]: openId });
  }, [restored, key, openId]);
}
