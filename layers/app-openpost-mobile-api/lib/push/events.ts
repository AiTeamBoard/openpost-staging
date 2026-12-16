import { Op } from "sequelize";
import { AccountModel } from "../../../app-openpost/models/Account.js";
import { AgentTaskLogModel } from "../../../app-openpost/models/AgentTaskLog.js";
import { AgentTaskModel } from "../../../app-openpost/models/AgentTask.js";
import { AgentTaskQuestionModel } from "../../../app-openpost/models/AgentTaskQuestion.js";
import { PostVariantModel } from "../../../app-openpost/models/PostVariant.js";
import { ProjectModel } from "../../../app-openpost/models/Project.js";
import { PublicationModel } from "../../../app-openpost/models/Publication.js";
import { ReviewEventModel } from "../../../app-openpost/models/ReviewEvent.js";
import type { TaskType } from "../../../app-openpost/models/enums.js";
import { pushProvider } from "./index.js";
import { afterCommit, audienceOf, delivery, envelope, excerpt, sendToProject, type AudienceDeps, type Lang, type Log } from "./send.js";
import type { PushProvider } from "./types.js";

/**
 * Everything else the agent does that a human may want to hear about, as pushes (approvals.ts does «ждёт
 * согласования»):
 *
 * | event                                         | channel                | loud |
 * |-----------------------------------------------|------------------------|------|
 * | the agent asked a question                    | openpost-questions     | yes  |
 * | a publication failed (`publish_failed`)       | openpost-errors        | yes  |
 * | a task failed (error, attempts / lease over)  | openpost-errors        | yes  |
 * | published (`published`)                       | openpost-published     | no   |
 * | another task done (update_listing, unschedule)| openpost-published     | no   |
 * | check_feedback found new comments             | openpost-feedback      | no   |
 *
 * A task's «done» is not pushed when another push already says it: generate / revise end in a submission
 * (approvals), publish / verify in «published» / «publish_failed», manual is closed by the human, check_feedback
 * has its own push (only when something is new). A failed publish / verify task whose variant got a
 * `publish_failed` is the same news, once.
 *
 * Each kind has its own Android channel, so the phone's settings can mute what is noise to this person. A channel
 * the app has not created yet falls back to the manifest's default («Согласования»).
 *
 * Same rules as approvals: the owner and the administrators, not the person who did it; collected for a few
 * seconds and sent as one push per publication / task; fire-and-forget.
 */

export const QUESTIONS_CHANNEL = "openpost-questions";
export const ERRORS_CHANNEL = "openpost-errors";
export const PUBLISHED_CHANNEL = "openpost-published";
export const FEEDBACK_CHANNEL = "openpost-feedback";

/** Task types whose «done» is pushed as «готово». */
export const DONE_PUSHED: readonly TaskType[] = ["update_listing", "unschedule"];

export type PushEvent =
  | { kind: "published" | "publish_failed"; variantId: string; actorUserId: number | null }
  | { kind: "question"; questionId: string }
  | { kind: "task_failed" | "task_done"; taskId: string; actorUserId: number | null };

export interface EventPushDeps extends AudienceDeps {
  provider?: () => PushProvider;
  /** How long an event waits for its siblings. Default 8 s; tests flush by hand. */
  delayMs?: number;
  log?: Log;
}

export interface EventPush {
  notice(event: PushEvent): void;
  /** Sends what is waiting now; resolves to the number of pushes delivered. */
  flush(): Promise<number>;
  stop(): void;
}

const DEFAULT_DELAY_MS = 8_000;
const MAX_NAMES = 3;

// ---- texts (exported for the tests) ---------------------------------------------------------------------

function list(lang: Lang, names: string[]): string {
  const shown = names.slice(0, MAX_NAMES).join(", ");
  const more = names.length - MAX_NAMES;
  return more > 0 ? (lang === "en" ? `${shown} and ${more} more` : `${shown} и ещё ${more}`) : shown;
}

