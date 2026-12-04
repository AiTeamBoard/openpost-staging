/*
 * Everything a screen shows is written to the address bar, so a copied link opens the same thing.
 */
import * as React from "react";

export type UrlPatch = Record<string, string | number | null | undefined>;

/** Merge params into the query string without reloading; null / "" removes a param. */
export function setUrlParams(patch: UrlPatch): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === "") url.searchParams.delete(key);
    else url.searchParams.set(key, String(value));
  }
  window.history.replaceState(window.history.state, "", url.toString());
}

export function urlParam(key: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}

export function urlId(key: string): number | null {
  const n = Number(urlParam(key));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * A dialog about one entity, addressed as `?<key>=<id>`: opens it once the list is loaded, then keeps
 * the address in step with the dialog. `openId` is the entity shown now (null: closed or a new one).
 * `fetchById` is for paginated lists, where the linked entity may not be on the loaded page.
 */
export function useUrlEntity<T extends { id: number }>(
  key: string,
  items: T[] | null | undefined,
  openId: number | null,
  open: (item: T) => void,
  fetchById?: (id: number) => Promise<T>,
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
    if (restored) setUrlParams({ [key]: openId });
  }, [restored, key, openId]);
}
