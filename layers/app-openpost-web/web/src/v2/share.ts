import { toast } from "@/components/ui/sonner";

export function resolveShareUrl(raw?: string): string {
  if (typeof window === "undefined") return raw ?? "";
  if (!raw) return window.location.href;
  try {
    return new URL(raw, window.location.origin).toString();
  } catch {
    return raw;
  }
}

function isTouchDevice(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(pointer: coarse)").matches === true ||
    (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0)
  );
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to legacy textarea copy */
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Shares a canonical URL:
 * - On touch devices supporting `navigator.share`, opens the OS share sheet.
 * - Otherwise copies the URL to clipboard and shows a toast.
 */
export async function shareUrl(raw?: string, title?: string, copiedMessage = "Ссылка скопирована"): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  const url = resolveShareUrl(raw);
  if (!url) return "failed";

  if (isTouchDevice() && typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(title ? { url, title } : { url });
      return "shared";
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") return "cancelled";
      /* Fall back to clipboard on unexpected errors */
    }
  }

  const ok = await copyText(url);
  if (ok) {
    toast.success(copiedMessage);
    return "copied";
  }
  toast.error("Не удалось скопировать ссылку");
  return "failed";
}

/** Builds a canonical HTTPS publication/variant URL without `?video=1` (opens `Route.Pub` in the app). */
export function publicationShareUrl(
  origin: string,
  projectId: string,
  publicationId: string,
  variantId?: string | null,
  revisionId?: string | null,
): string {
  const segs = ["project", projectId, "publication", publicationId];
  if (variantId) segs.push("variant", variantId);
  if (revisionId) segs.push("revision", revisionId);
  return new URL(`/${segs.join("/")}`, origin).toString();
}

/** Builds a canonical HTTPS video review URL with `?video=1`, optional `/revision/:revId`, `/note/:noteId`, and `?t=`. */
export function videoReviewShareUrl(
  origin: string,
  opts: {
    projectId: string;
    publicationId: string;
    variantId: string;
    revisionId?: string | null;
    noteId?: string | null;
    time?: number | null;
    feed?: boolean;
  },
): string {
  const segs = ["project", opts.projectId, "publication", opts.publicationId, "variant", opts.variantId];
  if (opts.revisionId) segs.push("revision", opts.revisionId);
  if (opts.noteId) segs.push("note", opts.noteId);
  const url = new URL(`/${segs.join("/")}`, origin);
  url.searchParams.set("video", "1");
  if (opts.time != null && Number.isFinite(opts.time) && opts.time >= 0) {
    const tenths = Math.round(opts.time * 10);
    url.searchParams.set("t", tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1));
  }
  if (opts.feed) url.searchParams.set("feed", "1");
  return url.toString();
}
