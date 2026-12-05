/*
 * Dev-only showcase of the shared v2 components with fixtures (route /v2/kit, registered only
 * outside production in layers/app-openpost-web/index.ts).
 */
import * as React from "react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AppShellV2,
  ApprovalBar,
  CategoryBadge,
  CharCounter,
  LimitWarnings,
  NetworkBadge,
  NetworkIcon,
  PostPreview,
  PostPreviewPanel,
  PreviewModeToggle,
  ReviewTimeline,
  RevisionDiff,
  TaskStatusBadge,
  TaskTypeBadge,
  VariantStatusBadge,
  type ApprovalBarProps,
} from "@/components/v2";
import {
  ACCOUNT_CATEGORIES,
  SOCIAL_NETWORKS,
  TASK_STATUSES,
  TASK_TYPES,
  VARIANT_STATUSES,
  type PreviewMode,
  type SocialNetwork,
  type VariantDTO,
} from "@/v2/types";
import { checkLimits, effectiveTextLimit, networkMeta, NETWORK_META } from "@/v2/networks";
import {
  ARTICLE_TEXT,
  ARTICLE_TITLE,
  CAPTION_OVER_TEXT,
  FIXTURE_ACCOUNT,
  FIXTURE_EVENTS,
  FIXTURE_MEDIA,
  FIXTURE_MEDIA_BY_ID,
  FIXTURE_NOTIFICATIONS,
  FIXTURE_NOW,
  FIXTURE_PROJECTS,
  FIXTURE_REVISIONS,
  FIXTURE_USER_NAMES,
  FIXTURE_WORKER_NAMES,
  LONG_TEXT,
  SHORT_TEXT,
  fixtureVariant,
  mediaFor,
} from "@/v2/fixtures";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Section({ id, title, children, description }: { id: string; title: string; description?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-4 scroll-mt-4" id={id}>
      <div>
        <h2 id={`${id}-title`} className="text-lg font-semibold">
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function Card({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`space-y-3 rounded-xl border bg-card p-4 ${className ?? ""}`}>
      {title && <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>}
      {children}
    </div>
  );
}

// ---- previews ----------------------------------------------------------------------------

const PREVIEW_CASES: Array<{ title: string; network: SocialNetwork; content: string; postTitle?: string; mediaIds: string[] }> = [
  { title: "Telegram: альбом из 3 фото", network: "telegram", content: SHORT_TEXT, mediaIds: ["101", "102", "103"] },
  { title: "Telegram: подпись длиннее 1024 при медиа", network: "telegram", content: CAPTION_OVER_TEXT, mediaIds: ["101"] },
  { title: "VK: длинный текст, 12 фото (лимит 10)", network: "vk", content: LONG_TEXT, mediaIds: ["101", "102", "103", "104", "105", "101", "102", "103", "104", "105", "101", "102"] },
  { title: "OK: пост группы", network: "ok", content: LONG_TEXT, mediaIds: ["103", "104"] },
  { title: "Дзен: статья", network: "dzen", content: ARTICLE_TEXT, postTitle: ARTICLE_TITLE, mediaIds: ["103", "101"] },
  { title: "VC: статья без заголовка", network: "vc", content: ARTICLE_TEXT, mediaIds: [] },
  { title: "YouTube Shorts: видео", network: "youtube", content: SHORT_TEXT, postTitle: "Летнее меню за 30 секунд", mediaIds: ["106"] },
  { title: "YouTube Shorts: нет видео", network: "youtube", content: SHORT_TEXT, mediaIds: ["101"] },
  { title: "2ГИС: карточка организации", network: "twogis", content: SHORT_TEXT, postTitle: "Летнее меню", mediaIds: ["103", "101", "102", "104"] },
  { title: "Яндекс Карты: без фото", network: "yandex_maps", content: LONG_TEXT, mediaIds: [] },
  { title: "X: больше 280 символов", network: "twitter", content: LONG_TEXT, mediaIds: ["102"] },
  { title: "Instagram: без медиа", network: "instagram", content: SHORT_TEXT, mediaIds: [] },
];

function PreviewPlayground() {
  const [network, setNetwork] = React.useState<SocialNetwork>("telegram");
  const [content, setContent] = React.useState(SHORT_TEXT);
  const [title, setTitle] = React.useState("");
  const [mediaCount, setMediaCount] = React.useState(2);
  const media = React.useMemo(
    () => Array.from({ length: mediaCount }, (_, i) => FIXTURE_MEDIA_BY_ID[FIXTURE_MEDIA[i % FIXTURE_MEDIA.length].id]),
    [mediaCount],
  );
  const issues = checkLimits(network, { content, title, media });
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="space-y-3">
        <div className="grid gap-1.5">
          <Label htmlFor="pg-network">Площадка</Label>
          <select
            id="pg-network"
            value={network}
            onChange={(e) => setNetwork(e.target.value as SocialNetwork)}
            className="h-10 rounded-md border bg-background px-3 text-sm"
          >
            {SOCIAL_NETWORKS.map((n) => (
              <option key={n} value={n}>
                {NETWORK_META[n].label}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pg-title">Заголовок</Label>
          <Input id="pg-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="pg-text">Текст</Label>
            <CharCounter text={content} limit={effectiveTextLimit(network, media.length > 0)} />
          </div>
          <Textarea id="pg-text" rows={8} value={content} onChange={(e) => setContent(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pg-media">Медиа: {mediaCount}</Label>
          <input id="pg-media" type="range" min={0} max={14} value={mediaCount} onChange={(e) => setMediaCount(Number(e.target.value))} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setContent(SHORT_TEXT)}>
            Короткий
          </Button>
          <Button size="sm" variant="outline" onClick={() => setContent(LONG_TEXT)}>
            Длинный
          </Button>
          <Button size="sm" variant="outline" onClick={() => setContent(CAPTION_OVER_TEXT)}>
            1300 символов
          </Button>
          <Button size="sm" variant="outline" onClick={() => setContent("<p>HTML из v1: <b>жирный</b></p><p>второй абзац</p>")}>
            HTML
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Предупреждения в редакторе (тот же checkLimits):</p>
        <LimitWarnings issues={issues} />
      </div>
      <PostPreviewPanel network={network} content={content} title={title} media={media} account={FIXTURE_ACCOUNT} date="2026-12-01T07:00:00.000Z" />
    </div>
  );
}

// ---- approval ----------------------------------------------------------------------------

function useActionLog() {
  const [log, setLog] = React.useState<string[]>([]);
  const push = React.useCallback((line: string) => {
    setLog((l) => [line, ...l].slice(0, 12));
    toast(line);
  }, []);
  return { log, push };
}

function ApprovalDemo({ label, initial, dirty, failApprove, push }: { label: string; initial: VariantDTO; dirty?: boolean; failApprove?: boolean; push: (s: string) => void }) {
  const [variant, setVariant] = React.useState(initial);
  const [isDirty, setDirty] = React.useState(!!dirty);
  const set = (status: VariantDTO["status"]) => setVariant((v) => ({ ...v, status }));

  const handlers: Partial<ApprovalBarProps> = {
    onApprove: async ({ variantId, expectedRevisionId }) => {
      await sleep(500);
      if (failApprove) throw new Error("Ревизия изменилась, пока вы смотрели. Обновите страницу.");
      push(`approve(variant=${variantId}, expectedRevisionId=${expectedRevisionId})`);
      set("approved");
    },
    onRequestChanges: async ({ variantId, comment }) => {
      await sleep(400);
      push(`requestChanges(variant=${variantId}, comment="${comment}")`);
      set("changes_requested");
    },
    onReject: async ({ variantId, comment, redo }) => {
      await sleep(400);
      push(`reject(variant=${variantId}, comment=${comment ? `"${comment}"` : "—"}, redo=${redo})`);
      set(redo ? "generating" : "rejected");
    },
    onRevokeApproval: async ({ variantId, comment }) => {
      await sleep(400);
      push(`revokeApproval(variant=${variantId}, comment=${comment ? `"${comment}"` : "—"})`);
      set("pending_review");
    },
    onSave: async ({ variantId }) => {
      await sleep(400);
      push(`save(variant=${variantId}) → новая ревизия`);
      setDirty(false);
      setVariant((v) => ({ ...v, status: "pending_review", currentRevisionNumber: (v.currentRevisionNumber ?? 0) + 1 }));
    },
    onSaveAndApprove: async ({ variantId }) => {
      await sleep(400);
      push(`saveAndApprove(variant=${variantId})`);
      setDirty(false);
      setVariant((v) => ({ ...v, status: "approved", currentRevisionNumber: (v.currentRevisionNumber ?? 0) + 1 }));
    },
    onSubmitForReview: async ({ variantId }) => {
      await sleep(300);
      push(`submitForReview(variant=${variantId})`);
      set("pending_review");
    },
  };

  return (
    <Card title={label} className="p-0 [&>h3]:px-4 [&>h3]:pt-4">
      <div className="flex flex-wrap items-center gap-2 px-4 text-xs text-muted-foreground">
        <span>Сброс:</span>
        <Button size="sm" variant="ghost" className="h-7" onClick={() => { setVariant(initial); setDirty(!!dirty); }}>
          исходное
        </Button>
        <Button size="sm" variant="ghost" className="h-7" onClick={() => setDirty((d) => !d)}>
          правка: {isDirty ? "есть" : "нет"}
        </Button>
      </div>
      <ApprovalBar variant={variant} networkLabel="VK" dirty={isDirty} now={FIXTURE_NOW} {...handlers} className="rounded-b-xl" />
    </Card>
  );
}

// ---- page --------------------------------------------------------------------------------

export default function KitPage() {
  const [mode, setMode] = React.useState<PreviewMode>("mobile");
  const [selectedRevisionId, setSelectedRevisionId] = React.useState<string>("9002");
  const { log, push } = useActionLog();
  const [notifications, setNotifications] = React.useState(FIXTURE_NOTIFICATIONS);

  const selectedIdx = FIXTURE_REVISIONS.findIndex((r) => r.id === selectedRevisionId);
  const after = FIXTURE_REVISIONS[selectedIdx] ?? FIXTURE_REVISIONS[0];
  const before = selectedIdx > 0 ? FIXTURE_REVISIONS[selectedIdx - 1] : null;

  return (
    <AppShellV2
      projects={FIXTURE_PROJECTS}
      currentProjectId="1"
      activeSection="review"
      counts={{ tasks: 2, review: 5, published: 1 }}
      title="UI kit v2"
      headerActions={<PreviewModeToggle value={mode} onChange={setMode} />}
      notifications={notifications}
      user={{ name: "Иван Иванов", email: "ivan@example.com" }}
      now={FIXTURE_NOW}
      onNavigate={(href) => toast(`Переход: ${href}`)}
      onCreateProject={() => toast("Новый проект")}
      onNotificationClick={(n) => {
        setNotifications((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
        toast(`Переход: ${n.href}`);
      }}
      onMarkAllNotificationsRead={() => setNotifications((list) => list.map((x) => ({ ...x, read: true })))}
      onLogout={() => toast("Выход")}
    >
      <div className="mx-auto max-w-6xl space-y-10 pb-16">
        <nav aria-label="Разделы кита" className="flex flex-wrap gap-3 text-sm">
          {[
            ["statuses", "Статусы"],
            ["networks", "Площадки"],
            ["previews", "Предпросмотры"],
            ["playground", "Песочница"],
            ["approval", "Согласование"],
            ["history", "История"],
          ].map(([id, label]) => (
            <a key={id} href={`#${id}`} className="text-sky-700 dark:text-sky-300 hover:underline">
              {label}
            </a>
          ))}
        </nav>

        <Section id="statuses" title="Статусы" description="VariantStatusBadge, TaskStatusBadge, TaskTypeBadge">
          <Card title="Вариант (md / sm / только иконка / подсказка)">
            <div className="space-y-2">
              {VARIANT_STATUSES.map((s) => (
                <div key={s} className="flex flex-wrap items-center gap-3">
                  <code className="w-36 text-xs text-muted-foreground">{s}</code>
                  <VariantStatusBadge status={s} />
                  <VariantStatusBadge status={s} size="sm" />
                  <VariantStatusBadge status={s} iconOnly />
                  <VariantStatusBadge status={s} showHint size="sm" />
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-3 border-t pt-2">
                <code className="w-36 text-xs text-muted-foreground">scheduled · agent</code>
                <VariantStatusBadge status="scheduled" publishMode="agent" showHint size="sm" />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <code className="w-36 text-xs text-muted-foreground">scheduled · openpost</code>
                <VariantStatusBadge status="scheduled" publishMode="openpost" showHint size="sm" />
              </div>
            </div>
          </Card>
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Задание: статус">
              <div className="flex flex-wrap gap-2">
                {TASK_STATUSES.map((s) => (
                  <TaskStatusBadge key={s} status={s} />
                ))}
              </div>
            </Card>
            <Card title="Задание: тип">
              <div className="flex flex-wrap gap-2">
                {TASK_TYPES.map((t) => (
                  <TaskTypeBadge key={t} type={t} />
                ))}
              </div>
            </Card>
          </div>
        </Section>

        <Section id="networks" title="Площадки" description="NetworkIcon, NetworkBadge, CategoryBadge — буквенные значки, не логотипы">
          <Card title="NetworkIcon (xs → xl)">
            <div className="flex flex-wrap items-end gap-3">
              {SOCIAL_NETWORKS.map((n) => (
                <div key={n} className="flex flex-col items-center gap-1">
                  <div className="flex items-end gap-1">
                    <NetworkIcon network={n} size="xs" />
                    <NetworkIcon network={n} size="md" />
                    <NetworkIcon network={n} size="xl" />
                  </div>
                  <code className="text-[10px] text-muted-foreground">{n}</code>
                </div>
              ))}
            </div>
          </Card>
          <Card title="NetworkBadge + статус варианта (чипы на карточке публикации)">
            <div className="flex flex-wrap gap-2">
              {SOCIAL_NETWORKS.map((n, i) => (
                <NetworkBadge key={n} network={n} status={VARIANT_STATUSES[i % VARIANT_STATUSES.length]} size={i % 2 ? "sm" : "md"} />
              ))}
              <NetworkBadge network="vk" label="RestoApp ВК" selected />
            </div>
          </Card>
          <Card title="CategoryBadge">
            <div className="flex flex-wrap gap-2">
              {ACCOUNT_CATEGORIES.map((c) => (
                <CategoryBadge key={c} category={c} />
              ))}
              {ACCOUNT_CATEGORIES.map((c) => (
                <CategoryBadge key={`${c}-p`} category={c} plural size="sm" />
              ))}
            </div>
            <ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
              {SOCIAL_NETWORKS.map((n) => (
                <li key={n} className="flex items-center gap-1.5">
                  <NetworkIcon network={n} size="xs" decorative /> {networkMeta(n).label} — {networkMeta(n).category}, превью «{networkMeta(n).preview}»
                </li>
              ))}
            </ul>
          </Card>
        </Section>

        <Section id="previews" title="Предпросмотры" description="PostPreview: переключатель мобильный / десктоп — в шапке">
          <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
            {PREVIEW_CASES.map((c) => (
              <Card key={c.title} title={c.title}>
                <PostPreview
                  network={c.network}
                  content={c.content}
                  title={c.postTitle}
                  media={mediaFor(c.mediaIds)}
                  mode={mode}
                  account={FIXTURE_ACCOUNT}
                  date="2026-12-01T07:00:00.000Z"
                />
              </Card>
            ))}
          </div>
        </Section>

        <Section id="playground" title="Песочница предпросмотра" description="PostPreviewPanel + checkLimits + CharCounter">
          <Card>
            <PreviewPlayground />
          </Card>
        </Section>

        <Section id="approval" title="Согласование" description="ApprovalBar. Действия меняют локальное состояние и пишутся в лог.">
          <div className="space-y-4">
            <ApprovalDemo label="На согласовании, время ещё не наступило" initial={fixtureVariant()} push={push} />
            <ApprovalDemo
              label="На согласовании, время публикации прошло (модал при утверждении)"
              initial={fixtureVariant({ id: "511", scheduledAt: "2026-11-30T08:00:00.000Z" })}
              push={push}
            />
            <ApprovalDemo label="Утвердить падает с ошибкой (CONFLICT)" initial={fixtureVariant({ id: "512" })} failApprove push={push} />
            <ApprovalDemo label="Утверждено → можно отозвать" initial={fixtureVariant({ id: "513", status: "approved", approvedRevisionId: "9003" })} push={push} />
            <ApprovalDemo
              label="Запланировано на площадке агентом → отозвать (будет задание «Снять с площадки»)"
              initial={fixtureVariant({ id: "517", status: "scheduled", approvedRevisionId: "9003", platformScheduledAt: "2026-12-01T07:00:00.000Z", publishMode: "agent" })}
              push={push}
            />
            <ApprovalDemo
              label="Запланировано в очереди OpenPost → отозвать"
              initial={fixtureVariant({ id: "518", status: "scheduled", approvedRevisionId: "9003", platformScheduledAt: "2026-12-01T07:00:00.000Z", publishMode: "openpost" })}
              push={push}
            />
            <ApprovalDemo label="На доработке" initial={fixtureVariant({ id: "514", status: "changes_requested" })} push={push} />
            <ApprovalDemo label="Пост вручную: черновик с правкой" initial={fixtureVariant({ id: "515", status: "draft", currentRevisionNumber: 1 })} dirty push={push} />
            <ApprovalDemo label="Опубликовано (всё недоступно)" initial={fixtureVariant({ id: "516", status: "published" })} push={push} />
          </div>
          <Card title="Лог вызовов">
            {log.length === 0 ? (
              <p className="text-sm text-muted-foreground">Пока ничего. Горячие клавиши A / R работают на странице редактора (prop hotkeys).</p>
            ) : (
              <ol className="space-y-1 font-mono text-xs">
                {log.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ol>
            )}
          </Card>
        </Section>

        <Section id="history" title="История версий" description="ReviewTimeline + RevisionDiff. Клик по «Ревизия N» показывает разницу с предыдущей.">
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <Card title="Журнал">
              <ReviewTimeline
                events={FIXTURE_EVENTS}
                revisions={FIXTURE_REVISIONS}
                userNames={FIXTURE_USER_NAMES}
                workerNames={FIXTURE_WORKER_NAMES}
                selectedRevisionId={selectedRevisionId}
                onSelectRevision={setSelectedRevisionId}
              />
            </Card>
            <div className="space-y-4">
              <RevisionDiff
                before={before}
                after={after}
                mediaById={FIXTURE_MEDIA_BY_ID}
                authorLabel={(r) =>
                  r.authorType === "agent" ? FIXTURE_WORKER_NAMES[7] : r.authorType === "user" ? FIXTURE_USER_NAMES[1] : undefined
                }
              />
              <Card title={`Предпросмотр ревизии ${after.number}`}>
                <PostPreview network="vk" content={after.content} media={mediaFor(after.mediaIds)} mode={mode} account={FIXTURE_ACCOUNT} />
              </Card>
            </div>
          </div>
        </Section>
      </div>
    </AppShellV2>
  );
}
