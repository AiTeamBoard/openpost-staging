/**
 * Agent progress on a task: the agent plans its stages after claiming («сценарий → голос → монтаж →
 * рендер → загрузка → на проверку»), then reports each step. Pure functions; WorkflowService stores
 * the result in agent_tasks.progress and appends agent_task_logs.
 */
import type { TaskType } from "../../models/enums.js";
import { TASK_LOG_LEVELS, type TaskLogLevel } from "../../models/AgentTaskLog.js";
import { WorkflowError } from "./contracts.js";
import { ExecInputError, normalizeExec, type ExecProfile } from "../exec.js";

export const STAGE_STATUSES = ["pending", "active", "done", "skipped", "failed"] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

export interface TaskStage {
  key: string;
  title: string;
  status: StageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** Last message reported for this stage. */
  note: string | null;
}

export interface TaskProgress {
  stages: TaskStage[];
  /** Key of the stage in work now (last reported active), null before the first step / after the last. */
  current: string | null;
  /** 0–100: reported by the agent, else counted from finished stages. */
  percent: number | null;
  /** Latest progress message («Собираю озвучку: 2 из 5 сцен»). */
  message: string | null;
  updatedAt: string;
}

export interface StageInput {
  key: string;
  title: string;
}

export interface ProgressInput {
  /** Declare (or re-declare) the plan. Stages already finished keep their status. */
  stages?: StageInput[];
  /** Stage the report is about; a key not in the plan is appended to it. */
  stage?: string | null;
  /** Default `active` when `stage` is given. Starting a stage finishes the previous active one. */
  stageStatus?: StageStatus;
  percent?: number | null;
  message: string;
  level?: TaskLogLevel;
  /** Small structured detail (file names, counts, links). */
  data?: Record<string, unknown> | null;
  /** What the runner actually works on: harness · model · effort. Unvalidated input; null = unchanged. */
  exec?: unknown;
}

/** normalizeExec with a workflow VALIDATION error. */
export function execInput(value: unknown, field = "exec"): ExecProfile | null {
  try {
    return normalizeExec(value, field);
  } catch (e) {
    if (e instanceof ExecInputError) throw invalid(e.message);
    throw e;
  }
}

export const MAX_STAGES = 30;
const MAX_MESSAGE = 2000;
const MAX_DATA_BYTES = 8_000;

const invalid = (message: string) => new WorkflowError("VALIDATION", message);

function cleanKey(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalid(`${field} must be a string`);
  const key = value.trim().toLowerCase().replace(/\s+/g, "_");
  if (!key) throw invalid(`${field} is empty`);
  if (key.length > 64) throw invalid(`${field} is longer than 64 characters`);
  return key;
}

function cleanTitle(value: unknown, fallback: string): string {
  const title = typeof value === "string" ? value.trim() : "";
  return (title || fallback).slice(0, 200);
}

/** Validates an agent's report before anything is written. */
export function normalizeProgressInput(raw: ProgressInput): ProgressInput {
  const message = typeof raw?.message === "string" ? raw.message.trim() : "";
  if (!message) throw invalid("message is required: say what you are doing now");
  const out: ProgressInput = { message: message.slice(0, MAX_MESSAGE) };
  if (raw.stages !== undefined) {
    if (!Array.isArray(raw.stages) || raw.stages.length === 0) throw invalid("stages must be a non-empty array");
    if (raw.stages.length > MAX_STAGES) throw invalid(`at most ${MAX_STAGES} stages`);
    const seen = new Set<string>();
    out.stages = raw.stages.map((s, i) => {
      const key = cleanKey(s?.key, `stages[${i}].key`);
      if (seen.has(key)) throw invalid(`stage key «${key}» is repeated`);
      seen.add(key);
      return { key, title: cleanTitle(s?.title, key) };
    });
  }
  if (raw.stage != null) out.stage = cleanKey(raw.stage, "stage");
  if (raw.stageStatus !== undefined) {
    if (!STAGE_STATUSES.includes(raw.stageStatus)) throw invalid(`stageStatus must be one of ${STAGE_STATUSES.join(", ")}`);
    if (out.stage == null) throw invalid("stageStatus needs stage");
    out.stageStatus = raw.stageStatus;
  }
  if (raw.percent != null) {
    const p = Number(raw.percent);
    if (!Number.isFinite(p) || p < 0 || p > 100) throw invalid("percent must be 0–100");
    out.percent = Math.round(p);
  }
  if (raw.level !== undefined) {
    if (!TASK_LOG_LEVELS.includes(raw.level)) throw invalid(`level must be one of ${TASK_LOG_LEVELS.join(", ")}`);
    out.level = raw.level;
  }
  if (raw.data != null) {
    if (typeof raw.data !== "object" || Array.isArray(raw.data)) throw invalid("data must be an object");
    if (JSON.stringify(raw.data).length > MAX_DATA_BYTES) throw invalid(`data is larger than ${MAX_DATA_BYTES} bytes`);
    out.data = raw.data;
  }
  const exec = execInput(raw.exec);
  if (exec) out.exec = exec;
  return out;
}