export function composePublished(lang: Lang, project: string, publication: string, platforms: string[]): { title: string; body: string } {
  const where = platforms.length ? ` — ${list(lang, platforms)}` : "";
  return { title: project, body: lang === "en" ? `${publication}: published${where}` : `${publication}: опубликовано${where}` };
}

export function composePublishFailed(lang: Lang, project: string, publication: string, platforms: string[], reason: string | null): { title: string; body: string } {
  const where = platforms.length ? ` — ${list(lang, platforms)}` : "";
  const why = reason ? `. ${excerpt(reason)}` : "";
  return { title: project, body: lang === "en" ? `${publication}: not published${where}${why}` : `${publication}: не опубликовано${where}${why}` };
}

export function composeQuestion(lang: Lang, project: string, questions: Array<{ header: string | null; question: string }>): { title: string; body: string } {
  const first = questions[0];
  const head = first.header ? `${first.header}: ` : "";
  const more = questions.length > 1 ? (lang === "en" ? ` (+${questions.length - 1} more)` : ` (+ещё ${questions.length - 1})`) : "";
  return { title: project, body: `${lang === "en" ? "Agent asks" : "Вопрос агента"} — ${head}${excerpt(first.question)}${more}` };
}

export function composeTaskFailed(lang: Lang, project: string, task: string, error: string | null): { title: string; body: string } {
  const why = error ? `: ${excerpt(error)}` : "";
  return { title: project, body: lang === "en" ? `Task failed — «${task}»${why}` : `Задание не выполнено — «${task}»${why}` };
}

export function composeTaskDone(lang: Lang, project: string, task: string): { title: string; body: string } {
  return { title: project, body: lang === "en" ? `Done — «${task}»` : `Готово — «${task}»` };
}

export function composeFeedback(lang: Lang, project: string, account: string | null, summary: string, newCount: number): { title: string; body: string } {
  const where = account ? ` · ${account}` : "";
  const text = summary.trim() ? excerpt(summary) : lang === "en" ? `${newCount} new` : `новых: ${newCount}`;
  return { title: project, body: `${lang === "en" ? "Feedback" : "Отзывы"}${where}: ${text}` };
}

/**
 * The door of an event push. With a publication it is the same `notice` link approvals use (the app opens the
 * publication); a task without one adds `task` (the app opens its task list until it knows the task screen).
 */
export function eventLink(p: { server: string; userId: number; projectId: string; publicationId?: string | null; variantId?: string | null; taskId?: string | null }): string {
  const q = new URLSearchParams({ server: p.server, user: String(p.userId), project: p.projectId });
  if (p.publicationId) q.set("pub", p.publicationId);
  if (p.variantId) q.set("variant", p.variantId);
  if (p.taskId) q.set("task", p.taskId);
  return `openpost://app/openpost/notice?${q.toString()}`;
}

// ---- the sender -----------------------------------------------------------------------------------------

/** One push to compose for the project's people. */
interface Outgoing {
  ownerId: number | null;
  exclude: number[];
  projectId: string;
  projectName: string;
  kind: string;
  channelId: string;
  urgent: boolean;
  subject: string;
  ids: { publicationId?: string | null; variantId?: string | null; taskId?: string | null; questionId?: string | null };
  count: number;
  text: (lang: Lang) => { title: string; body: string };
}

const actorOf = (actorType: string, userId: number | null | undefined): number | null => (actorType === "user" && userId != null ? Number(userId) : null);
const id = (v: unknown): string => String(v);
const humans = (list: Array<number | null>): number[] => [...new Set(list.filter((x): x is number => x != null))];

