/**
 * Content plans that offer ideas first: a run proposes N ideas, a human ticks which to take (an agent
 * question of kind `ideas`, its guess already ticked), then the agent writes those as plain text for
 * the plan's Telegram account. Other platforms and media come later, by reformatting an approved text.
 *
 * Also here: what a plan run has behind it (`planHistory`) — taken, rejected and rewritten posts and
 * passed-over ideas, collected when the task is claimed so the latest decisions are in it.
 */
import { Op, type Transaction } from "sequelize";
import { AccountModel } from "../models/Account.js";
import { AgentTaskModel } from "../models/AgentTask.js";
import { AgentTaskQuestionModel, type QuestionOption } from "../models/AgentTaskQuestion.js";
import { PostVariantModel } from "../models/PostVariant.js";
import { PublicationModel } from "../models/Publication.js";
import { ReviewEventModel } from "../models/ReviewEvent.js";
import { VariantRevisionModel } from "../models/VariantRevision.js";
import type { ChunkKind, VariantStatus } from "../models/enums.js";
import { ExecInputError, normalizeExec, type ExecProfile } from "./exec.js";
import { planAccountIds } from "./topics.js";
import { iso, jsonArray, jsonObject } from "./workflow/dto.js";
import { WorkflowError } from "./workflow/contracts.js";

export const MAX_IDEAS = 30;
export const MAX_PICKS = 6;
export const MAX_SKILLS = 10;
/** Kinds of chunks a text-only run still gets; media pieces are pinned when the text is reformatted. */
export const TEXT_CHUNK_KINDS: ChunkKind[] = ["prompt", "text", "link"];

const SKILL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/** `payload.selection` of a `generate` task made by a plan in ideas mode. */
export interface Selection {
  ideas: number;
  picks: number;
  ask: boolean;
}

const validation = (message: string, field: string) => new WorkflowError("VALIDATION", message, { field });

export function isIdeasMode(plan: { ideas?: number | null; picks?: number | null }): boolean {
  return Number(plan.ideas ?? 1) > 1 || Number(plan.picks ?? 1) > 1;
}

export function checkIdeaNumbers(ideas: number, picks: number): void {
  if (!Number.isInteger(picks) || picks < 1 || picks > MAX_PICKS) throw validation(`picks must be 1..${MAX_PICKS}`, "picks");
  if (!Number.isInteger(ideas) || ideas < 1 || ideas > MAX_IDEAS) throw validation(`ideas must be 1..${MAX_IDEAS}`, "ideas");
  if (ideas < picks) throw validation("ideas can't be fewer than picks", "ideas");
}

