import { cn } from "@/lib/utils";
import { FORMAT_META, formatLabel, normalizeFormat, type VariantFormat } from "@/v2/formats";

/**
 * «Шортс», «Сторис», «Кружок»… next to a variant. A plain post shows nothing unless `showPost`
 * (the feed is full of posts; the badge marks what is not one).
 */
export function FormatBadge({
  network,
  format,
  showPost = false,
  iconOnly = false,
  size = "sm",
  className,
}: {
  network: string;
  format: VariantFormat | string | null | undefined;
  showPost?: boolean;
  iconOnly?: boolean;
  size?: "xs" | "sm";
  className?: string;
}) {
  const f = normalizeFormat(format);
  if (f === "post" && !showPost) return null;
  const meta = FORMAT_META[f];
  const Icon = meta.icon;
  const label = formatLabel(network, f);
  return (
    <span
      title={`${label}: ${meta.hint}`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border font-medium",
        size === "xs" ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-xs",
        iconOnly && "px-1",
        meta.tone,
        className,
      )}
    >
      <Icon className={size === "xs" ? "h-3 w-3" : "h-3.5 w-3.5"} aria-hidden />
      {iconOnly ? <span className="sr-only">{label}</span> : label}
    </span>
  );
}