export function createEventPush(deps: EventPushDeps = {}): EventPush {
  const log: Log = deps.log ?? console;
  const getProvider = deps.provider ?? pushProvider;
  const delayMs = deps.delayMs ?? DEFAULT_DELAY_MS;
  const audience = audienceOf(deps);

  let waiting: PushEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<number> = Promise.resolve(0);

  function schedule(): void {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, delayMs);
    timer.unref?.();
  }

  function notice(event: PushEvent): void {
    if (!getProvider().configured()) return;
    waiting.push(event);
    schedule();
  }

  /** Variant events → one push per publication and kind. */
  async function variantPushes(events: Array<Extract<PushEvent, { variantId: string }>>): Promise<Outgoing[]> {
    if (!events.length) return [];
    const variants = await PostVariantModel.findAll({
      where: { id: { [Op.in]: [...new Set(events.map((e) => e.variantId))] } },
      include: [
        { model: AccountModel, as: "account" },
        { model: PublicationModel, as: "publication", include: [{ model: ProjectModel, as: "project" }] },
      ],
    });
    const byId = new Map(variants.map((v) => [id(v.id), v]));
    const groups = new Map<string, { kind: "published" | "publish_failed"; variants: PostVariantModel[]; actors: Array<number | null> }>();
    for (const e of events) {
      const v = byId.get(e.variantId);
      // Still what the event said: a failure fixed and republished in the meantime is not news.
      if (!v?.publication?.project) continue;
      if (e.kind === "published" && v.status !== "published") continue;
      if (e.kind === "publish_failed" && v.status !== "failed") continue;
      const key = `${e.kind}|${id(v.publicationId)}`;
      const g = groups.get(key) ?? { kind: e.kind, variants: [], actors: [] };
      if (!g.variants.includes(v)) g.variants.push(v);
      g.actors.push(e.actorUserId);
      groups.set(key, g);
    }
    return [...groups.values()].map(({ kind, variants, actors }) => {
      const publication = variants[0].publication!;
      const project = publication.project!;
      const names = variants.map((v) => v.account?.name ?? v.account?.socialNetwork ?? "").filter(Boolean);
      const failed = kind === "publish_failed";
      const reason = failed ? (variants.length === 1 ? variants[0].errorReason ?? null : null) : null;
      return {
        ownerId: project.ownerId ?? null,
        // A person is not told about their own act only when every variant of the push was theirs.
        exclude: actors.every((a) => a != null && a === actors[0]) ? humans(actors) : [],
        projectId: id(project.id),
        projectName: project.name,
        kind,
        channelId: failed ? ERRORS_CHANNEL : PUBLISHED_CHANNEL,
        urgent: failed,
        subject: `${failed ? "fail" : "pub"}-${publication.id}`,
        ids: { publicationId: id(publication.id), variantId: variants.length === 1 ? id(variants[0].id) : null },
        count: variants.length,
        text: (lang: Lang) => (failed ? composePublishFailed(lang, project.name, publication.name, names, reason) : composePublished(lang, project.name, publication.name, names)),
      };
    });
  }

  /** Questions → one push per task, while still open. */
  async function questionPushes(events: Array<Extract<PushEvent, { kind: "question" }>>): Promise<Outgoing[]> {
    if (!events.length) return [];
    const questions = await AgentTaskQuestionModel.findAll({
      where: { id: { [Op.in]: [...new Set(events.map((e) => e.questionId))] }, status: "open" },
      include: [{ model: AgentTaskModel, as: "task", include: [{ model: ProjectModel, as: "project" }] }],
      order: [["createdAt", "ASC"]],
    });
    const byTask = new Map<string, AgentTaskQuestionModel[]>();
    for (const q of questions) {
      if (!q.task?.project) continue;
      byTask.set(id(q.taskId), [...(byTask.get(id(q.taskId)) ?? []), q]);
    }
    return [...byTask.values()].map((qs) => {
      const task = qs[0].task!;
      const project = task.project!;
      return {
        ownerId: project.ownerId ?? null,
        exclude: [],
        projectId: id(project.id),
        projectName: project.name,
        kind: "question",
        channelId: QUESTIONS_CHANNEL,
        urgent: true,
        subject: `task-${task.id}`,
        ids: { publicationId: task.publicationId ? id(task.publicationId) : null, variantId: task.variantId ? id(task.variantId) : null, taskId: id(task.id), questionId: id(qs[0].id) },
        count: qs.length,
        text: (lang: Lang) => composeQuestion(lang, project.name, qs.map((q) => ({ header: q.header, question: q.question }))),
      };
    });
  }

  /** Finished tasks → «не выполнено» / «готово» / «отзывы», per task, unless another push says it. */
  async function taskPushes(events: Array<Extract<PushEvent, { taskId: string }>>): Promise<Outgoing[]> {
    if (!events.length) return [];
    const tasks = await AgentTaskModel.findAll({
      where: { id: { [Op.in]: [...new Set(events.map((e) => e.taskId))] } },
      include: [{ model: ProjectModel, as: "project" }],
    });
    const byId = new Map(tasks.map((t) => [id(t.id), t]));
    // A failed publish / verify that failed its variant is already the «не опубликовано» push.
    const failedIds = events.filter((e) => e.kind === "task_failed").map((e) => e.taskId);
    const covered = new Set(
      failedIds.length
        ? ((await ReviewEventModel.findAll({ attributes: ["taskId"], where: { taskId: { [Op.in]: failedIds }, action: "publish_failed" } })) as ReviewEventModel[]).map((r) => id(r.taskId))
        : [],
    );
    const accountIds = new Set<string>();
    for (const t of tasks) if (t.type === "check_feedback") for (const a of t.accountIds ?? []) accountIds.add(id(a));
    const accounts = new Map(
      accountIds.size ? ((await AccountModel.findAll({ where: { id: { [Op.in]: [...accountIds] } } })) as AccountModel[]).map((a) => [id(a.id), a.name]) : [],
    );

    const out: Outgoing[] = [];
    const seen = new Set<string>();
    for (const e of events) {
      const task = byId.get(e.taskId);
      if (!task?.project || seen.has(`${e.kind}|${e.taskId}`)) continue;
      seen.add(`${e.kind}|${e.taskId}`);
      const project = task.project;
      const base = {
        ownerId: project.ownerId ?? null,
        exclude: humans([e.actorUserId]),
        projectId: id(project.id),
        projectName: project.name,
        subject: `task-${task.id}`,
        ids: { publicationId: task.publicationId ? id(task.publicationId) : null, variantId: task.variantId ? id(task.variantId) : null, taskId: id(task.id) },
        count: 1,
      };
      if (e.kind === "task_failed") {
        if (task.status !== "failed" || covered.has(e.taskId)) continue;
        out.push({ ...base, kind: "task_failed", channelId: ERRORS_CHANNEL, urgent: true, text: (lang) => composeTaskFailed(lang, project.name, task.title, task.lastError) });
        continue;
      }
      if (task.status !== "done") continue;
      if (task.type === "check_feedback") {
        const report = (task.result ?? {}) as { summary?: unknown; newCount?: unknown };
        const newCount = Number(report.newCount ?? 0);
        if (!(newCount > 0)) continue;
        const account = accounts.get(id((task.accountIds ?? [])[0])) ?? null;
        const summary = typeof report.summary === "string" ? report.summary : "";
        out.push({ ...base, kind: "feedback", channelId: FEEDBACK_CHANNEL, urgent: false, count: newCount, text: (lang) => composeFeedback(lang, project.name, account, summary, newCount) });
        continue;
      }
      if (!DONE_PUSHED.includes(task.type)) continue;
      out.push({ ...base, kind: "task_done", channelId: PUBLISHED_CHANNEL, urgent: false, text: (lang) => composeTaskDone(lang, project.name, task.title) });
    }
    return out;
  }

  async function send(o: Outgoing): Promise<number> {
    return sendToProject({
      provider: getProvider(),
      audience,
      log,
      ownerId: o.ownerId,
      exclude: o.exclude,
      build: ({ userId, lang, token, deviceId, server }) => {
        const text = o.text(lang);
        return {
          token,
          notification: text,
          data: envelope(text, {
            type: "event",
            kind: o.kind,
            server,
            userId,
            deviceId,
            projectId: o.projectId,
            projectName: o.projectName,
            publicationId: o.ids.publicationId,
            variantId: o.ids.variantId,
            taskId: o.ids.taskId,
            questionId: o.ids.questionId,
            count: o.count,
            link: eventLink({ server, userId, projectId: o.projectId, ...o.ids }),
          }),
          ...delivery({ channelId: o.channelId, subject: o.subject, urgent: o.urgent }),
        };
      },
    });
  }

  async function run(): Promise<number> {
    if (!waiting.length) return 0;
    const events = waiting;
    waiting = [];
    if (!getProvider().configured()) return 0;
    let delivered = 0;
    const builders: Array<() => Promise<Outgoing[]>> = [
      () => questionPushes(events.filter((e): e is Extract<PushEvent, { kind: "question" }> => e.kind === "question")),
      () => variantPushes(events.filter((e): e is Extract<PushEvent, { variantId: string }> => e.kind === "published" || e.kind === "publish_failed")),
      () => taskPushes(events.filter((e): e is Extract<PushEvent, { taskId: string }> => e.kind === "task_failed" || e.kind === "task_done")),
    ];
    for (const build of builders) {
      try {
        for (const o of await build()) {
          try {
            delivered += await send(o);
          } catch (error) {
            log.error("[openpost/push] cannot notify:", (error as Error).message);
          }
        }
      } catch (error) {
        log.error("[openpost/push] cannot notify:", (error as Error).message);
      }
    }
    return delivered;
  }

  function flush(): Promise<number> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    // Serialised: two flushes must not both send the same batch.
    running = running.then(run, run);
    return running;
  }

  return {
    notice,
    flush,
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      waiting = [];
    },
  };
}

