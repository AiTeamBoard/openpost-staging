// Screen 17 «Агенты» (UI-v2 §17): workers and their MCP keys. Agent G1.
import * as React from "react";
import { ExecBadge, capabilitiesText } from "@/v2/exec";
import { Bot, KeyRound, Loader2, MoreHorizontal, Pause, Play, Plus, RotateCw, ShieldOff, UserCheck, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { ToneBadge } from "@/components/v2";
import { cn } from "@/lib/utils";
import { V2Page, type V2ServerProps } from "@/v2/V2Page";
import { WORKER_STATUS_META } from "@/v2/statuses";
import { formatAgo, formatShortDateTime, shortId } from "@/v2/format";
import { useUrlEntity } from "@/v2/url";
import { errorText, gql, readError, useGql, WORKER_FIELDS, type IssuedKey, type WorkerRow } from "@/v2/g1/api";
import { ConfirmDialog, CopyField, EmptyState, ErrorState, Field, FormError, LoadingState } from "@/v2/g1/ui";

const QUERY = `query G1Workers { workers { ${WORKER_FIELDS} } projects { id name } }`;

interface AgentsData {
  workers: WorkerRow[];
  projects: Array<{ id: string; name: string }>;
}

const CONNECTION_META: Record<WorkerRow["connection"], { label: string; dot: string; text: string }> = {
  online: { label: "на связи", dot: "bg-emerald-500", text: "text-emerald-800 dark:text-emerald-200" },
  offline: { label: "не в сети", dot: "bg-slate-400", text: "text-slate-700 dark:text-slate-300" },
  never: { label: "не подключался", dot: "bg-slate-200 dark:bg-slate-700 ring-1 ring-slate-400", text: "text-muted-foreground" },
};

const STATUS_ICONS = { active: Play, paused: Pause, revoked: ShieldOff } as const;

function mcpAbsolute(url: string): string {
  if (typeof window === "undefined" || /^https?:\/\//.test(url)) return url;
  return `${window.location.origin}${url.startsWith("/") ? "" : "/"}${url}`;
}

// ---- issue / key dialogs -----------------------------------------------------------------

function IssueDialog({
  open,
  onOpenChange,
  projects,
  onIssued,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projects: AgentsData["projects"];
  onIssued: (k: IssuedKey) => void;
}) {
  const [name, setName] = React.useState("");
  const [scope, setScope] = React.useState<"all" | "some">("all");
  const [kind, setKind] = React.useState<"full" | "consult">("full");
  const [projectIds, setProjectIds] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  React.useEffect(() => {
    if (!open) return;
    setName("");
    setScope("all");
    setKind("full");
    setProjectIds([]);
    setError(null);
  }, [open]);
  const badField = error ? readError(error).field : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await gql<{ issueWorkerKey: IssuedKey }>(
        `mutation G1IssueKey($name: String!, $allowedProjectIds: [ID!], $scope: String) {
          issueWorkerKey(name: $name, allowedProjectIds: $allowedProjectIds, scope: $scope) { key header mcpUrl worker { ${WORKER_FIELDS} } }
        }`,
        { name: name.trim(), allowedProjectIds: scope === "all" ? [] : projectIds, scope: kind === "consult" ? "consult" : null },
      );
      onIssued(r.issueWorkerKey);
      onOpenChange(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Новый агент</DialogTitle>
            <DialogDescription>Агент подключается к OpenPost по MCP с этим ключом: берёт задания, готовит и публикует посты.</DialogDescription>
          </DialogHeader>
          <Field label="Имя" htmlFor="agent-name" hint="По раннеру — проекту или папке, которая берёт задания: smm-content, «smm-content — ноутбук Анны». Не по харнессу: Claude Code или Codex раннер может сменить.">
            <Input id="agent-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus aria-invalid={badField === "name" || undefined} />
          </Field>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Что может агент</legend>
            <RadioGroup value={kind} onValueChange={(v) => setKind(v as "full" | "consult")}>
              <label htmlFor="kind-full" className="flex items-start gap-2 text-sm">
                <RadioGroupItem id="kind-full" value="full" className="mt-0.5" />
                <span>Берёт задания: готовит и публикует посты</span>
              </label>
              <label htmlFor="kind-consult" className="flex items-start gap-2 text-sm">
                <RadioGroupItem id="kind-consult" value="consult" className="mt-0.5" />
                <span>
                  Только беседы: читает проект и отвечает ChatGPT в «Беседах»
                  <span className="block text-xs text-muted-foreground">Ничего не меняет и задания не берёт. Для раннера бесед devtools/consultRunner.ts.</span>
                </span>
              </label>
            </RadioGroup>
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Доступные проекты</legend>
            <RadioGroup value={scope} onValueChange={(v) => setScope(v as "all" | "some")}>
              <label htmlFor="scope-all" className="flex items-center gap-2 text-sm">
                <RadioGroupItem id="scope-all" value="all" /> Все мои проекты (и будущие)
              </label>
              <label htmlFor="scope-some" className="flex items-center gap-2 text-sm">
                <RadioGroupItem id="scope-some" value="some" /> Только выбранные
              </label>
            </RadioGroup>
            {scope === "some" && (
              <div className={cn("ml-6 space-y-1.5 rounded-md border p-3", badField === "allowedProjectIds" && "border-red-500")}>
                {projects.length === 0 && <p className="text-sm text-muted-foreground">Проектов нет</p>}
                {projects.map((p) => (
                  <label key={p.id} htmlFor={`agent-p-${p.id}`} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id={`agent-p-${p.id}`}
                      checked={projectIds.includes(p.id)}
                      onCheckedChange={(c) => setProjectIds((ids) => (c === true ? [...ids, p.id] : ids.filter((x) => x !== p.id)))}
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <FormError error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || (scope === "some" && projectIds.length === 0)}>
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="mr-1.5 h-4 w-4" aria-hidden />}
              Выдать ключ
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The plaintext key, shown exactly once. */
function KeyDialog({ issued, onClose }: { issued: IssuedKey | null; onClose: () => void }) {
  const [acknowledged, setAcknowledged] = React.useState(false);
  React.useEffect(() => setAcknowledged(false), [issued]);
  const mcpUrl = issued ? mcpAbsolute(issued.mcpUrl) : "";
  return (
    <Dialog open={!!issued} onOpenChange={(o) => !o && acknowledged && onClose()}>
      <DialogContent className="sm:max-w-xl" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Ключ агента «{issued?.worker.name}»</DialogTitle>
          <DialogDescription>
            Ключ показывается <strong>один раз</strong>. Скопируйте его в настройки агента сейчас: потом его можно будет только перевыпустить.
          </DialogDescription>
        </DialogHeader>
        {issued && (
          <div className="space-y-3">
            <CopyField id="issued-key" label="Ключ" value={issued.key} />
            <CopyField id="issued-header" label="Заголовок запроса" value={issued.header} />
            <CopyField id="issued-mcp" label="Адрес MCP" value={mcpUrl} />
            {issued.worker.scope === "consult" && (
              <CopyField
                id="issued-runner"
                label="Запуск раннера бесед (из папки OpenPost, CONSULT_WORKDIR — папка проекта)"
                value={`OPENPOST_URL=${mcpUrl.replace(/\/agent\/mcp$/, "")} OPENPOST_KEY=${issued.key} CONSULT_WORKDIR=/путь/к/проекту npx tsx devtools/consultRunner.ts`}
              />
            )}
            <p className="text-xs text-muted-foreground">Ключ передаётся только в заголовке Authorization, не в адресе.</p>
          </div>
        )}
        <DialogFooter className="items-center gap-3 sm:justify-between">
          <label htmlFor="key-ack" className="flex items-center gap-2 text-sm">
            <Checkbox id="key-ack" checked={acknowledged} onCheckedChange={(c) => setAcknowledged(c === true)} />
            Я сохранил ключ
          </label>
          <Button onClick={onClose} disabled={!acknowledged}>
            Готово
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- page --------------------------------------------------------------------------------

type PendingAction = { worker: WorkerRow; kind: "revoke" | "rotate" | "pause" };

export default function AgentsPage(props: V2ServerProps) {
  const { data, error, loading, reload, setData } = useGql<AgentsData>(QUERY, undefined, []);
  const [issueOpen, setIssueOpen] = React.useState(false);
  const [issued, setIssued] = React.useState<IssuedKey | null>(null);
  const [pending, setPending] = React.useState<PendingAction | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const workers = data?.workers ?? [];
  /** The «act in my name» dialog, addressed as /agents/agent/<id>. */
  const [delegating, setDelegating] = React.useState<WorkerRow | null>(null);
  const canDelegate = (w: WorkerRow) => w.status !== "revoked" && !w.scope && String(w.ownerId) === String(props.user.id);
  useUrlEntity("agent", data?.workers, delegating?.id ?? null, (w) => {
    if (canDelegate(w)) setDelegating(w);
  });

  const setActsForOwner = async (worker: WorkerRow, allowed: boolean) => {
    const r = await gql<{ setWorkerActsForOwner: WorkerRow }>(
      `mutation G1SetActsForOwner($id: ID!, $allowed: Boolean!) { setWorkerActsForOwner(id: $id, allowed: $allowed) { ${WORKER_FIELDS} } }`,
      { id: worker.id, allowed },
    );
    replaceWorker(r.setWorkerActsForOwner);
    toast.success(allowed ? `«${worker.name}» действует от вашего имени` : `«${worker.name}» больше не действует от вашего имени`);
  };
  const projectName = (id: string) => data?.projects.find((p) => p.id === id)?.name ?? `#${shortId(id)}`;

  const replaceWorker = (w: WorkerRow) => setData((d) => (d ? { ...d, workers: d.workers.map((x) => (x.id === w.id ? w : x)) } : d));

  const setStatus = async (worker: WorkerRow, status: WorkerRow["status"]) => {
    const r = await gql<{ setWorkerStatus: WorkerRow }>(
      `mutation G1SetWorkerStatus($id: ID!, $status: String!) { setWorkerStatus(id: $id, status: $status) { ${WORKER_FIELDS} } }`,
      { id: worker.id, status },
    );
    replaceWorker(r.setWorkerStatus);
    toast.success(`«${worker.name}»: ${WORKER_STATUS_META[status].label.toLowerCase()}`);
  };

  const activate = async (worker: WorkerRow) => {
    setBusyId(worker.id);
    try {
      await setStatus(worker, "active");
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusyId(null);
    }
  };

  const rotate = async (worker: WorkerRow) => {
    const r = await gql<{ rotateWorkerKey: IssuedKey }>(
      `mutation G1RotateKey($id: ID!) { rotateWorkerKey(id: $id) { key header mcpUrl worker { ${WORKER_FIELDS} } } }`,
      { id: worker.id },
    );
    replaceWorker(r.rotateWorkerKey.worker);
    setIssued(r.rotateWorkerKey);
  };

  const confirmTexts: Record<PendingAction["kind"], { title: string; body: string; label: string; destructive: boolean }> = {
    pause: {
      title: "Поставить агента на паузу?",
      body: "Ключ перестанет действовать, пока вы не возобновите агента. Задания, которые он уже взял, вернутся в очередь, когда истечёт аренда.",
      label: "Пауза",
      destructive: false,
    },
    revoke: {
      title: "Отозвать ключ агента?",
      body: "Агент сразу потеряет доступ к OpenPost. Вернуть этот ключ нельзя: для нового подключения выдайте новый ключ.",
      label: "Отозвать",
      destructive: true,
    },
    rotate: {
      title: "Перевыпустить ключ?",
      body: "Старый ключ перестанет работать сразу. Новый нужно будет вставить в настройки агента.",
      label: "Перевыпустить",
      destructive: true,
    },
  };

  return (
    <V2Page
      server={props}
      section="agents"
      title="Агенты"
      headerActions={
        <Button size="sm" onClick={() => setIssueOpen(true)}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Агент
        </Button>
      }
    >
      {loading && !data ? (
        <LoadingState label="Загружаем агентов…" />
      ) : error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : workers.length === 0 ? (
        <EmptyState
          icon={Bot}
          title="Агентов пока нет"
          description="Агент — это раннер: проект или папка на вашем компьютере или сервере, которая подключается по MCP, берёт задания и запускает для них харнесс (Claude Code, Codex, Antigravity) с нужной моделью. Выдайте раннеру ключ."
          action={
            <Button onClick={() => setIssueOpen(true)}>
              <KeyRound className="mr-1.5 h-4 w-4" aria-hidden /> Выдать ключ
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Имя</th>
                <th scope="col" className="px-3 py-2 font-medium">Раннер</th>
                <th scope="col" className="px-3 py-2 font-medium">Связь</th>
                <th scope="col" className="px-3 py-2 font-medium">Последний контакт</th>
                <th scope="col" className="px-3 py-2 font-medium">В работе</th>
                <th scope="col" className="px-3 py-2 font-medium">Проекты</th>
                <th scope="col" className="px-3 py-2 font-medium">Статус</th>
                <th scope="col" className="w-12 px-3 py-2">
                  <span className="sr-only">Действия</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {workers.map((w) => {
                const conn = CONNECTION_META[w.connection] ?? CONNECTION_META.never;
                const status = WORKER_STATUS_META[w.status] ?? WORKER_STATUS_META.active;
                const revoked = w.status === "revoked";
                return (
                  <tr key={w.id} className={cn("align-top", revoked && "text-muted-foreground")}>
                    <td className="px-3 py-3">
                      <div className="font-medium text-foreground">{w.name}</div>
                      <div className="font-mono text-xs text-muted-foreground">{w.keyPrefix}…</div>
                      {w.scope === "consult" && (
                        <div className="mt-1 text-xs text-muted-foreground" title="Читает проект и отвечает ChatGPT в «Беседах»; ничего не меняет">
                          только беседы
                        </div>
                      )}
                      {w.actsForOwner && !revoked && (
                        <div
                          className="mt-1 flex items-center gap-1 text-xs text-amber-800 dark:text-amber-200"
                          title="Может одобрять и отклонять посты, отвечать на вопросы агентов и входить в OpenPost как вы"
                        >
                          <UserCheck className="h-3 w-3" aria-hidden /> от моего имени
                        </div>
                      )}
                    </td>
                    <td className="max-w-[16rem] px-3 py-3">
                      <RunnerCell worker={w} />
                    </td>
                    <td className="px-3 py-3">
                      <span className={cn("inline-flex items-center gap-1.5", conn.text)}>
                        <span aria-hidden className={cn("h-2 w-2 rounded-full", conn.dot)} />
                        {conn.label}
                      </span>
                    </td>
                    <td className="px-3 py-3" title={w.lastSeenAt ? formatShortDateTime(w.lastSeenAt) : undefined}>
                      {w.lastSeenAt ? formatAgo(w.lastSeenAt, props.now) : "—"}
                    </td>
                    <td className="px-3 py-3 tabular-nums">{w.openTaskCount}</td>
                    <td className="px-3 py-3">
                      {w.allowedProjectIds.length === 0 ? (
                        <span>все</span>
                      ) : (
                        <span className="line-clamp-2">{w.allowedProjectIds.map(projectName).join(", ")}</span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <ToneBadge tone={status.tone} icon={STATUS_ICONS[w.status] ?? Play} label={status.label} title={status.hint} size="sm" />
                    </td>
                    <td className="px-3 py-3 text-right">
                      {!revoked && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Действия: ${w.name}`} disabled={busyId === w.id}>
                              {busyId === w.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <MoreHorizontal className="h-4 w-4" aria-hidden />}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {w.status === "paused" ? (
                              <DropdownMenuItem onSelect={() => void activate(w)}>
                                <Play className="mr-2 h-4 w-4" aria-hidden /> Возобновить
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem onSelect={() => setPending({ worker: w, kind: "pause" })}>
                                <Pause className="mr-2 h-4 w-4" aria-hidden /> Пауза
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onSelect={() => setPending({ worker: w, kind: "rotate" })}>
                              <RotateCw className="mr-2 h-4 w-4" aria-hidden /> Перевыпустить ключ
                            </DropdownMenuItem>
                            {canDelegate(w) && (
                              <DropdownMenuItem onSelect={() => setDelegating(w)}>
                                {w.actsForOwner ? <UserX className="mr-2 h-4 w-4" aria-hidden /> : <UserCheck className="mr-2 h-4 w-4" aria-hidden />}
                                {w.actsForOwner ? "Запретить действовать от моего имени" : "Разрешить действовать от моего имени"}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setPending({ worker: w, kind: "revoke" })} className="text-red-700 dark:text-red-300 focus:text-red-700 dark:focus:text-red-300">
                              <ShieldOff className="mr-2 h-4 w-4" aria-hidden /> Отозвать
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <IssueDialog
        open={issueOpen}
        onOpenChange={setIssueOpen}
        projects={data?.projects ?? []}
        onIssued={(k) => {
          setData((d) => (d ? { ...d, workers: [k.worker, ...d.workers.filter((w) => w.id !== k.worker.id)] } : d));
          setIssued(k);
        }}
      />

      <KeyDialog issued={issued} onClose={() => setIssued(null)} />

      <ConfirmDialog
        open={!!delegating}
        onOpenChange={(o) => !o && setDelegating(null)}
        title={
          delegating
            ? delegating.actsForOwner
              ? `Запретить «${delegating.name}» действовать от вашего имени?`
              : `Разрешить «${delegating.name}» действовать от вашего имени?`
            : ""
        }
        description={
          delegating?.actsForOwner ? (
            <p>Агент больше не сможет одобрять и отклонять посты и отвечать за вас. Его входы в веб закроются сразу. Уже одобренное останется одобренным.</p>
          ) : (
            <p>
              Агент сможет одобрять и отклонять посты, отвечать на вопросы других агентов и входить в OpenPost в браузере как вы — в своих
              проектах. Одобренное им публикуется так же, как одобренное вами. В истории поста будет видно, что это сделал агент.
            </p>
          )
        }
        confirmLabel={delegating?.actsForOwner ? "Запретить" : "Разрешить"}
        destructive={!delegating?.actsForOwner}
        onConfirm={async () => {
          if (delegating) await setActsForOwner(delegating, !delegating.actsForOwner);
        }}
      />

      <ConfirmDialog
        open={!!pending}
        onOpenChange={(o) => !o && setPending(null)}
        title={pending ? `${confirmTexts[pending.kind].title} «${pending.worker.name}»` : ""}
        description={pending ? <p>{confirmTexts[pending.kind].body}</p> : null}
        confirmLabel={pending ? confirmTexts[pending.kind].label : ""}
        destructive={pending ? confirmTexts[pending.kind].destructive : false}
        onConfirm={async () => {
          if (!pending) return;
          if (pending.kind === "rotate") await rotate(pending.worker);
          else await setStatus(pending.worker, pending.kind === "pause" ? "paused" : "revoked");
        }}
      />
    </V2Page>
  );
}

/** What the runner said about itself (workers.announce): project/folder, host, harnesses, own default. */
function RunnerCell({ worker }: { worker: WorkerRow }) {
  const runner = worker.runner;
  const caps = capabilitiesText(worker.capabilities);
  if (!runner && !caps) {
    return (
      <span className="text-xs text-muted-foreground" title="Раннер ещё не вызвал openpost.workers.announce">
        не сообщил о себе
      </span>
    );
  }
  return (
    <div className="space-y-1 text-xs">
      {runner?.name && (
        <div className="truncate text-foreground" title={[runner.name, runner.host, runner.version].filter(Boolean).join(" · ")}>
          {runner.name}
          {runner.host && <span className="text-muted-foreground"> · {runner.host}</span>}
        </div>
      )}
      {caps && <div className="line-clamp-2 text-muted-foreground" title={caps}>{caps}</div>}
      {runner?.defaultExec && (
        <div className="flex items-center gap-1 text-muted-foreground">
          <span>свой дефолт:</span>
          <ExecBadge exec={runner.defaultExec} runner={runner.name} />
        </div>
      )}
    </div>
  );
}
