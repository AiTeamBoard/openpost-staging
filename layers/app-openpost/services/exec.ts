/**
 * Execution profile: which harness (ACP agent), which model inside it and how hard it thinks.
 * The runner is not part of it — the runner is the worker (the key).
 *
 * OpenPost never runs a model. It records what a runner actually used (`agent_tasks.exec`,
 * `variant_revisions.exec`) and what a runner says it can run (`agent_workers.capabilities`).
 *
 * The catalogue is the same vocabulary as Agentiz (`/prj/agentiz-worker-live/layers/app-agentiz/
 * lib/harnessCatalog.ts`) — copied, keep the two in step. It is **advisory UI vocabulary**, not a
 * whitelist: an unknown harness or model id is accepted and shown as is.
 */

export const EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type Effort = (typeof EFFORTS)[number];

export const EFFORT_TITLES: Record<Effort, string> = {
  low: "Быстро",
  medium: "Обычно",
  high: "Глубоко",
  xhigh: "Максимально",
};

export interface ExecProfile {
  harness: string | null;
  model: string | null;
  effort: Effort | null;
}

export interface HarnessModel {
  id: string;
  title: string;
}

export interface HarnessProfile {
  key: string;
  title: string;
  models: HarnessModel[];
  efforts: Effort[];
}

export const HARNESSES: HarnessProfile[] = [
  {
    key: "claude",
    title: "Claude Code",
    models: [
      { id: "opus", title: "Opus" },
      { id: "opus[1m]", title: "Opus (1M контекста)" },
      { id: "sonnet", title: "Sonnet" },
      { id: "haiku", title: "Haiku" },
    ],
    efforts: [...EFFORTS],
  },
  {
    key: "codex",
    title: "Codex",
    models: [
      { id: "gpt-5.6", title: "GPT-5.6" },
      { id: "gpt-5.5", title: "GPT-5.5" },
      { id: "gpt-5.4", title: "GPT-5.4" },
      { id: "gpt-5.4-mini", title: "GPT-5.4 Mini" },
    ],
    efforts: [...EFFORTS],
  },
  {
    // Antigravity: the model id carries the thinking level as its suffix; the runner maps effort onto it.
    key: "agy",
    title: "Antigravity",
    models: [
      { id: "gemini-4-hydrogen-high", title: "Gemini 4 Hydrogen (High)" },
      { id: "gemini-4-hydrogen-xhigh", title: "Gemini 4 Hydrogen (XHigh)" },
      { id: "gemini-4-hydrogen-medium", title: "Gemini 4 Hydrogen (Medium)" },
      { id: "gemini-4-hydrogen-low", title: "Gemini 4 Hydrogen (Low)" },
    ],
    efforts: [...EFFORTS],
  },
];

/** Same rule as Agentiz `HARNESS_KEY_PATTERN`. */
export const HARNESS_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_MODEL = 200;
const MAX_TEXT = 255;

export class ExecInputError extends Error {}

export function harnessTitle(key: string | null | undefined): string | null {
  if (!key) return null;
  return HARNESSES.find((h) => h.key === key)?.title ?? key;
}

export function modelTitle(harness: string | null | undefined, model: string | null | undefined): string | null {
  if (!model) return null;
  const known = HARNESSES.find((h) => h.key === harness)?.models.find((m) => m.id === model)
    ?? HARNESSES.flatMap((h) => h.models).find((m) => m.id === model);
  return known?.title ?? model;
}

export function effortTitle(effort: string | null | undefined): string | null {
  if (!effort) return null;
  return EFFORT_TITLES[effort as Effort] ?? effort;
}

/** «Claude Code · Opus · Глубоко»; null when nothing is recorded. */
export function execLabel(exec: ExecProfile | null | undefined): string | null {
  if (!exec) return null;
  const parts = [harnessTitle(exec.harness), modelTitle(exec.harness, exec.model), effortTitle(exec.effort)].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function text(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ExecInputError(`${field} must be a string`);
  const v = value.trim();
  if (!v) return null;
  if (v.length > max) throw new ExecInputError(`${field} must be at most ${max} characters`);
  return v;
}

function harnessKey(value: unknown, field: string): string | null {
  const v = text(value, field, 40)?.toLowerCase() ?? null;
  if (v && !HARNESS_KEY_PATTERN.test(v)) throw new ExecInputError(`${field} must be a harness key: lower-case letters, digits, "_" and "-" (claude, codex, agy…)`);
  return v;
}

function effortOf(value: unknown, field: string): Effort | null {
  const v = text(value, field, 16);
  if (v && !(EFFORTS as readonly string[]).includes(v)) throw new ExecInputError(`${field} must be one of ${EFFORTS.join(", ")}`);
  return (v as Effort | null) ?? null;
}

/** Input → profile, or null when nothing was given. Throws ExecInputError on a malformed value. */
export function normalizeExec(input: unknown, field = "exec"): ExecProfile | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) throw new ExecInputError(`${field} must be an object { harness, model, effort }`);
  const o = input as Record<string, unknown>;
  const exec: ExecProfile = {
    harness: harnessKey(o.harness, `${field}.harness`),
    model: text(o.model, `${field}.model`, MAX_MODEL),
    effort: effortOf(o.effort, `${field}.effort`),
  };
  return exec.harness || exec.model || exec.effort ? exec : null;
}

/**
 * A run's own choice over the plan's, field by field. A different harness drops the plan's model:
 * a model belongs to its harness.
 */
