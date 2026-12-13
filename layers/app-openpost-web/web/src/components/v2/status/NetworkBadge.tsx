import * as React from "react";
import { Building2, MessagesSquare, Newspaper, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AccountCategory, SocialNetwork, VariantStatus } from "@/v2/types";
import { CATEGORY_SHORT_LABELS, CATEGORY_LABELS, NETWORK_META, networkMeta } from "@/v2/networks";
import { NETWORK_GLYPHS } from "@/v2/networkIcons";
import { VARIANT_STATUS_META } from "@/v2/statuses";
import { TONE_DOT_CLASSES } from "./tones";

const ICON_SIZES = {
  xs: "h-4 w-4 text-[8px] rounded",
  sm: "h-5 w-5 text-[9px] rounded",
  md: "h-6 w-6 text-[10px] rounded-md",
  lg: "h-8 w-8 text-xs rounded-lg",
  xl: "h-10 w-10 text-sm rounded-lg",
} as const;

export type NetworkIconSize = keyof typeof ICON_SIZES;

export interface NetworkIconProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  network: SocialNetwork | string;
  size?: NetworkIconSize;
  /** Decorative when a text label sits next to it. */
  decorative?: boolean;
  /** Account (or platform) site address: when the network has no icon of its own, its favicon is shown. */
  url?: string | null;
}

/** Networks without an icon of their own: the lettermark is generic, so the site's favicon fits better. */
const NETWORK_KEYS = NETWORK_META as Record<string, unknown>;
const GENERIC_NETWORKS = new Set(["other", "website"]);

/** `https://host/favicon.ico` of the site, or null when the address is not a usable http(s) URL. */
export function faviconUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}/favicon.ico`;
  } catch {
    return null;
  }
}

/** Brand glyph on the brand colour; else, for generic networks with a site address, its favicon; else the lettermark. */
export function NetworkIcon({ network, size = "md", decorative, url, className, style, ...rest }: NetworkIconProps) {
  const meta = networkMeta(network);
  const [broken, setBroken] = React.useState(false);
  const glyph = NETWORK_GLYPHS[network];
  const favicon = !glyph && !broken && (GENERIC_NETWORKS.has(network) || !(network in NETWORK_KEYS)) ? faviconUrl(url) : null;
  React.useEffect(() => setBroken(false), [url]);
  if (glyph) {
    // Brand glyph on the brand colour; a light brand colour gets a dark glyph.
    const r = parseInt(glyph.color.slice(1, 3), 16), g = parseInt(glyph.color.slice(3, 5), 16), b = parseInt(glyph.color.slice(5, 7), 16);
    const light = (r * 299 + g * 587 + b * 114) / 1000 > 190;
    return (
      <span
        role={decorative ? undefined : "img"}
        aria-hidden={decorative || undefined}
        aria-label={decorative ? undefined : meta.label}
        title={decorative ? undefined : meta.label}
        className={cn("inline-flex shrink-0 select-none items-center justify-center", ICON_SIZES[size], className)}
        style={{ backgroundColor: glyph.color, color: light ? "#111" : "#fff", ...style }}
        {...rest}
      >
        <svg viewBox="0 0 24 24" aria-hidden className="h-[68%] w-[68%] fill-current"><path d={glyph.path} /></svg>
      </span>
    );
  }
  if (favicon) {
    return (
      <span
        role={decorative ? undefined : "img"}
        aria-hidden={decorative || undefined}
        aria-label={decorative ? undefined : meta.label}
        title={decorative ? undefined : meta.label}
        className={cn("inline-flex shrink-0 select-none items-center justify-center overflow-hidden bg-white ring-1 ring-border", ICON_SIZES[size], className)}
        style={style}
        {...rest}
      >
        <img src={favicon} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-contain" onError={() => setBroken(true)} />
      </span>
    );
  }
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : meta.label}
      title={decorative ? undefined : meta.label}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center font-bold leading-none text-white",
        ICON_SIZES[size],
        className,
      )}
      style={{ backgroundColor: meta.color, ...style }}
      {...rest}
    >
      {meta.mark}
    </span>
  );
}

export interface NetworkBadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  network: SocialNetwork | string;
  /** Overrides the network label (e.g. the account name «RestoApp VK»). */
  label?: string;
  /** Site address for the favicon of generic networks. */
  url?: string | null;
  /** Adds a status dot + glyph (chips on publication cards / editor tabs). */
  status?: VariantStatus;
  size?: "sm" | "md";
  /** Selected state for toggle chips. */
  selected?: boolean;
}

/** Network chip: icon + label, optional variant status dot. */
export function NetworkBadge({ network, label, url, status, size = "md", selected, className, ...rest }: NetworkBadgeProps) {
  const meta = networkMeta(network);
  const statusMeta = status ? VARIANT_STATUS_META[status] : null;
  const text = label ?? meta.label;
  return (
    <span
      title={statusMeta ? `${text}: ${statusMeta.label}` : text}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full border bg-card font-medium text-foreground",
        size === "sm" ? "h-6 pl-0.5 pr-2 text-xs" : "h-7 pl-1 pr-2.5 text-sm",
        selected && "border-primary bg-primary/5 ring-1 ring-primary",
        className,
      )}
      {...rest}
    >
      <NetworkIcon network={network} url={url} size={size === "sm" ? "xs" : "sm"} decorative className="rounded-full" />
      <span className="truncate">{text}</span>
      {statusMeta && (
        <>
          <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", TONE_DOT_CLASSES[statusMeta.tone])} />
          <span className="sr-only">: {statusMeta.label}</span>
        </>
      )}
    </span>
  );
}

const CATEGORY_ICONS = { listing: Building2, social: Users, blog: Newspaper, community: MessagesSquare } as const;
const CATEGORY_CLASSES: Record<AccountCategory, string> = {
  listing: "bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-200 border-teal-200 dark:border-teal-800",
  social: "bg-violet-50 dark:bg-violet-950/40 text-violet-800 dark:text-violet-200 border-violet-200 dark:border-violet-800",
  blog: "bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 border-stone-300 dark:border-stone-700",
  community: "bg-orange-50 dark:bg-orange-950/40 text-orange-800 dark:text-orange-200 border-orange-200 dark:border-orange-800",
};

export interface CategoryBadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  category: AccountCategory;
  /** «Карточки предприятия» instead of «Карточка». */
  plural?: boolean;
  size?: "sm" | "md";
}

export function CategoryBadge({ category, plural, size = "md", className, ...rest }: CategoryBadgeProps) {
  const Icon = CATEGORY_ICONS[category] ?? Users;
  const label = (plural ? CATEGORY_LABELS : CATEGORY_SHORT_LABELS)[category] ?? category;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border font-medium leading-none whitespace-nowrap",
        size === "sm" ? "h-5 px-1.5 text-[11px]" : "h-6 px-2 text-xs",
        CATEGORY_CLASSES[category],
        className,
      )}
      {...rest}
    >
      <Icon aria-hidden className={size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5"} />
      {label}
    </span>
  );
}