const HOOK = "openpost-event-push";

/**
 * The journals → the sender: review events (published / publish_failed), questions, and the task log's status
 * lines (every task status change writes one — `logStatus` in WorkflowServiceImpl — while the task row itself is
 * changed by bulk updates that fire no instance hooks). Idempotent (named hooks are replaced). Returns the
 * uninstall function.
 */
export function installEventPushHooks(push: EventPush): () => void {
  ReviewEventModel.addHook("afterCreate", HOOK, (instance: unknown, options: unknown) => {
    const e = instance as ReviewEventModel;
    if (e.action !== "published" && e.action !== "publish_failed") return;
    const event: PushEvent = { kind: e.action, variantId: id(e.variantId), actorUserId: actorOf(e.actorType, e.userId) };
    afterCommit(options, () => push.notice(event));
  });
  AgentTaskQuestionModel.addHook("afterCreate", HOOK, (instance: unknown, options: unknown) => {
    const q = instance as AgentTaskQuestionModel;
    if (q.status !== "open") return;
    const event: PushEvent = { kind: "question", questionId: id(q.id) };
    afterCommit(options, () => push.notice(event));
  });
  AgentTaskLogModel.addHook("afterCreate", HOOK, (instance: unknown, options: unknown) => {
    const l = instance as AgentTaskLogModel;
    if (l.kind !== "status" || (l.stage !== "done" && l.stage !== "failed")) return;
    const event: PushEvent = { kind: l.stage === "done" ? "task_done" : "task_failed", taskId: id(l.taskId), actorUserId: actorOf(l.actorType, l.userId) };
    afterCommit(options, () => push.notice(event));
  });
  return () => {
    ReviewEventModel.removeHook("afterCreate", HOOK);
    AgentTaskQuestionModel.removeHook("afterCreate", HOOK);
    AgentTaskLogModel.removeHook("afterCreate", HOOK);
    push.stop();
  };
}
