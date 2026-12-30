/*
 * Content plans that offer ideas first: the numbers, the runner's skills, what a run is made with
 * (harness · model · effort) and the «Сгенерировать сейчас» dialog. Server: services/contentIdeas.ts.
 */
import * as React from "react";
import { Loader2, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { GExec, GRunnerInfo, GWorkerCapability } from "@/v2/exec";
import { shortId } from "@/v2/format";
import { routes } from "@/v2/routes";
import { gql, readError, useGql, type PlanRow } from "./api";
import { Field, FormError } from "./ui";

export const MAX_IDEAS = 30;
export const MAX_PICKS = 6;
/** What a new plan with a Telegram platform starts with. */
export const DEFAULT_IDEAS = 10;
export const DEFAULT_PICKS = 3;

export const isIdeasMode = (ideas: number, picks: number) => ideas > 1 || picks > 1;

export function ideaNumbersError(ideas: number, picks: number): string | null {
  if (!Number.isInteger(picks) || picks < 1 || picks > MAX_PICKS) return `Постов — от 1 до ${MAX_PICKS}`;
  if (!Number.isInteger(ideas) || ideas < picks || ideas > MAX_IDEAS) return `Идей — от ${picks} до ${MAX_IDEAS}`;
  return null;
}

// ---- what the runners can do ----------------------------------------------------------------

interface Catalog {
  harnesses: Array<{ key: string; title: string; models: Array<{ id: string; title: string }>; efforts: string[] }>;
  efforts: Array<{ id: string; title: string }>;
}

export interface RunWorker {
  id: string;
  name: string;
  connection: "online" | "offline" | "never";
  status: string;
  scope: string | null;
  allowedProjectIds: string[];
  runner: (Pick<GRunnerInfo, "name"> & { skills: Array<{ name: string; description: string | null }> }) | null;
  capabilities: GWorkerCapability[];
}

const OPTIONS_QUERY = `query G1RunOptions {
  execCatalog
  workers { id name connection status scope allowedProjectIds runner { name skills { name description } } capabilities { harness harnessTitle models efforts } }
}`;

export interface RunOptions {
  catalog: Catalog;
  /** Agents that take this project's tasks. */
  workers: RunWorker[];
  skills: Array<{ name: string; description: string | null }>;
}

export function useRunOptions(projectId: string): RunOptions {
  const { data } = useGql<{ execCatalog: Catalog; workers: RunWorker[] }>(OPTIONS_QUERY, undefined, []);
  return React.useMemo(() => {
    const workers = (data?.workers ?? []).filter(
      (w) => w.status === "active" && w.scope !== "consult" && (!w.allowedProjectIds.length || w.allowedProjectIds.includes(projectId)),
    );
    const skills = new Map<string, string | null>();
    for (const w of workers) for (const s of w.runner?.skills ?? []) skills.set(s.name, skills.get(s.name) ?? s.description);
    return {
      catalog: data?.execCatalog ?? { harnesses: [], efforts: [] },
      workers,
      skills: [...skills].map(([name, description]) => ({ name, description })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }, [data, projectId]);
}

// ---- harness · model · effort ---------------------------------------------------------------

/** "" = not chosen. */
export interface ExecDraft {
  harness: string;
  model: string;
  effort: string;
}

export const execDraft = (exec?: GExec | null): ExecDraft => ({ harness: exec?.harness ?? "", model: exec?.model ?? "", effort: exec?.effort ?? "" });

export function execInput(d: ExecDraft): { harness: string | null; model: string | null; effort: string | null } | null {
  return d.harness || d.model || d.effort ? { harness: d.harness || null, model: d.model || null, effort: d.effort || null } : null;
}

const AUTO = "auto";

function Choice({
  id,
  value,
  onChange,
  auto,
  options,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  auto: string;
  options: Array<{ id: string; title: string }>;
  disabled?: boolean;
}) {
  // A saved value the runners no longer announce stays selectable.
  const all = value && !options.some((o) => o.id === value) ? [...options, { id: value, title: value }] : options;
  return (
    <Select value={value || AUTO} onValueChange={(v) => onChange(v === AUTO ? "" : v)} disabled={disabled}>
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={AUTO}>{auto}</SelectItem>
        {all.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * What to make a run with. `inherit` — the plan's own choice, shown where nothing is chosen here.
 * Offers what the agents announced; before any announcement, the general catalogue.
 */
export function ExecPicker({
  idPrefix,
  value,
  onChange,
  options,
  inherit,
}: {
  idPrefix: string;
  value: ExecDraft;
  onChange: (v: ExecDraft) => void;
  options: RunOptions;
  inherit?: GExec | null;
}) {
  const { catalog, workers } = options;
  const announced = workers.flatMap((w) => w.capabilities ?? []);
  const harnesses = announced.length
    ? [...new Map(announced.map((c) => [c.harness, { id: c.harness, title: c.harnessTitle }])).values()]
    : catalog.harnesses.map((h) => ({ id: h.key, title: h.title }));
  const harness = value.harness || inherit?.harness || "";
  const known = catalog.harnesses.find((h) => h.key === harness);
  const modelIds = [...new Set(announced.filter((c) => c.harness === harness).flatMap((c) => c.models))];
  const models = modelIds.length
    ? modelIds.map((id) => ({ id, title: known?.models.find((m) => m.id === id)?.title ?? id }))
    : (known?.models ?? []);
  const auto = (planValue: string | null | undefined) => (planValue ? `План: ${planValue}` : "На усмотрение агента");
  const inheritedModel = !value.harness || value.harness === inherit?.harness ? (inherit?.modelTitle ?? inherit?.model) : null;

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Программа" htmlFor={`${idPrefix}-harness`}>
        <Choice
          id={`${idPrefix}-harness`}
          value={value.harness}
          onChange={(v) => onChange({ ...value, harness: v, model: "" })}
          auto={auto(inherit?.harnessTitle ?? inherit?.harness)}
          options={harnesses}
        />
      </Field>
      <Field label="Модель" htmlFor={`${idPrefix}-model`}>
        <Choice
          id={`${idPrefix}-model`}
          value={value.model}
          onChange={(v) => onChange({ ...value, model: v })}
          auto={inheritedModel ? auto(inheritedModel) : harness ? "На усмотрение агента" : "Сначала программа"}
          options={models}
          disabled={!harness}
        />
      </Field>
      <Field label="Усердие" htmlFor={`${idPrefix}-effort`}>
        <Choice
          id={`${idPrefix}-effort`}
          value={value.effort}
          onChange={(v) => onChange({ ...value, effort: v })}
          auto={auto(inherit?.effortTitle ?? inherit?.effort)}
          options={catalog.efforts}
        />
      </Field>
    </div>
  );
}

// ---- idea numbers ---------------------------------------------------------------------------

export function IdeaNumbers({
  idPrefix,
  ideas,
  picks,
  askIdeas,
  onChange,
}: {
  idPrefix: string;
  ideas: number;
  picks: number;
  askIdeas: boolean;
  onChange: (next: { ideas?: number; picks?: number; askIdeas?: boolean }) => void;
}) {
  const error = ideaNumbersError(ideas, picks);
  const number = (raw: string) => (raw === "" ? 0 : Math.trunc(Number(raw)));
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Сколько идей предложить" htmlFor={`${idPrefix}-ideas`}>
          <Input id={`${idPrefix}-ideas`} type="number" min={1} max={MAX_IDEAS} value={ideas || ""} onChange={(e) => onChange({ ideas: number(e.target.value) })} />
        </Field>
        <Field label="Сколько постов написать" htmlFor={`${idPrefix}-picks`}>
          <Input id={`${idPrefix}-picks`} type="number" min={1} max={MAX_PICKS} value={picks || ""} onChange={(e) => onChange({ picks: number(e.target.value) })} />
        </Field>
      </div>
      {error && <p className="text-xs text-red-700 dark:text-red-300">{error}</p>}
      <label htmlFor={`${idPrefix}-ask`} className="flex cursor-pointer items-start gap-2 text-sm">
        <Checkbox id={`${idPrefix}-ask`} className="mt-0.5" checked={askIdeas} onCheckedChange={(c) => onChange({ askIdeas: c === true })} />
        <span>
          Спрашивать меня, какие идеи взять
          <span className="block text-xs text-muted-foreground">
            {askIdeas
              ? "Придёт вопрос с идеями, догадка агента уже отмечена. Тексты он напишет только по выбранным."
              : "Агент выберет сам и напишет тексты; что отсеял, будет видно в следующих запусках."}
          </span>
        </span>
      </label>
    </div>
  );
}

// ---- skills ---------------------------------------------------------------------------------

export function SkillsPicker({ value, onChange, available }: { value: string[]; onChange: (v: string[]) => void; available: RunOptions["skills"] }) {
  const [typed, setTyped] = React.useState("");
  const add = (name: string) => {
    const clean = name.trim().replace(/^\//, "");
    if (clean && !value.includes(clean)) onChange([...value, clean]);
    setTyped("");
  };
  const rest = available.filter((s) => !value.includes(s.name));
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((name) => (
            <li key={name} className="inline-flex items-center gap-1 rounded-md border bg-muted/40 py-0.5 pl-2 pr-1 text-sm">
              <code>{name}</code>
              <button type="button" aria-label={`Убрать скил ${name}`} className="rounded p-0.5 hover:bg-accent" onClick={() => onChange(value.filter((x) => x !== name))}>
                <X className="h-3 w-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {rest.map((s) => (
            <Button key={s.name} type="button" variant="outline" size="sm" title={s.description ?? undefined} onClick={() => add(s.name)}>
              + {s.name}
            </Button>
          ))}
        </div>
      )}
      <Input
        id="plan-skills"
        value={typed}
        placeholder="Имя скила и Enter, например feed-ideas"
        className="sm:max-w-sm"
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => typed.trim() && add(typed)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          add(typed);
        }}
      />
    </div>
  );
}

