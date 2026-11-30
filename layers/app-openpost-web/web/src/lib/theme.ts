/*
 * Light/dark theme. The choice lives in this browser (localStorage); «auto» follows the system
 * setting. The `dark` class on <html> switches the CSS variables (index.css) and `dark:` classes.
 */
import * as React from "react";

export type ThemeMode = "light" | "dark" | "auto";

const STORAGE_KEY = "openpost.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";
const CHANGE_EVENT = "openpost:theme";

/**
 * Runs in <head> before the first paint (ssr.tsx), so a dark page never flashes light.
 * Must stay self-contained: it is inlined as text and knows nothing about this module.
 */
export const THEME_INIT_SCRIPT = `(function(){var m=null;try{m=localStorage.getItem("${STORAGE_KEY}")}catch(e){}
var d=m==="dark"||(m!=="light"&&window.matchMedia&&window.matchMedia("${DARK_QUERY}").matches);
document.documentElement.classList.toggle("dark",!!d)})()`;

/** Used when localStorage is unavailable: the choice then lasts until the page is left. */
let memoryMode: ThemeMode = "auto";

function readMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "auto";
  } catch {
    return memoryMode;
  }
}

function applyTheme(): void {
  const mode = readMode();
  const dark = mode === "dark" || (mode === "auto" && window.matchMedia(DARK_QUERY).matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function setThemeMode(mode: ThemeMode): void {
  memoryMode = mode;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // private mode / storage disabled
  }
  applyTheme();
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Follow the system setting and changes made in other tabs. Call once on the client. */
export function watchTheme(): void {
  applyTheme();
  window.matchMedia(DARK_QUERY).addEventListener("change", applyTheme);
  window.addEventListener("storage", applyTheme);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The chosen mode; «auto» during SSR and hydration. */
export function useThemeMode(): ThemeMode {
  return React.useSyncExternalStore(subscribe, readMode, () => "auto" as const);
}