/** Reads agent_tasks.progress (JSON column, may come back as a string on SQLite). */
export function parseProgress(value: unknown): TaskProgress | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const p = v as Partial<TaskProgress>;
  return {
    stages: Array.isArray(p.stages) ? p.stages : [],
    current: p.current ?? null,
    percent: typeof p.percent === "number" ? p.percent : null,
    message: p.message ?? null,
    updatedAt: p.updatedAt ?? new Date(0).toISOString(),
  };
}

function countedPercent(stages: TaskStage[]): number | null {
  if (!stages.length) return null;
  let score = 0;
  for (const s of stages) {
    if (s.status === "done" || s.status === "skipped") score += 1;
    else if (s.status === "active") score += 0.5;
  }
  return Math.round((score / stages.length) * 100);
}

/** Applies one (normalized) report to the stored progress. */
export function applyProgress(prev: TaskProgress | null, input: ProgressInput, now: Date): TaskProgress {
  const at = now.toISOString();
  let stages = (prev?.stages ?? []).map((s) => ({ ...s }));
  if (input.stages) {
    const old = new Map(stages.map((s) => [s.key, s]));
    stages = input.stages.map((s) => {
      const kept = old.get(s.key);
      return kept ? { ...kept, title: s.title } : { key: s.key, title: s.title, status: "pending", startedAt: null, finishedAt: null, note: null };
    });
  }
  let current = prev?.current ?? null;
  if (input.stage) {
    const status: StageStatus = input.stageStatus ?? "active";
    let stage = stages.find((s) => s.key === input.stage);
    if (!stage) {
      if (stages.length >= MAX_STAGES) throw invalid(`at most ${MAX_STAGES} stages`);
      stage = { key: input.stage, title: input.stage, status: "pending", startedAt: null, finishedAt: null, note: null };
      stages.push(stage);
    }
    if (status === "active") {
      // Moving on: the stage that was in work is finished.
      for (const s of stages) {
        if (s !== stage && s.status === "active") Object.assign(s, { status: "done", finishedAt: at });
      }
      if (stage.status !== "active") Object.assign(stage, { startedAt: stage.startedAt ?? at, finishedAt: null });
      current = stage.key;
    } else if (status !== "pending") {
      stage.startedAt = stage.startedAt ?? at;
      stage.finishedAt = at;
      if (current === stage.key) current = null;
    } else {
      Object.assign(stage, { startedAt: null, finishedAt: null });
      if (current === stage.key) current = null;
    }
    stage.status = status;
    stage.note = input.message;
  }
  if (current && !stages.some((s) => s.key === current && s.status === "active")) current = null;
  return {
    stages,
    current,
    percent: input.percent ?? countedPercent(stages) ?? prev?.percent ?? null,
    message: input.message,
    updatedAt: at,
  };
}

// ---- what the agent is told at claim ---------------------------------------------------------

const VIDEO_FORMATS = new Set(["video", "short", "video_note", "story"]);

