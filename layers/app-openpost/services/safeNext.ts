/** Where to go after signing in: only a path on this site, never another host. */
export function safeNext(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value === "/") return null;
  // Browsers read "//host" and "/\\host" as another site, and drop tabs and newlines first.
  if (/^\/[/\\]/.test(value) || /[\u0000-\u001f]/.test(value)) return null;
  return value;
}
