/* 18. Уведомления — полная лента (UI-v2 §18). Route /p/:projectId/notifications (?all=1 — все проекты) */
import * as React from "react";
import { AlertTriangle, Bot, CheckCircle2, Hand, HelpCircle, Hourglass, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { NetworkIcon, TONE_BADGE_CLASSES } from "@/components/v2";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { formatAgo, formatShortDateTime, shortId } from "@/v2/format";
import type { Tone } from "@/v2/statuses";
import { NOTIFICATION_FIELDS, qList, qStr, syncQuery, useGql, type GNotification } from "@/v2/g3/api";
import { EmptyBlock, ErrorBlock, LoadingBlock, NOTIFICATION_KIND_LABELS, Spinner } from "@/v2/g3/ui";

const QUERY = `query G3Notifications($limit: Int, $projectId: ID, $kinds: [String!]) {
  notifications(limit: $limit, projectId: $projectId, kinds: $kinds) { ${NOTIFICATION_FIELDS} }
  projects { id name }
}`;

const KIND_META: Record<string, { icon: LucideIcon; tone: Tone }> = {
  submitted: { icon: Hourglass, tone: "warning" },
  publish_failed: { icon: AlertTriangle, tone: "danger" },
  published: { icon: CheckCircle2, tone: "published" },
  manual_published: { icon: Hand, tone: "published" },
  task_failed: { icon: AlertTriangle, tone: "danger" },
  task_error: { icon: Bot, tone: "danger" },
  task_question: { icon: HelpCircle, tone: "warning" },
};
const KINDS = Object.keys(NOTIFICATION_KIND_LABELS);
const STEP = 50;
const MAX = 200;

export default function NotificationsPage(props: V2ServerProps) {
  const projectId = props.projectId ?? (String(props.params.projectId) || null);
  const [all, setAll] = React.useState(qStr(props.query, "all") === "1" || projectId == null);
  const [kinds, setKinds] = React.useState<string[]>(qList(props.query, "kinds").filter((k) => KINDS.includes(k)));
  const [limit, setLimit] = React.useState(STEP);
  const state = useGql<{ notifications: GNotification[]; projects: Array<{ id: string; name: string }> }>(QUERY, {
    limit,
    projectId: all ? null : projectId,
    kinds: kinds.length ? kinds : null,
  });
  React.useEffect(() => syncQuery({ all: all && projectId != null ? "1" : null, kinds }), [all, kinds, projectId]);

  const toggleKind = (k: string) => {
    setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k]));
    setLimit(STEP);
  };
  const projectNames = new Map((state.data?.projects ?? []).map((p) => [p.id, p.name]));
  const list = state.data?.notifications;

  return (
    <V2Page server={props} title="Уведомления">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {projectId != null && (
            <div role="tablist" aria-label="Проекты" className="mr-2 inline-flex rounded-md border p-0.5">
              {[
                { v: false, label: "Этот проект" },
                { v: true, label: "Все проекты" },
              ].map((o) => (
                <button
                  key={o.label}
                  role="tab"
                  aria-selected={all === o.v}
                  onClick={() => {
                    setAll(o.v);
                    setLimit(STEP);
                  }}
                  className={cn("h-8 rounded px-3 text-sm", all === o.v ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
          {KINDS.map((k) => {
            const on = kinds.includes(k);
            const Icon = KIND_META[k].icon;
            return (
              <button
                key={k}
                type="button"
                aria-pressed={on}
                onClick={() => toggleKind(k)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-sm",
                  on ? TONE_BADGE_CLASSES[KIND_META[k].tone] + " ring-1 ring-current" : "bg-card hover:bg-muted",
                )}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden /> {NOTIFICATION_KIND_LABELS[k]}
              </button>
            );
          })}
          {kinds.length > 0 && (
            <button type="button" className="text-xs text-sky-700 dark:text-sky-300 hover:underline" onClick={() => setKinds([])}>
              сбросить
            </button>
          )}
        </div>

        {state.error && <ErrorBlock message={state.error} onRetry={state.reload} className="mb-3" />}
        {!list ? (
          !state.error && <LoadingBlock rows={6} />
        ) : list.length === 0 ? (
          <EmptyBlock title="Уведомлений нет">
            <p>Здесь появятся посты на согласовании, ошибки публикации, опубликованные посты и задания, которые агент не смог выполнить.</p>
          </EmptyBlock>
        ) : (
          <>
            <ol className="divide-y rounded-xl border bg-card">
              {list.map((n) => {
                const meta = KIND_META[n.kind] ?? KIND_META.submitted;
                const Icon = meta.icon;
                const href =
                  n.taskId != null
                    ? routes.task(n.projectId, n.taskId)
                    : routes.publication(n.projectId, n.publicationId ?? "", n.variantId ?? undefined);
                return (
                  <li key={n.key}>
                    <a href={href} className="flex gap-3 px-4 py-3 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                      <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border", TONE_BADGE_CLASSES[meta.tone])}>
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 text-sm">
                          <span className="font-medium">{NOTIFICATION_KIND_LABELS[n.kind] ?? n.kind}</span>
                          <span className="text-muted-foreground" title={formatShortDateTime(n.createdAt)}>
                            {formatAgo(n.createdAt, props.now)}
                          </span>
                          {all && <span className="text-xs text-muted-foreground">· {projectNames.get(n.projectId) ?? `проект #${shortId(n.projectId)}`}</span>}
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-sm">
                          {n.socialNetwork && <NetworkIcon network={n.socialNetwork} size="xs" decorative />}
                          <span className="truncate">
                            {n.taskId != null ? `Задание #${shortId(n.taskId)}: ${n.taskTitle ?? ""}` : n.publicationName}
                            {n.taskId != null && n.publicationName ? ` · ${n.publicationName}` : ""}
                            {n.accountName ? ` · ${n.accountName}` : ""}
                          </span>
                        </span>
                        {n.comment && <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{n.comment}</span>}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ol>
            {list.length >= limit && limit < MAX && (
              <div className="mt-3 flex justify-center">
                <Button variant="outline" size="sm" onClick={() => setLimit((l) => Math.min(MAX, l + STEP))} disabled={state.loading}>
                  {state.loading && <Spinner />} Показать ещё
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </V2Page>
  );
}