/** A reasonable default plan per task type; the agent adapts it to the real work. */
export function suggestedStages(type: TaskType, opts: { video?: boolean; image?: boolean } = {}): StageInput[] {
  const s = (key: string, title: string) => ({ key, title });
  switch (type) {
    case "generate":
      return opts.video
        ? [
            s("brief", "Разобрать задание"),
            s("script", "Сценарий и текст"),
            s("voice", "Озвучка"),
            s("footage", "Видеоряд: съёмка / генерация / подбор"),
            s("edit", "Монтаж"),
            s("render", "Рендер"),
            s("upload", "Загрузка в OpenPost"),
            s("submit", "Отправка на проверку"),
          ]
        : [s("brief", "Разобрать задание"), s("write", "Написать посты"), s("media", "Картинки"), s("submit", "Отправка на проверку")];
    case "revise":
    case "update_listing":
      return opts.video
        ? [
            s("feedback", "Разобрать правки"),
            s("edit", "Перемонтаж"),
            s("render", "Рендер"),
            s("upload", "Загрузка"),
            s("notes", "Ответы на правки"),
            s("submit", "Отправка на проверку"),
          ]
        : opts.image
          ? [
              s("feedback", "Разобрать правки на картинке"),
              s("redraw", "Перерисовать / сгенерировать"),
              s("upload", "Загрузка"),
              s("notes", "Ответы на правки"),
              s("submit", "Отправка на проверку"),
            ]
          : [s("feedback", "Разобрать правки"), s("rewrite", "Переписать"), s("submit", "Отправка на проверку")];
    case "publish":
      return [s("open", "Открыть площадку"), s("post", "Опубликовать"), s("screenshot", "Скриншот и ссылка"), s("report", "Отчёт")];
    case "verify":
      return [s("check", "Найти пост на площадке"), s("report", "Отчёт")];
    case "unschedule":
      return [s("find", "Найти отложенный пост"), s("remove", "Удалить"), s("report", "Отчёт")];
    case "check_feedback":
      return [s("read", "Прочитать новое"), s("summary", "Сводка"), s("report", "Отчёт")];
    case "collect_stats":
      return [s("open", "Открыть пост"), s("read", "Снять цифры"), s("report", "Отчёт")];
    default:
      return [s("work", "Работа"), s("report", "Отчёт")];
  }
}

/** What the task's review notes are on: video wins, then pictures; null = no notes. */
export function notesMedia(notes: Array<{ mediaKind: "video" | "image" | null }>): { video: boolean; image: boolean } {
  return { video: notes.some((n) => n.mediaKind !== "image"), image: notes.some((n) => n.mediaKind === "image") };
}

export function isVideoTask(payload: Record<string, unknown>, variantFormat: string | null | undefined, hasVideoNotes: boolean): boolean {
  if (hasVideoNotes) return true;
  if (variantFormat && VIDEO_FORMATS.has(variantFormat) && variantFormat !== "story") return true;
  const formats = Array.isArray(payload.formats) ? (payload.formats as unknown[]) : [];
  return formats.some((f) => typeof f === "string" && VIDEO_FORMATS.has(f) && f !== "story");
}

/** `reporting` block of the task context: the agent must report progress, here is how. */
export interface ReportingInstructions {
  required: true;
  howTo: string;
  tools: { plan: string; progress: string; log: string; ask: string; question: string };
  suggestedStages: StageInput[];
}

/** Stages of a content plan run that offers ideas before writing. */
const IDEA_STAGES: StageInput[] = [
  { key: "sources", title: "Собрать материал" },
  { key: "ideas", title: "Идеи и вопрос" },
  { key: "write", title: "Тексты" },
  { key: "submit", title: "На проверку" },
];

export function reportingInstructions(type: TaskType, opts: { video?: boolean; image?: boolean; ideas?: boolean } = {}): ReportingInstructions {
  return {
    required: true,
    howTo:
      "Report your progress — a human watches this task live. 1) Right after claiming, call openpost.tasks.plan " +
      "{ taskId, stages: [{ key, title }], message } with YOUR plan for this task (adapt suggestedStages to the real " +
      "work; titles in the user's language). 2) At the start of every stage call openpost.tasks.progress { taskId, " +
      "stage, message } (the previous stage is closed for you); for long stages report again every few minutes with " +
      "what is happening and percent. 3) Problems: progress with level warn/error; a stage you drop: stageStatus " +
      "skipped. Could not do something (generation failed, a note you must decline)? progress with level error — the " +
      "human gets a bell notification. Need a decision from the human? openpost.tasks.ask (never your own chat): it lets go of the task, so save your work and " +
      "move on; the answer comes in `questions` when the task is claimed again. progress also extends the lease like heartbeat. Then finish the task as usual (complete / submit / " +
      "publish.*). A task without a plan and progress shows up to the human as «агент молчит».",
    tools: { plan: "openpost.tasks.plan", progress: "openpost.tasks.progress", log: "openpost.tasks.log", ask: "openpost.tasks.ask", question: "openpost.tasks.question" },
    suggestedStages: opts.ideas ? IDEA_STAGES : suggestedStages(type, opts),
  };
}
