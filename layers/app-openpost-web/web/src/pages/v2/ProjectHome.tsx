/* 3. Главная проекта (UI-v2 §3). Route /p/:projectId */
import * as React from "react";
import { TaskProgressLine } from "@/v2/g3/TaskProgress";
import { QUESTION_FIELDS, QuestionCard, type GTaskQuestion } from "@/v2/g3/Questions";
import { AlertTriangle, ArrowRight, CalendarClock, Clock, ExternalLink, Loader2, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NetworkBadge, NetworkIcon, ShareButton, TaskTypeBadge, VariantStatusBadge } from "@/components/v2";
import { navigate } from "@/lib/navigation";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { formatAgo, formatShortDateTime, shortId } from "@/v2/format";
import { SCHEDULED_WHERE } from "@/v2/statuses";
import type { VariantStatus } from "@/v2/types";
import {
  ACCOUNT_FIELDS,
  errorText,
  gql,
  NOTIFICATION_FIELDS,
  snippet,
  TASK_FIELDS,
  useGql,
  VARIANT_FIELDS,
  WORKER_FIELDS,
  type GAccount,
  type GNotification,
  type GTask,
  type GTopic,
  type GVariant,
  type GWorker,
} from "@/v2/g3/api";
import { FailureActions } from "@/v2/g3/FailureActions";
import type { AccountGroupData } from "@/v2/g3/pickers";
import { channelFormats } from "@/v2/channelFormats";
import { PlatformChooser, PrototypeSelect, prototypeInput, POST_TYPE_FIELDS, defaultPostType, typeAccountIds, type PostTypeRow } from "@/v2/postTypes";
import { CREATE_TASK } from "@/v2/g3/tasks";
import { EmptyBlock, ErrorBlock, LoadingBlock, NOTIFICATION_KIND_LABELS, Section, Spinner } from "@/v2/g3/ui";

const QUERY = `query G3Home($projectId: ID!) {
  project(id: $projectId) { id name description counters { tasksOpen pendingReview needsHelp publishedLast7d } nextPlanRunAt }
  failed: variants(filter: { projectId: $projectId, status: ["failed"], limit: 50 }) { total items { ${VARIANT_FIELDS} } }
  needsHuman: variants(filter: { projectId: $projectId, needsHuman: true, limit: 50 }) { total items { ${VARIANT_FIELDS} } }
  scheduled: variants(filter: { projectId: $projectId, status: ["scheduled"], limit: 50 }) { total items { ${VARIANT_FIELDS} } }
  reviewQueue(projectId: $projectId, filter: { limit: 5 }) {
    total
    groups { publication { id name } variants { id status content waitingSince currentRevisionNumber account { id name socialNetwork } } }
  }
  working: tasks(filter: { projectId: $projectId, status: ["claimed"], limit: 10 }) { total items { ${TASK_FIELDS} } }
  contentPlans(projectId: $projectId) { id name isActive nextRunAt accounts { id name socialNetwork } }
  accountGroups(projectId: $projectId) { category accounts { ${ACCOUNT_FIELDS} } }
  topics(projectId: $projectId) { id name color prompt expectedOutput formats }
  postTypes(projectId: $projectId) { ${POST_TYPE_FIELDS} }
  notifications(projectId: $projectId, limit: 10) { ${NOTIFICATION_FIELDS} }
  questions: taskQuestions(projectId: $projectId) { ${QUESTION_FIELDS} task { id title projectId } }
  workers { ${WORKER_FIELDS} }
}`;

