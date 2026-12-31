import * as React from "react";
import {
  BarChart3,
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  CircleDashed,
  Clock,
  CalendarX2,
  SearchCheck,
  FilePen,
  Hourglass,
  ListTodo,
  Loader2,
  MapPin,
  Pencil,
  Rocket,
  RotateCcw,
  Send,
  Sparkles,
  X,
  MessagesSquare,
  Hand,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { TaskStatus, TaskType, VariantStatus } from "@/v2/types";
import { TASK_STATUS_META, TASK_TYPE_META, VARIANT_STATUS_META, variantStatusHint, type Tone } from "@/v2/statuses";
import { TONE_BADGE_CLASSES } from "./tones";

export type BadgeSize = "sm" | "md";

export const VARIANT_STATUS_ICONS: Record<VariantStatus, LucideIcon> = {
  draft: Pencil,
  generating: Loader2,
  pending_review: Hourglass,
  changes_requested: RotateCcw,
  approved: Check,
  rejected: X,
  publishing: Rocket,
  scheduled: Clock,
  published: CheckCircle2,
  failed: AlertTriangle,
  cancelled: Ban,
};

export const TASK_STATUS_ICONS: Record<TaskStatus, LucideIcon> = {
  pending: CircleDashed,
  claimed: Loader2,
  done: Check,
  failed: AlertTriangle,
  cancelled: Ban,
};

export const TASK_TYPE_ICONS: Record<TaskType, LucideIcon> = {
  generate: Sparkles,
  revise: FilePen,
  publish: Send,
  update_listing: MapPin,
  verify: SearchCheck,
  unschedule: CalendarX2,
  check_feedback: MessagesSquare,
  manual: Hand,
  collect_stats: BarChart3,
};

interface ToneBadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  tone: Tone;
  icon: LucideIcon;
  label: string;
  title?: string;
  size?: BadgeSize;
  /** Icon only; the label goes to aria-label / tooltip. */
  iconOnly?: boolean;
  spin?: boolean;
}

/** Base pill used by all status badges. */
export function ToneBadge({ tone, icon: Icon, label, title, size = "md", iconOnly, spin, className, ...rest }: ToneBadgeProps) {
  return (
    <span
      role={iconOnly ? "img" : undefined}
      aria-label={iconOnly ? label : undefined}
      title={title ?? label}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border font-medium leading-none whitespace-nowrap",
        size === "sm" ? "h-5 px-1.5 text-[11px]" : "h-6 px-2 text-xs",
        iconOnly && (size === "sm" ? "w-5 justify-center px-0" : "w-6 justify-center px-0"),
        TONE_BADGE_CLASSES[tone],
        className,
      )}
      {...rest}
    >
      <Icon aria-hidden className={cn(size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5", spin && "animate-spin")} />
      {!iconOnly && <span>{label}</span>}
    </span>
  );
}

export interface VariantStatusBadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  status: VariantStatus;
  size?: BadgeSize;
  iconOnly?: boolean;
  /** Use the long «what the human sees» text instead of the short label. */
  showHint?: boolean;
  /** Variant publishMode: refines the `scheduled` hint («на площадке (агент)» / «в очереди OpenPost»). */
  publishMode?: string | null;
}

/** Variant status (UI-v2 «Статусы варианта»): label, icon, colour. */
export function VariantStatusBadge({ status, size, iconOnly, showHint, publishMode, ...rest }: VariantStatusBadgeProps) {
  const meta = VARIANT_STATUS_META[status] ?? VARIANT_STATUS_META.draft;
  const hint = variantStatusHint(status, publishMode);
  return (
    <ToneBadge
      tone={meta.tone}
      icon={VARIANT_STATUS_ICONS[status] ?? Pencil}
      label={showHint ? hint : meta.label}
      title={`${meta.label}: ${hint}`}
      size={size}
      iconOnly={iconOnly}
      spin={status === "generating"}
      {...rest}
    />
  );
}

export interface TaskStatusBadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  status: TaskStatus;
  size?: BadgeSize;
  iconOnly?: boolean;
}

export function TaskStatusBadge({ status, size, iconOnly, ...rest }: TaskStatusBadgeProps) {
  const meta = TASK_STATUS_META[status] ?? TASK_STATUS_META.pending;
  return (
    <ToneBadge
      tone={meta.tone}
      icon={TASK_STATUS_ICONS[status] ?? CircleDashed}
      label={meta.label}
      title={`${meta.label}: ${meta.hint}`}
      size={size}
      iconOnly={iconOnly}
      spin={status === "claimed"}
      {...rest}
    />
  );
}

export interface TaskTypeBadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  type: TaskType;
  size?: BadgeSize;
  iconOnly?: boolean;
}

export function TaskTypeBadge({ type, size, iconOnly, ...rest }: TaskTypeBadgeProps) {
  const meta = TASK_TYPE_META[type] ?? { label: type, hint: type, tone: "neutral" as Tone };
  return (
    <ToneBadge
      tone={meta.tone}
      icon={TASK_TYPE_ICONS[type] ?? ListTodo}
      label={meta.label}
      title={meta.hint}
      size={size}
      iconOnly={iconOnly}
      {...rest}
    />
  );
}