/** Skill names as given by a human or an agent → a clean list. Names are advisory: the runner resolves them. */
export function normalizeSkills(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw validation("skills must be an array of names", "skills");
  const out = [...new Set(value.map((v) => (typeof v === "string" ? v.trim().replace(/^\//, "") : "")).filter(Boolean))];
  if (out.length > MAX_SKILLS) throw validation(`at most ${MAX_SKILLS} skills`, "skills");
  const bad = out.find((name) => !SKILL_PATTERN.test(name));
  if (bad) throw validation(`«${bad}» is not a skill name (letters, digits, _ - . :)`, "skills");
  return out;
}

export function selectionOf(payload: unknown): Selection | null {
  const value = jsonObject(jsonObject(payload).selection);
  const ideas = Number(value.ideas);
  const picks = Number(value.picks);
  if (!Number.isInteger(ideas) || !Number.isInteger(picks) || ideas < 1 || picks < 1) return null;
  return { ideas, picks, ask: value.ask !== false };
}

/**
 * The Telegram account a text-only run writes for: the plan's prototype account when it qualifies,
 * else the first of the plan's accounts that does (active, not written by a person only).
 */
export async function textSourceAccount(projectId: string, accountIds: string[], preferred?: string | null): Promise<string | null> {
  if (!accountIds.length) return null;
  const rows = await AccountModel.findAll({
    where: { id: { [Op.in]: accountIds }, projectId, socialNetwork: "telegram", isActive: true },
    attributes: ["id", "publishMode"],
  });
  const fit = new Set(rows.filter((a) => a.publishMode !== "human").map((a) => String(a.id)));
  if (preferred && fit.has(String(preferred))) return String(preferred);
  return accountIds.map(String).find((id) => fit.has(id)) ?? null;
}

export const NO_TELEGRAM =
  "A plan that offers ideas writes plain text for Telegram first: add a Telegram platform the agent writes for";

// ---- plan settings --------------------------------------------------------------------------

export interface PlanIdeaFields {
  ideas?: number;
  picks?: number;
  askIdeas?: boolean;
  skills?: string[];
  /** null clears the plan's profile. */
  exec?: ExecProfile | null;
}

/** The ideas part of a plan input (GraphQL and MCP): only the fields that were given. */
export function planIdeaFields(input: Record<string, unknown>): PlanIdeaFields {
  const out: PlanIdeaFields = {};
  for (const field of ["ideas", "picks"] as const) {
    if (input[field] === undefined || input[field] === null) continue;
    const value = Number(input[field]);
    if (!Number.isInteger(value)) throw validation(`${field} must be a whole number`, field);
    out[field] = value;
  }
  if (input.askIdeas !== undefined && input.askIdeas !== null) {
    if (typeof input.askIdeas !== "boolean") throw validation("askIdeas must be a boolean", "askIdeas");
    out.askIdeas = input.askIdeas;
  }
  if (input.skills !== undefined) out.skills = normalizeSkills(input.skills);
  if (input.exec !== undefined) {
    try {
      out.exec = normalizeExec(input.exec);
    } catch (e) {
      if (e instanceof ExecInputError) throw validation(e.message, "exec");
      throw e;
    }
  }
  return out;
}

const IDEA_DEPENDENCIES = ["ideas", "picks", "topicId", "postTypeId", "accountIds", "excludedAccountIds", "prototypeAccountId"];

/**
 * A plan that offers ideas needs sane numbers and a Telegram account to write for. `changed`: the
 * fields of this save — an unrelated edit (switching the plan off) is never refused over them.
 */
export async function assertPlanIdeas(
  plan: {
    projectId: string;
    ideas?: number | null;
    picks?: number | null;
    topicId?: string | null;
    postTypeId?: string | null;
    accountIds?: string[] | null;
    excludedAccountIds?: string[] | null;
    prototypeAccountId?: string | null;
  },
  changed: object,
): Promise<void> {
  if (!Object.keys(changed).some((key) => IDEA_DEPENDENCIES.includes(key))) return;
  const ideas = Number(plan.ideas ?? 1);
  const picks = Number(plan.picks ?? 1);
  checkIdeaNumbers(ideas, picks);
  if (!isIdeasMode({ ideas, picks })) return;
  const ids = await planAccountIds({
    projectId: plan.projectId,
    topicId: plan.topicId ?? null,
    postTypeId: plan.postTypeId ?? null,
    accountIds: plan.accountIds ?? [],
    excludedAccountIds: plan.excludedAccountIds ?? [],
  });
  if (!(await textSourceAccount(plan.projectId, ids, plan.prototypeAccountId))) throw validation(NO_TELEGRAM, "accountIds");
}

// ---- the run's rules ------------------------------------------------------------------------

export function selectionRules(selection: Selection, skills: string[]): string {
  const { ideas, picks, ask } = selection;
  return [
    `This run offers ideas first: ${ideas} ideas, ${picks} post(s).`,
    skills.length
      ? `1. Run these skills first and take the ideas from what they bring: ${skills.join(", ")}. If one is not available, say so with tasks.progress (level warn).`
      : "1. Gather material for ideas.",
    "2. Read `history`: what was taken, rejected and rewritten, which ideas were passed over. Guess what the human will choose now; never repeat an idea or a source already used. Follow `runNote` if there is one.",
    `3. Prepare ${ideas} ideas: a short title and 1–2 sentences of the angle, with the source link and its date when it comes from a source.`,
    ask
      ? `4. Ask once: openpost.tasks.ask { taskId, kind: "ideas", question, options: [{ label: title, description, recommended: true on the up to ${picks} you expect to be chosen }] }. ` +
        "It releases the task: stop there, the answer is in `questions` when the task is claimed again. If nothing was chosen and there is only a comment, ask again with new ideas (or complete with no posts if the human wants none)."
      : `4. Choose ${picks} yourself.`,
    "5. Write one Telegram post per chosen idea (and one for the human's own idea, if they wrote it): openpost.content.publications.create { taskId, name, variants: [{ accountId: the task's account, content }] } — one publication per post. " +
      "Plain text only, no media: other platforms and media are made later from the approved text. Give each post its own day with `scheduledAt` (the account's postTime on consecutive days).",
    ask
      ? "6. openpost.tasks.complete { taskId, result: { summary } }."
      : "6. openpost.tasks.complete { taskId, result: { summary, dropped: [{ title, reason }] } } — the ideas you did not take.",
  ].join("\n");
}

// ---- what a run has made so far -------------------------------------------------------------

/** The publications a run made that are still alive (at least one variant not cancelled). */
export async function madeByTask(taskId: string, t?: Transaction): Promise<Array<{ publicationId: string; name: string }>> {
  const pubs = await PublicationModel.findAll({ where: { originTaskId: taskId }, attributes: ["id", "name"], order: [["id", "ASC"]], transaction: t });
  if (!pubs.length) return [];
  const alive = await PostVariantModel.findAll({
    where: { publicationId: { [Op.in]: pubs.map((p) => p.id) }, status: { [Op.ne]: "cancelled" } },
    attributes: ["publicationId"],
    transaction: t,
  });
  const ids = new Set(alive.map((v) => String(v.publicationId)));
  return pubs.filter((p) => ids.has(String(p.id))).map((p) => ({ publicationId: String(p.id), name: p.name }));
}

const parsed = (value: unknown): unknown => (typeof value === "string" ? JSON.parse(value) : value);
const optionsOf = (q: AgentTaskQuestionModel): QuestionOption[] => (Array.isArray(parsed(q.options)) ? (parsed(q.options) as QuestionOption[]) : []);
const answerOf = (q: AgentTaskQuestionModel): { selected: string[]; text: string | null } => {
  const a = jsonObject(q.answer);
  return { selected: jsonArray(a.selected).map(String), text: typeof a.text === "string" && a.text ? a.text : null };
};

/** The latest «which ideas?» question of the run, or null. */
export async function ideasQuestion(taskId: string, t?: Transaction) {
  const q = await AgentTaskQuestionModel.findOne({ where: { taskId, kind: "ideas" }, order: [["id", "DESC"]], transaction: t });
  if (!q) return null;
  return { status: q.status, ...(q.status === "answered" ? answerOf(q) : { selected: [] as string[], text: null }) };
}

export interface SelectionState {
  /** `ask`: the latest ideas question is answered (without `ask`: always true). */
  answered: boolean;
  /** How many publications the run may hold. */
  limit: number;
  /** The human answered and chose no idea (only wrote a comment): the run may end without posts. */
  declined: boolean;
}

export async function selectionState(taskId: string, selection: Selection, t?: Transaction): Promise<SelectionState> {
  if (!selection.ask) return { answered: true, limit: selection.picks, declined: false };
  const q = await ideasQuestion(taskId, t);
  if (q?.status !== "answered") return { answered: false, limit: 0, declined: false };
  return { answered: true, limit: q.selected.length + (q.text ? 1 : 0), declined: q.selected.length === 0 };
}

// ---- history --------------------------------------------------------------------------------

const DETAILED_POSTS = 30;
const OLDER_TITLES = 100;
const ROUNDS = 20;
const TEXT_LIMIT = 1200;

export interface HistoryPost {
  publicationId: string;
  name: string;
  date: string;
  /** taken (approved, scheduled or published) | changes_requested | rejected | cancelled | waiting (for a human). */
  outcome: "taken" | "changes_requested" | "rejected" | "cancelled" | "waiting";
  /** The text as it stands (the approved one when there is one). */
  text: string;
  /** What the agent first wrote, when the final text differs: learn from the change. */
  firstText: string | null;
  /** What the human said about it. */
  comments: string[];
  url: string | null;
}

export interface IdeaRound {
  date: string;
  chosen: Array<{ title: string; description: string | null }>;
  passed: Array<{ title: string; description: string | null }>;
  /** The human's own words: a new idea, or what is not wanted and why. */
  comment: string | null;
}

export interface PlanHistory {
  /** Newest first. */
  posts: HistoryPost[];
  olderTitles: string[];
  ideaRounds: IdeaRound[];
}

const OUTCOME: Record<VariantStatus, HistoryPost["outcome"]> = {
  draft: "waiting",
  generating: "waiting",
  pending_review: "waiting",
  changes_requested: "changes_requested",
  approved: "taken",
  publishing: "taken",
  scheduled: "taken",
  published: "taken",
  failed: "taken",
  rejected: "rejected",
  cancelled: "cancelled",
};

const clip = (text: string | null | undefined, limit: number) => {
  const value = (text ?? "").trim();
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
};

/** Everything the plan has made and what a human decided about it. `excludeTaskId`: the run asking. */
export async function planHistory(projectId: string, planId: string, excludeTaskId?: string | null): Promise<PlanHistory> {
  const pubs = await PublicationModel.findAll({
    where: { projectId, planId, ...(excludeTaskId ? { [Op.or]: [{ originTaskId: null }, { originTaskId: { [Op.ne]: excludeTaskId } }] } : {}) },
    attributes: ["id", "name", "createdAt"],
    order: [["id", "DESC"]],
    limit: DETAILED_POSTS + OLDER_TITLES,
  });
  const detailed = pubs.slice(0, DETAILED_POSTS);
  const variants = detailed.length
    ? await PostVariantModel.findAll({ where: { publicationId: { [Op.in]: detailed.map((p) => p.id) } }, order: [["id", "ASC"]] })
    : [];
  const variantIds = variants.map((v) => v.id);
  const revisions = variantIds.length
    ? await VariantRevisionModel.findAll({ where: { variantId: { [Op.in]: variantIds } }, order: [["number", "ASC"]] })
    : [];
  const events = variantIds.length
    ? await ReviewEventModel.findAll({
        where: { variantId: { [Op.in]: variantIds }, actorType: "user", comment: { [Op.ne]: null } },
        order: [["id", "ASC"]],
      })
    : [];

  const posts: HistoryPost[] = detailed.flatMap((pub) => {
    const own = variants.filter((v) => String(v.publicationId) === String(pub.id));
    // The run wrote the first variant; later platforms are reformats of it.
    const source = own[0];
    if (!source) return [];
    const ids = new Set(own.map((v) => String(v.id)));
    const history = revisions.filter((r) => String(r.variantId) === String(source.id));
    const final = history.find((r) => String(r.id) === String(source.approvedRevisionId)) ?? history[history.length - 1];
    const first = history.find((r) => r.authorType === "agent");
    const text = final?.content ?? source.content;
    return [
      {
        publicationId: String(pub.id),
        name: pub.name,
        date: iso(pub.createdAt)!.slice(0, 10),
        outcome: OUTCOME[source.status] ?? "waiting",
        text: clip(text, TEXT_LIMIT),
        firstText: first && first.content.trim() !== text.trim() ? clip(first.content, TEXT_LIMIT) : null,
        comments: [...new Set(events.filter((e) => ids.has(String(e.variantId))).map((e) => clip(e.comment, 500)).filter(Boolean))],
        url: source.externalUrl ?? null,
      },
    ];
  });

  return { posts, olderTitles: pubs.slice(DETAILED_POSTS).map((p) => p.name), ideaRounds: await ideaRounds(projectId, planId, excludeTaskId) };
}

async function ideaRounds(projectId: string, planId: string, excludeTaskId?: string | null): Promise<IdeaRound[]> {
  const tasks = (
    await AgentTaskModel.findAll({
      where: { projectId, planId, type: "generate", variantId: null },
      attributes: ["id", "payload", "result", "createdAt"],
      order: [["id", "DESC"]],
      limit: ROUNDS * 3,
    })
  ).filter((task) => String(task.id) !== String(excludeTaskId ?? "") && selectionOf(task.payload));
  if (!tasks.length) return [];
  const questions = await AgentTaskQuestionModel.findAll({
    where: { taskId: { [Op.in]: tasks.map((t) => t.id) }, kind: "ideas", status: "answered" },
    order: [["id", "DESC"]],
  });
  const brief = (o: QuestionOption) => ({ title: o.label, description: o.description ? clip(o.description, 300) : null });
  const rounds: IdeaRound[] = [];
  for (const task of tasks) {
    const date = iso(task.createdAt)!.slice(0, 10);
    const asked = questions.filter((q) => String(q.taskId) === String(task.id));
    for (const q of asked) {
      const answer = answerOf(q);
      const chosen = new Set(answer.selected);
      const options = optionsOf(q);
      rounds.push({
        date,
        chosen: options.filter((o) => chosen.has(o.label)).map(brief),
        passed: options.filter((o) => !chosen.has(o.label)).map(brief),
        comment: answer.text,
      });
    }
    // Without a question the agent reports what it left out.
    const dropped = jsonObject(task.result).dropped;
    if (!asked.length && Array.isArray(dropped)) {
      const passed = dropped.flatMap((d) => {
        const item = jsonObject(d);
        return typeof item.title === "string" ? [{ title: item.title, description: typeof item.reason === "string" ? clip(item.reason, 300) : null }] : [];
      });
      if (passed.length) rounds.push({ date, chosen: [], passed, comment: null });
    }
    if (rounds.length >= ROUNDS) break;
  }
  return rounds.slice(0, ROUNDS);
}