interface HomeData {
  questions: GTaskQuestion[];
  project: {
    id: string;
    name: string;
    description: string | null;
    counters: { tasksOpen: number; pendingReview: number; needsHelp: number; publishedLast7d: number };
    nextPlanRunAt: string | null;
  } | null;
  failed: { total: number; items: GVariant[] };
  needsHuman: { total: number; items: GVariant[] };
  scheduled: { total: number; items: GVariant[] };
  reviewQueue: {
    total: number;
    groups: Array<{
      publication: { id: string; name: string };
      variants: Array<{ id: string; status: VariantStatus; content: string; waitingSince: string | null; currentRevisionNumber: number | null; account: GAccount | null }>;
    }>;
  };
  working: { total: number; items: GTask[] };
  contentPlans: Array<{ id: string; name: string; isActive: boolean; nextRunAt: string | null; accounts: GAccount[] }>;
  accountGroups: AccountGroupData[];
  topics: GTopic[];
  postTypes: PostTypeRow[];
  notifications: GNotification[];
  workers: GWorker[];
}

export default function ProjectHomePage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const state = useGql<HomeData>(QUERY, { projectId });
  const d = state.data;

  return (
    <V2Page
      server={props}
      section="home"
      title={d?.project?.name ?? "Главная"}
      headerActions={
        <ShareButton
          title={d?.project?.name ?? "OpenPost"}
          url={() => new URL(routes.project(projectId), window.location.origin).toString()}
        />
      }
    >
      {state.error && !d ? (
        <ErrorBlock message={state.error} onRetry={state.reload} />
      ) : !d ? (
        <LoadingBlock rows={8} />
      ) : !d.project ? (
        <EmptyBlock title="Проект не найден">
          <a href={routes.projects()} className="text-sky-700 dark:text-sky-300 hover:underline">
            К проектам
          </a>
        </EmptyBlock>
      ) : (
        <Home d={d} projectId={projectId} now={props.now} onReload={state.reload} error={state.error} />
      )}
    </V2Page>
  );
}