export function mergeExec(over: ExecProfile | null, base: ExecProfile | null): ExecProfile | null {
  if (!over) return base;
  if (!base) return over;
  const sameHarness = !over.harness || over.harness === base.harness;
  const exec: ExecProfile = {
    harness: over.harness ?? base.harness,
    model: over.model ?? (sameHarness ? base.model : null),
    effort: over.effort ?? base.effort,
  };
  return exec.harness || exec.model || exec.effort ? exec : null;
}

/** A stored value (JSON column, may be a string on some dialects) → profile, never throws. */
export function readExec(value: unknown): ExecProfile | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  try {
    return normalizeExec(v);
  } catch {
    return null;
  }
}

export function sameExec(a: ExecProfile | null, b: ExecProfile | null): boolean {
  return (a?.harness ?? null) === (b?.harness ?? null) && (a?.model ?? null) === (b?.model ?? null) && (a?.effort ?? null) === (b?.effort ?? null);
}

// ---- what a runner says about itself ---------------------------------------------------------

export interface RunnerInfo {
  /** The project/folder that runs the task loop (`smm-content`). */
  name: string | null;
  host: string | null;
  version: string | null;
  /** The runner's own default when a task asks for nothing. */
  defaultExec: ExecProfile | null;
  /** Skills the runner can use (a content plan names some of them). */
  skills: RunnerSkill[];
  reportedAt: string;
}

export interface RunnerSkill {
  name: string;
  description: string | null;
}

const MAX_SKILLS = 100;

function skillsOf(value: unknown): RunnerSkill[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_SKILLS) throw new ExecInputError(`runner.skills must be an array (≤ ${MAX_SKILLS})`);
  const out: RunnerSkill[] = [];
  value.forEach((raw, i) => {
    const field = `runner.skills[${i}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ExecInputError(`${field} must be an object { name, description }`);
    const o = raw as Record<string, unknown>;
    const name = text(o.name, `${field}.name`, 64);
    if (!name) throw new ExecInputError(`${field}.name is required`);
    const description = typeof o.description === "string" && o.description.trim() ? o.description.trim().slice(0, 500) : null;
    if (!out.some((s) => s.name === name)) out.push({ name, description });
  });
  return out;
}

export interface Capability {
  harness: string;
  /** Empty = unknown / any. */
  models: string[];
  efforts: Effort[];
}

export function normalizeRunner(input: unknown, now: Date): RunnerInfo {
  if (input !== undefined && input !== null && (typeof input !== "object" || Array.isArray(input))) {
    throw new ExecInputError("runner must be an object { name, host, version }");
  }
  const o = (input ?? {}) as Record<string, unknown>;
  return {
    name: text(o.name, "runner.name", MAX_TEXT),
    host: text(o.host, "runner.host", MAX_TEXT),
    version: text(o.version, "runner.version", 64),
    defaultExec: normalizeExec(o.defaultExec, "runner.defaultExec"),
    skills: skillsOf(o.skills),
    reportedAt: now.toISOString(),
  };
}

export function normalizeCapabilities(input: unknown): Capability[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new ExecInputError("capabilities must be an array of { harness, models, efforts }");
  if (input.length > 20) throw new ExecInputError("capabilities: at most 20 harnesses");
  const out: Capability[] = [];
  input.forEach((raw, i) => {
    const field = `capabilities[${i}]`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ExecInputError(`${field} must be an object`);
    const o = raw as Record<string, unknown>;
    const harness = harnessKey(o.harness, `${field}.harness`);
    if (!harness) throw new ExecInputError(`${field}.harness is required`);
    const list = (value: unknown, name: string) => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value) || value.length > 50) throw new ExecInputError(`${field}.${name} must be an array (≤ 50)`);
      return value;
    };
    const models = list(o.models, "models").map((m, j) => text(m, `${field}.models[${j}]`, MAX_MODEL)).filter((m): m is string => !!m);
    const efforts = list(o.efforts, "efforts").map((e, j) => effortOf(e, `${field}.efforts[${j}]`)).filter((e): e is Effort => !!e);
    if (out.some((c) => c.harness === harness)) throw new ExecInputError(`${field}.harness ${harness} is listed twice`);
    out.push({ harness, models: [...new Set(models)], efforts: [...new Set(efforts)] });
  });
  return out;
}

export function readRunner(value: unknown): RunnerInfo | null {
  const v = typeof value === "string" ? safeParse(value) : value;
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  return {
    name: typeof o.name === "string" ? o.name : null,
    host: typeof o.host === "string" ? o.host : null,
    version: typeof o.version === "string" ? o.version : null,
    defaultExec: readExec(o.defaultExec),
    skills: safeSkills(o.skills),
    reportedAt: typeof o.reportedAt === "string" ? o.reportedAt : "",
  };
}

function safeSkills(value: unknown): RunnerSkill[] {
  try {
    return skillsOf(value);
  } catch {
    return [];
  }
}

export function readCapabilities(value: unknown): Capability[] {
  const v = typeof value === "string" ? safeParse(value) : value;
  try {
    return normalizeCapabilities(v);
  } catch {
    return [];
  }
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The catalogue as served over MCP and GraphQL. */
export function execCatalog() {
  return {
    note:
      "Advisory: ids outside this list are accepted — the runner's ACP server decides what it can run. " +
      "effort: low «Быстро», medium «Обычно», high «Глубоко», xhigh «Максимально».",
    harnesses: HARNESSES.map((h) => ({ ...h, efforts: h.efforts.map((e) => ({ id: e, title: EFFORT_TITLES[e] })) })),
    efforts: EFFORTS.map((e) => ({ id: e, title: EFFORT_TITLES[e] })),
  };
}
