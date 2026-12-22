import { Cpu } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Who did the work: harness (ACP agent) · model · thinking effort. OpenPost only records what the
 * runner reported (services/exec.ts on the server); titles come from the server's catalogue.
 * The runner itself is the worker (its name is shown next to it).
 */
export interface GExec {
  harness: string | null;
  model: string | null;
  effort: string | null;
  harnessTitle: string | null;
  modelTitle: string | null;
  effortTitle: string | null;
  label: string | null;
}

export const EXEC_FIELDS = `harness model effort harnessTitle modelTitle effortTitle label`;

export interface GRunnerInfo {
  name: string | null;
  host: string | null;
  version: string | null;
  defaultExec: GExec | null;
  reportedAt: string | null;
}

export interface GWorkerCapability {
  harness: string;
  harnessTitle: string;
  models: string[];
  efforts: string[];
}

export const RUNNER_FIELDS = `runner { name host version reportedAt defaultExec { ${EXEC_FIELDS} } } capabilities { harness harnessTitle models efforts }`;

function execText(exec: GExec): string {
  return exec.label || [exec.harnessTitle ?? exec.harness, exec.modelTitle ?? exec.model, exec.effortTitle ?? exec.effort].filter(Boolean).join(" · ");
}

/**
 * «Claude Code · Opus · Глубоко». With `missing` it says «модель не записана» instead of nothing
 * (for agent work done before the runner reported it).
 */
export function ExecBadge({
  exec,
  runner,
  missing,
  className,
}: {
  exec: GExec | null | undefined;
  /** The runner (worker) name, for the hint. */
  runner?: string | null;
  missing?: boolean;
  className?: string;
}) {
  if (!exec) {
    if (!missing) return null;
    return (
      <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)} title="Раннер не сообщил, на чём работал">
        <Cpu className="h-3 w-3" aria-hidden />
        модель не записана
      </span>
    );
  }
  const text = execText(exec);
  const hint = [runner ? `Раннер: ${runner}` : null, exec.harness ? `харнесс: ${exec.harness}` : null, exec.model ? `модель: ${exec.model}` : null, exec.effort ? `уровень: ${exec.effort}` : null]
    .filter(Boolean)
    .join("\n");
  return (
    <span
      className={cn("inline-flex max-w-full items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground", className)}
      title={hint}
      data-testid="exec-badge"
    >
      <Cpu className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}

/** «Claude Code (opus, sonnet) · Codex» — what a runner said it can run. */
export function capabilitiesText(caps: GWorkerCapability[] | null | undefined): string | null {
  if (!caps?.length) return null;
  return caps.map((c) => (c.models.length ? `${c.harnessTitle} (${c.models.join(", ")})` : c.harnessTitle)).join(" · ");
}