function Home({ d, projectId, now, onReload, error }: { d: HomeData; projectId: string; now: string; onReload: () => void; error: string | null }) {
  const project = d.project!;
  // «Требуют помощи»: failed ∪ needsHuman, newest first.
  const [help, setHelp] = React.useState<GVariant[]>([]);
  React.useEffect(() => {
    const m = new Map<string, GVariant>();
    for (const v of [...d.failed.items, ...d.needsHuman.items]) m.set(v.id, v);
    setHelp([...m.values()].sort((a, b) => b.id.localeCompare(a.id)));
  }, [d]);
  const helpTotal = Math.max(d.failed.total, d.needsHuman.total, help.length);
  const onHelpChanged = (v: GVariant) => {
    // Resolved variants leave the block; keep the ones still needing a human.
    setHelp((list) => (v.status === "failed" || v.needsHuman ? list.map((x) => (x.id === v.id ? v : x)) : list.filter((x) => x.id !== v.id)));
  };

  const plans = d.contentPlans
    .filter((p) => p.isActive && p.nextRunAt)
    .sort((a, b) => (a.nextRunAt! < b.nextRunAt! ? -1 : 1))
    .slice(0, 5);
  const accounts = d.accountGroups.flatMap((g) => g.accounts);
  const c = project.counters;
  // «Запланировано»: the next variants queued on platforms / in OpenPost's sender.
  const scheduled = [...d.scheduled.items]
    .sort((a, b) => (a.platformScheduledAt ?? "").localeCompare(b.platformScheduledAt ?? ""))
    .slice(0, SCHEDULED_ON_HOME);

  return (
    <div className="space-y-4">
      {error && <ErrorBlock message={error} onRetry={onReload} />}
      {d.questions.length > 0 && (
        <section aria-label="Вопросы агента" className="space-y-2">
          {d.questions.map((q) => (
            <QuestionCard key={q.id} q={q} showTask onAnswered={onReload} />
          ))}
        </section>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Counter label="Заданий в работе" value={c.tasksOpen} href={routes.tasks(projectId) + "?status=open"} />
        <Counter label="Ждут согласования" value={c.pendingReview} href={routes.review(projectId)} tone={c.pendingReview ? "warning" : undefined} />
        <Counter label="Требуют помощи" value={c.needsHelp} href={routes.published(projectId) + "?status=failed"} tone={c.needsHelp ? "danger" : undefined} />
        <Counter label="Опубликовано за 7 дней" value={c.publishedLast7d} href={routes.published(projectId) + "?status=published"} />
      </div>

      <QuickTask projectId={projectId} groups={d.accountGroups} topics={d.topics} postTypes={d.postTypes} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {help.length > 0 && (
            <Section title="Требуют помощи" count={helpTotal} tone="danger" actions={<SeeAll href={routes.published(projectId) + "?status=needs_human"} />}>
              <ul className="divide-y">
                {help.map((v) => (
                  <li key={v.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {v.account ? <NetworkBadge network={v.account.socialNetwork} label={v.account.name} size="sm" /> : null}
                      <a href={routes.publication(projectId, v.publicationId, v.id)} className="min-w-0 truncate font-medium hover:underline">
                        {v.publication.name}
                      </a>
                      <VariantStatusBadge status={v.status} size="sm" className="ml-auto" />
                    </div>
                    {v.errorReason && (
                      <p className="mt-1 flex gap-1.5 text-sm text-red-800 dark:text-red-200">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {v.errorReason}
                      </p>
                    )}
                    <FailureActions variant={v} projectId={projectId} workers={d.workers} onChanged={onHelpChanged} className="mt-2" />
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title="Ждут согласования" count={d.reviewQueue.total} tone={d.reviewQueue.total ? "warning" : undefined} actions={<SeeAll href={routes.review(projectId)} />}>
            {d.reviewQueue.groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">Всё согласовано.</p>
            ) : (
              <ul className="divide-y">
                {d.reviewQueue.groups.flatMap((g) =>
                  g.variants.map((v) => (
                    <li key={v.id}>
                      <a href={routes.publication(projectId, g.publication.id, v.id)} className="flex items-center gap-3 py-2 hover:bg-muted/40">
                        {v.account && <NetworkIcon network={v.account.socialNetwork} size="md" />}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">
                            {g.publication.name}
                            {v.account ? <span className="font-normal text-muted-foreground"> · {v.account.name}</span> : null}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">{snippet(v.content, 100) || "без текста"}</span>
                        </span>
                        <span className="shrink-0 text-right text-xs text-muted-foreground">
                          {v.currentRevisionNumber != null && <span className="block">ревизия {v.currentRevisionNumber}</span>}
                          {v.waitingSince && <span className="block">{formatAgo(v.waitingSince, now)}</span>}
                        </span>
                      </a>
                    </li>
                  )),
                )}
              </ul>
            )}
          </Section>

          <Section title="Агент сейчас делает" count={d.working.total} actions={<SeeAll href={routes.tasks(projectId) + "?status=claimed"} />}>
            {d.working.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">Агенты сейчас ничего не делают.</p>
            ) : (
              <ul className="space-y-2">
                {d.working.items.map((t) => (
                  <li key={t.id}>
                    <a href={routes.task(projectId, t.id)} className="flex items-center gap-2 text-sm hover:underline">
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" aria-hidden />
                      <TaskTypeBadge type={t.type} size="sm" />
                      <span className="min-w-0 flex-1 truncate">{t.title}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t.workerName ? `${t.workerName} · ` : ""}
                        {formatAgo(t.claimedAt, now)}
                      </span>
                    </a>
                    <TaskProgressLine task={t} now={new Date()} className="mt-1 pl-6" />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        <div className="space-y-4">
          <Section title="Площадки" actions={<SeeAll href={routes.accounts(projectId)} />}>
            {accounts.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Площадок нет. <a href={routes.accounts(projectId)} className="text-sky-700 dark:text-sky-300 hover:underline">Добавить</a>
              </p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {accounts.map((a) => (
                  <li key={a.id} className="flex items-center gap-2">
                    <a href={routes.account(projectId, a.id)} className="flex min-w-0 flex-1 items-center gap-2 hover:underline">
                      <NetworkIcon network={a.socialNetwork} size="sm" decorative />
                      <span className={cn("min-w-0 flex-1 truncate", a.isActive === false && "text-muted-foreground")}>{a.name}</span>
                      {a.failedCount ? (
                        <span className="inline-flex items-center gap-1 text-xs text-red-700 dark:text-red-300">
                          <AlertTriangle className="h-3 w-3" aria-hidden /> ошибка
                        </span>
                      ) : a.lastPublishedAt ? (
                        <span className="text-xs text-muted-foreground">опубл. {formatAgo(a.lastPublishedAt, now)}</span>
                      ) : (
                        <span className="text-xs text-muted-foreground">{a.category === "listing" ? "карточка" : "ещё не было"}</span>
                      )}
                    </a>
                    {a.url ? (
                      <a
                        href={a.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Открыть на площадке"
                        aria-label={`Открыть ${a.name} на площадке`}
                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Запланировано" count={d.scheduled.total} actions={<SeeAll href={routes.published(projectId) + "?status=scheduled"} />}>
            {scheduled.length === 0 ? (
              <p className="text-sm text-muted-foreground">Запланированных постов нет.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {scheduled.map((v) => (
                  <li key={v.id}>
                    <a href={routes.publication(projectId, v.publicationId, v.id)} className="flex items-start gap-2 hover:underline">
                      {v.account ? (
                        <NetworkIcon network={v.account.socialNetwork} size="xs" decorative className="mt-0.5" />
                      ) : (
                        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">
                          {v.publication.name}
                          {v.account ? <span className="text-muted-foreground"> · {v.account.name}</span> : null}
                        </span>
                        <span className="text-xs text-blue-800 dark:text-blue-200">
                          {formatShortDateTime(v.platformScheduledAt)}
                          {v.publishMode === "agent" || v.publishMode === "openpost" ? (
                            <span className="text-muted-foreground"> · {SCHEDULED_WHERE[v.publishMode]}</span>
                          ) : null}
                        </span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Ближайшие запуски" actions={<SeeAll href={routes.plans(projectId)} />}>
            {plans.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Активных контент-планов нет. <a href={routes.plans(projectId)} className="text-sky-700 dark:text-sky-300 hover:underline">Настроить</a>
              </p>
            ) : (
              <ul className="space-y-2 text-sm">
                {plans.map((p) => (
                  <li key={p.id} className="flex items-start gap-2">
                    <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{p.name}</span>
                      <span className="text-xs text-muted-foreground">{formatShortDateTime(p.nextRunAt)}</span>
                    </span>
                    <span className="flex shrink-0 gap-0.5">
                      {p.accounts.slice(0, 4).map((a) => (
                        <NetworkIcon key={a.id} network={a.socialNetwork} size="xs" />
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Последние события" actions={<SeeAll href={`/project/${projectId}/notifications`} />}>
            {d.notifications.length === 0 ? (
              <p className="text-sm text-muted-foreground">Событий пока нет.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {d.notifications.map((n) => (
                  <li key={n.key}>
                    <a
                      href={n.taskId != null ? routes.task(n.projectId, n.taskId) : routes.publication(n.projectId, n.publicationId ?? "", n.variantId ?? undefined)}
                      className="block hover:underline"
                    >
                      <span className={cn("text-xs font-medium", n.kind === "publish_failed" || n.kind.startsWith("task_") ? "text-red-700 dark:text-red-300" : n.kind === "submitted" ? "text-amber-700 dark:text-amber-300" : "text-green-700 dark:text-green-300")}>
                        {NOTIFICATION_KIND_LABELS[n.kind] ?? n.kind}
                      </span>
                      <span className="ml-1.5 text-xs text-muted-foreground">{formatAgo(n.createdAt, now)}</span>
                      <span className="block truncate">
                        {n.taskId != null ? `${n.taskTitle ?? `Задание #${shortId(n.taskId)}`}${n.comment ? ` — ${n.comment}` : ""}` : n.publicationName}
                        {n.accountName ? ` · ${n.accountName}` : ""}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}

const SCHEDULED_ON_HOME = 5;

function Counter({ label, value, href, tone }: { label: string; value: number; href: string; tone?: "warning" | "danger" }) {
  return (
    <a
      href={href}
      className={cn(
        "rounded-xl border bg-card px-4 py-3 hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        tone === "warning" && "border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/40",
        tone === "danger" && "border-red-200 dark:border-red-800 bg-red-50/50 dark:bg-red-950/40",
      )}
    >
      <div className={cn("text-2xl font-semibold tabular-nums", tone === "danger" && "text-red-700 dark:text-red-300", tone === "warning" && "text-amber-800 dark:text-amber-200")}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </a>
  );
}

function SeeAll({ href }: { href: string }) {
  return (
    <a href={href} className="inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-300 hover:underline">
      Все <ArrowRight className="h-3 w-3" aria-hidden />
    </a>
  );
}

/** «Дать задание агенту»: быстрое задание generate (полная форма — /tasks/new). */
function QuickTask({
  projectId,
  groups,
  topics,
  postTypes,
}: {
  projectId: string;
  groups: AccountGroupData[];
  topics: GTopic[];
  postTypes: PostTypeRow[];
}) {
  const accounts = React.useMemo(() => groups.flatMap((g) => g.accounts), [groups]);
  const [text, setText] = React.useState("");
  const [postTypeId, setPostTypeId] = React.useState<string | null>(() => defaultPostType(postTypes)?.id ?? null);
  const [accountIds, setAccountIds] = React.useState<string[]>(() => {
    const def = defaultPostType(postTypes);
    return def ? typeAccountIds(def, accounts, { activeOnly: true }) : [];
  });
  const [prototypeId, setPrototypeId] = React.useState<string | null>(null);
  const [topicId, setTopicId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const topic = topics.find((t) => String(t.id) === topicId);
      const r = await gql<{ createTask: GTask }>(CREATE_TASK, {
        input: {
          projectId,
          type: "generate",
          instructions: text.trim(),
          accountIds,
          postTypeId,
          prototypeAccountId: prototypeInput(prototypeId, accountIds, accounts),
          topicId: topic ? topic.id : null,
          formats: topic?.formats.length ? topic.formats : null,
          variantFormats: channelFormats(accounts, accountIds, topic?.formats ?? [], {}, postTypes.find((type) => type.id === postTypeId)?.variantFormats),
        },
      });
      navigate(routes.task(projectId, r.createTask.id));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="rounded-xl border bg-card p-4">
      <label htmlFor="g3-quick-task" className="mb-2 block text-sm font-semibold">
        Дать задание агенту
      </label>
      <div className="flex gap-2">
        <Textarea
          id="g3-quick-task"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Расскажи про новое летнее меню, 3 фото блюд…"
          className="min-h-[2.75rem] flex-1 resize-y"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(e);
          }}
        />
        <Button type="submit" disabled={busy || !text.trim()} aria-label="Создать задание" className="self-end">
          {busy ? <Spinner /> : <Send aria-hidden />}
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1">
          <PlatformChooser
            projectId={projectId}
            postTypes={postTypes}
            accounts={accounts}
            postTypeId={postTypeId}
            value={accountIds}
            onChange={(next) => {
              setPostTypeId(next.postTypeId);
              setAccountIds(next.accountIds);
            }}
            compact
          />
          <div className="mt-2">
            <PrototypeSelect accounts={accounts} selected={accountIds} value={prototypeId} onChange={setPrototypeId} />
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor="g3-quick-topic" className="text-muted-foreground">
            Тема
          </label>
          <select id="g3-quick-topic" value={topicId} onChange={(e) => setTopicId(e.target.value)} className="h-8 rounded-md border border-input bg-background px-2 text-sm">
            <option value="">Без темы</option>
            {topics.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <a href={routes.newTask(projectId)} className="whitespace-nowrap text-xs text-sky-700 dark:text-sky-300 hover:underline">
            Подробная форма
          </a>
        </div>
      </div>
      {error && <ErrorBlock message={error} className="mt-3" />}
    </form>
  );
}
