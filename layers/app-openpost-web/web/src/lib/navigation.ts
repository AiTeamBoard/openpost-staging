// Full-page navigation helper. The @nodeknit/app-inertiajs adapter does not
// implement client-side Inertia navigation (X-Inertia JSON), so transitions
// between top-level sections are ordinary browser navigations (full reload).
export function navigate(path: string): void {
  if (typeof window !== "undefined") {
    window.location.assign(path);
  }
}

export function replace(path: string): void {
  if (typeof window !== "undefined") {
    window.location.replace(path);
  }
}