// ---- «Сгенерировать сейчас» -------------------------------------------------------------------

const RUN = `mutation G1RunPlan($id: ID!, $input: PlanRunInput) { runPlanNow(id: $id, input: $input) { taskId ranAt } }`;

const ANY_WORKER = "any";

/** An unscheduled run: the plan as saved, with this run's numbers, wish and model. */
export function RunDialog({
  projectId,
  plan,
  onClose,
  onStarted,
}: {
  projectId: string;
  /** null = closed. */
  plan: PlanRow | null;
  onClose: () => void;
  onStarted: (taskId: string, plan: PlanRow) => void;
}) {
  return (
    <Dialog open={!!plan} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        {plan && <RunForm key={plan.id} projectId={projectId} plan={plan} onClose={onClose} onStarted={onStarted} />}
      </DialogContent>
    </Dialog>
  );
}

function RunForm({ projectId, plan, onClose, onStarted }: { projectId: string; plan: PlanRow; onClose: () => void; onStarted: (taskId: string, plan: PlanRow) => void }) {
  const options = useRunOptions(projectId);
  const [ideas, setIdeas] = React.useState(plan.ideas);
  const [picks, setPicks] = React.useState(plan.picks);
  const [askIdeas, setAsk] = React.useState(plan.askIdeas);
  const [note, setNote] = React.useState("");
  const [exec, setExec] = React.useState<ExecDraft>(() => execDraft(null));
  const [workerId, setWorker] = React.useState(ANY_WORKER);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const numbersError = ideaNumbersError(ideas, picks);
  const openTaskId = error && readError(error).code === "CONFLICT" ? readError(error).taskId : null;

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    if (numbersError) return;
    setBusy(true);
    setError(null);
    try {
      const input = {
        ideas,
        picks,
        askIdeas,
        note: note.trim() || null,
        exec: execInput(exec),
        workerId: workerId === ANY_WORKER ? null : workerId,
      };
      const r = await gql<{ runPlanNow: { taskId: string } }>(RUN, { id: plan.id, input });
      onStarted(r.runPlanNow.taskId, plan);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={start} className="space-y-4">
      <DialogHeader>
        <DialogTitle>Сгенерировать сейчас</DialogTitle>
        <DialogDescription>Внеплановый запуск «{plan.name}» с сохранёнными настройками плана. Расписание не меняется.</DialogDescription>
      </DialogHeader>

      <IdeaNumbers
        idPrefix="run"
        ideas={ideas}
        picks={picks}
        askIdeas={askIdeas}
        onChange={(next) => {
          if (next.ideas !== undefined) setIdeas(next.ideas);
          if (next.picks !== undefined) setPicks(next.picks);
          if (next.askIdeas !== undefined) setAsk(next.askIdeas);
        }}
      />

      <Field label="Пожелание к этому запуску" htmlFor="run-note" hint="Необязательно. Например: «без праздников» или «упор на доставку».">
        <Textarea id="run-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>

      <ExecPicker idPrefix="run" value={exec} onChange={setExec} options={options} inherit={plan.exec} />

      <Field label="Кто выполнит" htmlFor="run-worker">
        <Select value={workerId} onValueChange={setWorker}>
          <SelectTrigger id="run-worker" className="sm:max-w-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_WORKER}>Любой свободный агент</SelectItem>
            {options.workers.map((w) => (
              <SelectItem key={w.id} value={w.id}>
                {w.name}
                {w.connection === "online" ? " · на связи" : " · не на связи"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {openTaskId ? (
        <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
          Прошлый запуск этого плана ещё не закончен:{" "}
          <a href={routes.task(projectId, openTaskId)} className="font-medium underline">
            задание #{shortId(openTaskId)}
          </a>
          . Дождитесь его (или ответьте на вопрос агента) либо отмените задание.
        </p>
      ) : (
        <FormError error={error} />
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Отмена
        </Button>
        <Button type="submit" disabled={busy || !!numbersError}>
          {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Play className="mr-1.5 h-4 w-4" aria-hidden />}
          Запустить
        </Button>
      </DialogFooter>
    </form>
  );
}
