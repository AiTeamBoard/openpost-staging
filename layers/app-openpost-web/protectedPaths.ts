/**
 * Addresses a visitor must be signed in for: the auth guard (index.ts) sends everyone else to /login.
 * A v2 screen missing here is not "open" — it fails to render without a user and answers 500 instead of
 * a redirect (that is how /assistant went out). protectedPaths.test.ts walks every registered v2 page.
 */
const PROTECTED_EXACT = new Set(["/", "/agents", "/profile", "/profile/app", "/assistant"]);
const PROTECTED_PREFIXES = ["/projects/", "/project/", "/p/", "/agents/"];

export function isProtectedPath(path: string): boolean {
  return PROTECTED_EXACT.has(path) || PROTECTED_PREFIXES.some((prefix) => path.startsWith(prefix));
}
