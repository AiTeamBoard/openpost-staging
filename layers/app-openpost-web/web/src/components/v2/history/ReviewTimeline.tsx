import * as React from "react";
import {
  AlertTriangle,
  Ban,
  Bot,
  CalendarX2,
  Clock,
  Check,
  CheckCircle2,
  ExternalLink,
  FilePlus2,
  Hand,
  MessageSquare,
  Plus,
  Rocket,
  RotateCcw,
  Send,
  Shuffle,
  Undo2,
  User,
  Cog,
  X,
  type LucideIcon,
  MessageSquareReply,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { ActorType, ReviewEventDTO, RevisionDTO } from "@/v2/types";
import { ACTOR_LABELS, reviewActionMeta } from "@/v2/statuses";
import { formatShortDateTime, shortId } from "@/v2/format";
import { TONE_BADGE_CLASSES } from "../status/tones";

const ACTION_ICONS: Record<string, LucideIcon> = {
  created: Plus,
  revision_added: FilePlus2,
  submitted: Send,
  approved: Check,
  changes_requested: RotateCcw,
  rejected: X,
  approval_revoked: Undo2,
  redo_requested: RotateCcw,
  publish_started: Rocket,
  published: CheckCircle2,
  publish_failed: AlertTriangle,
  manual_published: Hand,
  reassigned: Shuffle,
  cancelled: Ban,
  scheduled: Clock,
  unschedule_requested: CalendarX2,
  note_resolved: MessageSquareReply,
  note_reopened: RotateCcw,
};

const ACTOR_ICONS: Record<ActorType, LucideIcon> = { user: User, agent: Bot, system: Cog };

export interface ActorRef {
  actorType: ActorType;
  userId: number | null;
  workerId: string | null;
}

export interface ReviewTimelineProps {
  events: ReviewEventDTO[];
  /** For «Ревизия N» chips; events point at revisionId. */
  revisions?: Pick<RevisionDTO, "id" | "number">[];
  /** Names for users/agents. Fallback: «Человек #3», «Агент #7», «Система». */
  userNames?: Record<string, string>;
  workerNames?: Record<string, string>;
  /** Highlights the chip of the selected revision. */
  selectedRevisionId?: string | null;
  /** Click on «Ревизия N» → show its preview and diff. */
  onSelectRevision?: (revisionId: string) => void;
  /** Newest first (default: oldest first, as a story). */
  newestFirst?: boolean;
  className?: string;
}

export function actorDisplayName(ref: ActorRef, userNames?: Record<string, string>, workerNames?: Record<string, string>): string {
  if (ref.actorType === "user") return (ref.userId !== null && userNames?.[ref.userId]) || `Человек${ref.userId !== null ? ` #${ref.userId}` : ""}`;
  if (ref.actorType === "agent") return (ref.workerId !== null && workerNames?.[ref.workerId]) || `Агент${ref.workerId !== null ? ` #${shortId(ref.workerId)}` : ""}`;
  return "Система";
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/** Journal of a variant (ReviewEvent list), UI-v2 §9 «История версий». */
export function ReviewTimeline({
  events,
  revisions,
  userNames,
  workerNames,
  selectedRevisionId,
  onSelectRevision,
  newestFirst = false,
  className,
}: ReviewTimelineProps) {
  const revNumber = React.useMemo(() => new Map((revisions ?? []).map((r) => [r.id, r.number])), [revisions]);
  const sorted = React.useMemo(() => {
    const list = [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || String(a.id).localeCompare(String(b.id)));
    return newestFirst ? list.reverse() : list;
  }, [events, newestFirst]);

  if (sorted.length === 0) {
    return <p className={cn("text-sm text-muted-foreground", className)}>Журнал пуст.</p>;
  }

  return (
    <ol aria-label="Журнал согласования" className={cn("relative space-y-0", className)}>
      {sorted.map((ev, idx) => {
        const meta = reviewActionMeta(ev.action);
        const Icon = ACTION_ICONS[ev.action] ?? MessageSquare;
        const ActorIcon = ACTOR_ICONS[ev.actorType] ?? Cog;
        const delegate = str(ev.data?.delegateWorkerId);
        const actor =
          actorDisplayName(ev, userNames, workerNames) +
          (delegate ? ` · через агента ${workerNames?.[delegate] ? `«${workerNames[delegate]}»` : `#${shortId(delegate)}`}` : "");
        const num = ev.revisionId !== null ? revNumber.get(ev.revisionId) : undefined;
        const url = str(ev.data?.externalUrl) ?? str(ev.data?.url);
        const reason = ev.action === "publish_failed" ? str(ev.data?.reason) ?? str(ev.data?.errorReason) : null;
        const scheduledFor =
          ev.action === "scheduled" ? str(ev.data?.scheduledFor) ?? str(ev.data?.platformScheduledAt) ?? str(ev.data?.scheduledAt) : null;
        const isLast = idx === sorted.length - 1;
        const selected = ev.revisionId !== null && ev.revisionId === selectedRevisionId;

        return (
          <li key={ev.id} className="relative flex gap-3 pb-4">
            {!isLast && <span aria-hidden className="absolute left-[13px] top-7 h-[calc(100%-1.5rem)] w-px bg-border" />}
            <span
              aria-hidden
              className={cn("z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border", TONE_BADGE_CLASSES[meta.tone])}
            >
              <Icon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1 space-y-1 pt-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                <span className="font-medium">{meta.label}</span>
                {ev.revisionId !== null && (
                  onSelectRevision ? (
                    <button
                      type="button"
                      onClick={() => onSelectRevision(ev.revisionId!)}
                      aria-pressed={selected}
                      className={cn(
                        "rounded border px-1.5 py-px text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected && "border-primary bg-primary/10",
                      )}
                    >
                      Ревизия {num ?? `#${shortId(ev.revisionId)}`}
                    </button>
                  ) : (
                    <span className="rounded border px-1.5 py-px text-xs text-muted-foreground">Ревизия {num ?? `#${shortId(ev.revisionId)}`}</span>
                  )
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                <ActorIcon className="h-3 w-3" aria-hidden />
                <span>
                  <span className="sr-only">{ACTOR_LABELS[ev.actorType]}: </span>
                  {actor}
                </span>
                <span aria-hidden>·</span>
                <time dateTime={ev.createdAt}>{formatShortDateTime(ev.createdAt)}</time>
              </div>
              {ev.comment && (
                <blockquote className="whitespace-pre-wrap rounded-md border-l-2 border-muted-foreground/30 bg-muted/50 px-2 py-1 text-sm">
                  {ev.comment}
                </blockquote>
              )}
              {reason && reason !== ev.comment && <p className="text-sm text-red-700 dark:text-red-300">Причина: {reason}</p>}
              {scheduledFor && <p className="text-sm text-blue-800 dark:text-blue-200">Выйдет {formatShortDateTime(scheduledFor)}</p>}
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300 hover:underline"
                >
                  Открыть публикацию <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
