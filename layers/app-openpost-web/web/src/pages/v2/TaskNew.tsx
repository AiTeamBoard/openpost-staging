/* 5. Новое задание (UI-v2 §5). Route /p/:projectId/tasks/new; prefill: ?type=&topicId=&postTypeId=&accountIds=1,2&title= */
import * as React from "react";
import { Link2, MapPin, Plus, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { navigate } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { routes } from "@/v2/routes";
import { isPast } from "@/v2/format";
import {
  ACCOUNT_FIELDS,
  errorText,
  gql,
  qId,
  qList,
  qStr,
  useGql,
  WORKER_FIELDS,
  type GMedia,
  type GMediaUploadInfo,
  type GTask,
  type GTopic,
  type GWorker,
} from "@/v2/g3/api";
import { AccountPicker, FormatPicker, ReferenceUploader, type AccountGroupData } from "@/v2/g3/pickers";
import { CREATE_TASK } from "@/v2/g3/tasks";
import { ChunkPicker } from "@/v2/chunks";
import { ChannelFormats, channelFormats, type FormatPicks } from "@/v2/channelFormats";
import { PlatformChooser, PrototypeSelect, prototypeInput, POST_TYPE_FIELDS, defaultPostType, typeAccountIds, type PostTypeRow } from "@/v2/postTypes";
import { CONNECTION_LABELS, ErrorBlock, LoadingBlock, Spinner } from "@/v2/g3/ui";

const DATA = `query G3TaskNew($projectId: ID!) {
  accountGroups(projectId: $projectId) { category accounts { ${ACCOUNT_FIELDS} } }
  topics(projectId: $projectId) { id name color prompt expectedOutput formats }
  postTypes(projectId: $projectId) { ${POST_TYPE_FIELDS} }
  workers { ${WORKER_FIELDS} }
  mediaUploadInfo(projectId: $projectId) { url method maxImageBytes maxVideoBytes allowedMimeTypes }
}`;

interface Data {
  accountGroups: AccountGroupData[];
  topics: GTopic[];
  postTypes: PostTypeRow[];
  workers: GWorker[];
  mediaUploadInfo: GMediaUploadInfo;
}

/** Types a human creates by hand. revise/publish come from review decisions (they need a variant). */
const TYPES = [
  { value: "generate", label: "Создать публикацию", hint: "Агент готовит посты под выбранные площадки и отправляет их на согласование.", icon: Sparkles },
  { value: "update_listing", label: "Обновить карточку", hint: "Агент обновляет карточку предприятия (2ГИС, Яндекс Карты, Google): часы, фото, описание.", icon: MapPin },
] as const;

export default function TaskNewPage(props: V2ServerProps) {
  const projectId = String(props.projectId ?? props.params.projectId);
  const q = props.query;
  const state = useGql<Data>(DATA, { projectId });

  const [type, setType] = React.useState<string>(qStr(q, "type") === "update_listing" ? "update_listing" : "generate");
  const [title, setTitle] = React.useState(qStr(q, "title"));
  const [brief, setBrief] = React.useState(qStr(q, "instructions"));
  const [topicId, setTopicId] = React.useState<string | null>(qId(q, "topicId"));
  const [accountIds, setAccountIds] = React.useState<string[]>(qList(q, "accountIds").map(String).filter(Boolean));
  const [postTypeId, setPostTypeId] = React.useState<string | null>(qId(q, "postTypeId"));
  const [prototypeId, setPrototypeId] = React.useState<string | null>(null);
  const [formats, setFormats] = React.useState<string[]>(qList(q, "formats"));
  const [chunkIds, setChunkIds] = React.useState<string[]>([]);
  // Without a prefill the project's default post type picks the platforms.
  const typesApplied = React.useRef(qList(q, "accountIds").length > 0 || qId(q, "postTypeId") != null);
  const [when, setWhen] = React.useState<"asap" | "at">("asap");
  const [publishAt, setPublishAt] = React.useState("");
  const [links, setLinks] = React.useState<string[]>([]);
  const [linkDraft, setLinkDraft] = React.useState("");
  const [refs, setRefs] = React.useState<GMedia[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [workerId, setWorkerId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [touched, setTouched] = React.useState(false);
  const formatsTouched = React.useRef(formats.length > 0);
  const [formatPicks, setFormatPicks] = React.useState<FormatPicks>({});

  const topic = state.data?.topics.find((t) => t.id === topicId) ?? null;
  React.useEffect(() => {
    // The topic suggests formats until the user picks their own.
    if (!formatsTouched.current) setFormats(topic?.formats ?? []);
  }, [topic]);

  const allAccounts = React.useMemo(() => (state.data?.accountGroups ?? []).flatMap((g) => g.accounts), [state.data]);
  React.useEffect(() => {
    if (typesApplied.current || !state.data) return;
    typesApplied.current = true;
    const def = defaultPostType(state.data.postTypes);
    if (def) {
      setPostTypeId(def.id);
      setAccountIds(typeAccountIds(def, allAccounts, { activeOnly: true }));
    }
  }, [state.data, allAccounts]);

  const groups = React.useMemo(() => {
    const g = state.data?.accountGroups ?? [];
    return type === "update_listing" ? g.filter((x) => x.category === "listing") : g;
  }, [state.data, type]);

  const workers = (state.data?.workers ?? []).filter(
    (w) => w.status !== "revoked" && (!w.allowedProjectIds.length || w.allowedProjectIds.includes(projectId)),
  );

  const addLink = () => {
    const v = linkDraft.trim();
    if (!v) return;
    if (!/^https?:\/\/\S+$/i.test(v)) {
      setError("Ссылка должна начинаться с http:// или https://");
      return;
    }
    setError(null);
    if (!links.includes(v)) setLinks([...links, v]);
    setLinkDraft("");
  };

  const problems: string[] = [];
  if (!title.trim() && !brief.trim()) problems.push("Опишите задание или укажите заголовок");
  if (type === "update_listing" && accountIds.length === 0) problems.push("Выберите карточку, которую нужно обновить");
  if (when === "at" && !publishAt) problems.push("Укажите дату и время публикации");
  if (when === "at" && publishAt && isPast(new Date(publishAt))) problems.push("Время публикации уже прошло");

  const typeFormats = state.data?.postTypes.find((item) => item.id === postTypeId)?.variantFormats;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (problems.length || uploading) return;
    const pendingLink = linkDraft.trim();
    const references = pendingLink && /^https?:\/\//i.test(pendingLink) && !links.includes(pendingLink) ? [...links, pendingLink] : links;
    setBusy(true);
    setError(null);
    try {
      const r = await gql<{ createTask: GTask }>(CREATE_TASK, {
        input: {
          projectId,
          type,
          title: title.trim() || null,
          instructions: brief.trim() || null,
          topicId,
          accountIds,
          postTypeId: type === "generate" ? postTypeId : null,
          prototypeAccountId: type === "generate" ? prototypeInput(prototypeId, accountIds, allAccounts) : null,
          formats: formats.length ? formats : null,
          chunkIds: chunkIds.length ? chunkIds : null,
          variantFormats: type === "generate" ? channelFormats(allAccounts, accountIds, topic?.formats ?? [], formatPicks, typeFormats) : null,
          publishAt: when === "at" && publishAt ? new Date(publishAt).toISOString() : null,
          references: references.length ? references : null,
          referenceMediaIds: refs.length ? refs.map((m) => m.id) : null,
          assignedWorkerId: workerId ? String(workerId) : null,
        },
      });
      navigate(routes.task(projectId, r.createTask.id));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const ids = { title: React.useId(), brief: React.useId(), topic: React.useId(), worker: React.useId(), at: React.useId(), link: React.useId() };

  return (
    <V2Page server={props} section="tasks" title="Новое задание">
      <div className="mx-auto max-w-3xl">
        <a href={routes.tasks(projectId)} className="mb-3 inline-block text-sm text-muted-foreground hover:underline">
          ← Задания
        </a>
        {state.error && !state.data ? (
          <ErrorBlock message={state.error} onRetry={state.reload} />
        ) : !state.data ? (
          <LoadingBlock rows={8} />
        ) : (
          <form onSubmit={submit} className="space-y-6 rounded-xl border bg-card p-5" noValidate>
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Что сделать</legend>
              <RadioGroup value={type} onValueChange={setType} className="grid gap-2 sm:grid-cols-2">
                {TYPES.map((t) => (
                  <label
                    key={t.value}
                    className={cn(
                      "flex cursor-pointer gap-3 rounded-lg border p-3 text-sm",
                      type === t.value ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/50",
                    )}
                  >
                    <RadioGroupItem value={t.value} className="mt-0.5" />
                    <span>
                      <span className="flex items-center gap-1.5 font-medium">
                        <t.icon className="h-4 w-4" aria-hidden /> {t.label}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{t.hint}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor={ids.brief}>Задание</Label>
              <Textarea
                id={ids.brief}
                rows={6}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="Что сделать и о чём. Например: расскажи про новое летнее меню, 3 фото блюд, акцент на сезонные ягоды."
              />
              <p className="text-xs text-muted-foreground">Укажите, нужны ли фото или видео. Промпт проекта агент получит сам.</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={ids.title}>Заголовок (необязательно)</Label>
              <Input id={ids.title} value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} placeholder="По умолчанию — первая строка задания" />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={ids.topic}>Тема</Label>
              <select
                id={ids.topic}
                value={topicId ?? ""}
                onChange={(e) => setTopicId(e.target.value ? e.target.value : null)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm sm:w-80"
              >
                <option value="">Без темы</option>
                {state.data.topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {topic && (topic.prompt || topic.expectedOutput) && (
                <div className="rounded-md bg-muted/60 p-3 text-xs">
                  {topic.prompt && (
                    <p>
                      <span className="font-medium">Промпт темы:</span> {topic.prompt}
                    </p>
                  )}
                  {topic.expectedOutput && (
                    <p className="mt-1">
                      <span className="font-medium">Ожидаемый результат:</span> {topic.expectedOutput}
                    </p>
                  )}
                </div>
              )}
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Площадки</legend>
              {type === "generate" ? (
                <PlatformChooser
                  projectId={projectId}
                  postTypes={state.data?.postTypes ?? []}
                  accounts={allAccounts}
                  postTypeId={postTypeId}
                  value={accountIds}
                  onChange={(next) => {
                    setPostTypeId(next.postTypeId);
                    setAccountIds(next.accountIds);
                  }}
                />
              ) : (
                <AccountPicker groups={groups} value={accountIds} onChange={setAccountIds} />
              )}
              {type === "generate" && <PrototypeSelect accounts={allAccounts} selected={accountIds} value={prototypeId} onChange={setPrototypeId} />}
              {type === "generate" && accountIds.length === 0 && (
                <p className="text-xs text-muted-foreground">Не выбрано: агент сам выберет одну площадку по описаниям.</p>
              )}
            </fieldset>

            {type === "generate" && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Формат по каналам</legend>
                <ChannelFormats
                  accounts={allAccounts}
                  selected={accountIds}
                  value={channelFormats(allAccounts, accountIds, topic?.formats ?? [], formatPicks, typeFormats)}
                  hint={postTypeId ? "Остальные форматы можно заполнить после согласования." : undefined}
                  onPick={(id, format) => setFormatPicks((p) => ({ ...p, [id]: format }))}
                />
              </fieldset>
            )}

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Чанки</legend>
              <ChunkPicker
                projectId={projectId}
                value={chunkIds}
                onChange={setChunkIds}
                target={{
                  accountIds:
                    type === "generate" && accountIds.length > 1
                      ? [prototypeId != null && accountIds.includes(prototypeId) ? prototypeId : accountIds[0]]
                      : accountIds,
                  topicId,
                  postTypeId: type === "generate" ? postTypeId : null,
                }}
                accountNames={Object.fromEntries(allAccounts.map((a) => [a.id, a.name]))}
                note={type === "generate" && accountIds.length > 1 ? "Для прототипа; следующие площадки получат и свои чанки." : undefined}
              />
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Состав</legend>
              <FormatPicker
                value={formats}
                onChange={(v) => {
                  formatsTouched.current = true;
                  setFormats(v);
                }}
              />
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Когда опубликовать</legend>
              <RadioGroup value={when} onValueChange={(v) => setWhen(v as "asap" | "at")} className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value="asap" /> Как можно скорее (после согласования)
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value="at" /> В указанное время
                </label>
              </RadioGroup>
              {when === "at" && (
                <Input
                  id={ids.at}
                  aria-label="Дата и время публикации"
                  type="datetime-local"
                  className="w-64"
                  value={publishAt}
                  onChange={(e) => setPublishAt(e.target.value)}
                />
              )}
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Референсы</legend>
              {links.length > 0 && (
                <ul className="space-y-1">
                  {links.map((l) => (
                    <li key={l} className="flex items-center gap-2 text-sm">
                      <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <a href={l} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate text-sky-700 dark:text-sky-300 hover:underline">
                        {l}
                      </a>
                      <Button type="button" size="icon" variant="ghost" className="h-7 w-7" aria-label={`Убрать ссылку ${l}`} onClick={() => setLinks(links.filter((x) => x !== l))}>
                        <X aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-2">
                <Input
                  id={ids.link}
                  aria-label="Ссылка-референс"
                  type="url"
                  placeholder="https://… (пример поста, статья, страница меню)"
                  value={linkDraft}
                  onChange={(e) => setLinkDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addLink();
                    }
                  }}
                />
                <Button type="button" variant="outline" onClick={addLink}>
                  <Plus aria-hidden /> Ссылка
                </Button>
              </div>
              <ReferenceUploader projectId={projectId} info={state.data.mediaUploadInfo} value={refs} onChange={setRefs} onBusy={setUploading} />
            </fieldset>

            <div className="space-y-1.5">
              <Label htmlFor={ids.worker}>Агент</Label>
              <select
                id={ids.worker}
                value={workerId}
                onChange={(e) => setWorkerId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm sm:w-80"
              >
                <option value="">Любой свободный агент</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} · {CONNECTION_LABELS[w.connection] ?? w.connection}
                    {w.status === "paused" ? " · пауза" : ""}
                  </option>
                ))}
              </select>
            </div>

            {touched && problems.length > 0 && (
              <ul role="alert" className="list-inside list-disc rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-2 text-sm text-amber-900 dark:text-amber-200">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {error && <ErrorBlock message={error} />}

            <div className="flex justify-end gap-2 border-t pt-4">
              <Button type="button" variant="outline" asChild>
                <a href={routes.tasks(projectId)}>Отмена</a>
              </Button>
              <Button type="submit" disabled={busy || uploading}>
                {busy && <Spinner />} Создать задание
              </Button>
            </div>
          </form>
        )}
      </div>
    </V2Page>
  );
}
