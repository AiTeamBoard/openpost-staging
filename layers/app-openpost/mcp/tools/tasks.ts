import type { IMcpTool } from "@nodeknit/app-mcp";
import { CONTENT_FORMATS, TASK_STATUSES, TASK_TYPES } from "../../models/enums.js";
import type { AgentActor } from "../../services/workflow/contracts.js";
import { findTopic, postTypeSnapshot, topicAccountIds } from "../../services/topics.js";
import { assertProject } from "../access.js";
import { bool, defineTool, enumList, idSchema, int, idList, invalid, oneOf, paging, pagingSchema, service, str, type Params, uuid, idItemSchema } from "../util.js";
import { dateParam } from "./content.js";
import { MAX_IDEAS } from "../../services/contentIdeas.js";

/**
 * The agent's work queue (AgentTask): claim → (heartbeat) → do the work → complete / fail / release.
 * Thin calls into WorkflowService; leases, holders and project access are enforced there.
 */

const GROUP = "openpost.tasks";
const GROUP_DESCRIPTION =
  "Your work queue. Loop: `openpost.tasks.claim` → `openpost.tasks.plan` (your stages) → do the work with " +
  "openpost.content / openpost.review / openpost.publish, reporting every stage with `openpost.tasks.progress` → " +
  "`openpost.tasks.complete` (or `fail` / `release`). Send `exec` (harness · model · effort you really run) in " +
  "`openpost.tasks.plan`. A claim is a lease: progress (or `heartbeat`) keeps it alive, " +
  "otherwise the task returns to the queue. Humans watch the progress live. See `openpost.help.workflow`.";

const taskIdSchema = { ...idSchema("Task"), description: "Task id (`task.id` from claim/get/list)." };

const execSchema = {
  type: "object",
  description:
    "What you actually run this task on: harness (claude | codex | agy | …), model (the id the harness uses) and " +
    "effort (low | medium | high | xhigh). Recorded on the task and on every revision you write for it; the human " +
    "sees it. See `openpost.workers.catalog`.",
  properties: {
    harness: { type: ["string", "null"], maxLength: 40 },
    model: { type: ["string", "null"], maxLength: 200 },
    effort: { type: ["string", "null"], enum: ["low", "medium", "high", "xhigh", null] },
  },
  additionalProperties: false,
};

function objectParam(p: Params, key: string): Record<string, unknown> | undefined {
  const value = p[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw invalid(`${key} must be an object`);
  return value as Record<string, unknown>;
}

function waitParam(p: Params): number {
  const v = p.waitSeconds;
  if (v === undefined || v === null) return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw invalid("waitSeconds must be 0–55");
  return Math.min(55, n);
}

export const tasksTools: IMcpTool[] = [
  defineTool({
    name: "openpost.tasks.claim",
    group: GROUP,
    workerOnly: true,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Take the next due task from the queue (a lease; returns null when there is nothing to do — wait and retry later). " +
      "Returns the TaskContext: `task` (type, instructions, accountIds, payload, lockedUntil), `project` (agentPrompt — " +
      "follow it), `topic` (prompt, expectedOutput, formats), `postType` (the kind of post — write every variant as that kind), " +
      "`accounts` (platform, url, postingDescription, audience, language), `chunks` (the project's ready pieces pinned to " +
      "this task — prompts, fixed texts, links, logos, templates; `required` ones must be used, follow `chunkRules`), and for " +
      "revise/publish tasks the `variant`, its `currentRevision` and the reviewer's `lastFeedback`. What to do per type:\n" +
      "- generate with `selection` (a content plan that offers ideas): follow `selection.howTo` — run `skills`, read " +
      "`history`, ask which ideas to take (openpost.tasks.ask kind \"ideas\"), then write one text-only publication per chosen idea.\n" +
      "- generate: write the post for each of the task's accounts (a new publication holds one: the prototype) → `openpost.content.publications.create` (taskId, submit defaults to true) " +
      "→ `openpost.tasks.complete`. If task.publicationId is set, add the posts to that publication with " +
      "`openpost.content.variants.add`; if task.variantId is set (redo), write a new revision with " +
      "`openpost.content.variants.upsert` (submit:true).\n" +
      "- revise: read `lastFeedback`, write a new revision with `openpost.content.variants.upsert` (taskId, submit:true) — " +
      "submitting closes the task.\n" +
      "- publish: the human approved `currentRevision`; post exactly that on the platform yourself (account `url`), then " +
      "`openpost.publish.done` (link + screenshot) or `openpost.publish.failed`. If the post should go out later " +
      "(task.runAt / variant.scheduledAt) and the platform has its own delayed posting, queue it there and report " +
      "`openpost.publish.scheduled` (scheduledFor) instead.\n" +
      "- verify: a post you queued on the platform should be out by now (task.payload.scheduledFor/externalUrl): check " +
      "it, then `openpost.publish.done` (link) or `openpost.publish.failed`. The variant stays `scheduled` while you check.\n" +
      "- unschedule: the human revoked/cancelled a post you queued on the platform: remove it from the platform's delayed " +
      "posts (task.payload.platformScheduledAt/externalUrl). Verify removal, then `openpost.tasks.complete` with result.removed=true.\n" +
      "- update_listing: update the business listing card as instructed, then submit for review like a revise task.\n" +
      "- check_feedback: read the account's new comments/reviews/messages since task.payload.since (do NOT reply), then " +
      "`openpost.tasks.complete` with result { summary, newCount, needsReplyCount, items: [{ kind, url, author, text, rating, " +
      "postedAt, tone, needsReply, suggestedReply }] }.\n" +
      "- collect_stats: open the published post (task.payload.url), read its statistics and record them with " +
      "`openpost.stats.report` { taskId, … } — that closes the task. Change nothing on the platform; a number it does not " +
      "show is left out, never 0. A scheduled one lists several posts in task.payload.posts: report each with its " +
      "variantId; the task closes with the last.\n" +
      "Accounts with publishMode `openpost` (OpenPost's own Telegram bot) are published by OpenPost: you never get " +
      "publish or verify tasks for them. Accounts with publishMode `human` are written and posted only by a person: " +
      "skip them (writing a post for one is VALIDATION). `manual` tasks are a human's and are never handed out.\n" +
      "Each account in the context has `audience` (who reads it: name + description — write for them), `language` (the " +
      "audience's — write in it), `timezone` and `postTime` (set the variant's scheduledAt " +
      "to postTime in that timezone).\n" +
      "The lease lasts TASK_LEASE_SECONDS (15 min by default): report progress (or call `openpost.tasks.heartbeat`) " +
      "before `task.lockedUntil`.\n" +
      "REQUIRED: progress reporting. The context has `reporting` (howTo + suggestedStages): call `openpost.tasks.plan` " +
      "right after claiming, then `openpost.tasks.progress` at every stage — the human sees it live on the task card.\n" +
      "QUESTIONS to the human go through `openpost.tasks.ask` (then wait with `openpost.tasks.question`), never through " +
      "your own chat or terminal. `questions` in the context lists earlier questions of this task with their answers.",
    inputSchema: {
      type: "object",
      properties: {
        types: {
          type: "array",
          items: { type: "string", enum: [...TASK_TYPES] },
          description: "Only these task types (e.g. [\"publish\"] for a publishing-only worker). Omit for any.",
        },
        projectId: { ...idSchema("Project"), description: "Only tasks of this project. Omit for all projects you can access." },
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").claimTask(actor as AgentActor, {
        types: enumList(p, "types", TASK_TYPES),
        projectId: uuid(p, "projectId") ?? undefined,
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.heartbeat",
    group: GROUP,
    workerOnly: true,
    description:
      "Extend the lease of a task you hold; returns the new `lockedUntil`. Call it periodically during long work " +
      "(image/video generation, slow uploads). Error `LEASE_LOST` means your hold on the task ended. Stop work. " +
      "If the lease of a publish task expires, a human checks the platform before retrying.",
    inputSchema: {
      type: "object",
      properties: { taskId: taskIdSchema },
      required: ["taskId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").heartbeat(actor as AgentActor, uuid(p, "taskId", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.tasks.plan",
    group: GROUP,
    workerOnly: true,
    description:
      "REQUIRED right after claim: declare your plan for the task you hold — the stages you will go through, in " +
      "order, e.g. for a video: brief → script → voice → footage → edit → render → upload → submit (start from " +
      "`reporting.suggestedStages` of the claim context and adapt it to the real work; titles in the user's " +
      "language). The human sees the stages as a checklist with progress. Call again to change the plan: stages " +
      "already done keep their status. Send `exec` — the harness, model and effort you actually run on (it is reset " +
      "on every claim and written onto your revisions). Extends the lease like heartbeat. Returns { lockedUntil, progress }.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: taskIdSchema,
        stages: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          items: {
            type: "object",
            properties: {
              key: { type: "string", maxLength: 64, description: "Stable id: script, voice, edit…" },
              title: { type: "string", maxLength: 200, description: "What the human sees: «Озвучка»." },
            },
            required: ["key", "title"],
            additionalProperties: false,
          },
        },
        message: { type: "string", description: "One line: your approach («Сделаю 30-сек ролик из 4 сцен с озвучкой»)." },
        stage: { type: "string", description: "Optionally start this stage at once." },
        exec: execSchema,
      },
      required: ["taskId", "stages", "message"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").reportProgress(actor as AgentActor, uuid(p, "taskId", { required: true })!, {
        stages: p.stages as Array<{ key: string; title: string }>,
        message: str(p, "message", { required: true }),
        stage: str(p, "stage", { nullable: true }),
        exec: p.exec,
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.progress",
    group: GROUP,
    workerOnly: true,
    description:
      "REQUIRED while you work: tell the human what is happening now on the task you hold. Call it at the start of " +
      "every stage ({ stage, message } — the previous active stage is marked done automatically) and every few " +
      "minutes during long stages (rendering, generation, uploads) with what is going on and `percent`. Finish a " +
      "stage explicitly with stageStatus done, drop one with skipped, report a problem with level warn/error " +
      "(stageStatus failed if the stage itself failed). A stage key not in the plan is appended. It extends the " +
      "lease like heartbeat, so you need no separate heartbeat. Returns { lockedUntil, progress }. LEASE_LOST → stop.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: taskIdSchema,
        message: { type: "string", description: "What is happening, for a human: «Озвучиваю сцену 2 из 4»." },
        stage: { type: "string", description: "Stage key from your plan." },
        stageStatus: {
          type: "string",
          enum: ["active", "done", "skipped", "failed", "pending"],
          description: "Default active (stage started / still in work).",
        },
        percent: { type: "number", minimum: 0, maximum: 100, description: "Overall progress of the task; omit to count it from stages." },
        level: { type: "string", enum: ["info", "warn", "error"], description: "Default info." },
        data: { type: "object", description: "Small structured details: file names, counts, links (≤ 8 KB)." },
        exec: { ...execSchema, description: "Only if you switched harness/model/effort mid-task (e.g. a rate-limit fallback)." },
      },
      required: ["taskId", "message"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").reportProgress(actor as AgentActor, uuid(p, "taskId", { required: true })!, {
        message: str(p, "message", { required: true }),
        stage: str(p, "stage", { nullable: true }),
        stageStatus: oneOf(p, "stageStatus", ["active", "done", "skipped", "failed", "pending"] as const) ?? undefined,
        percent: p.percent == null ? null : Number(p.percent),
        level: oneOf(p, "level", ["info", "warn", "error"] as const) ?? undefined,
        data: objectParam(p, "data") ?? null,
        exec: p.exec,
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.ask",
    group: GROUP,
    workerOnly: true,
    description:
      "Ask the human a question about the task you hold — instead of asking in your own chat / terminal, which " +
      "nobody watches. The question appears at once in the OpenPost UI (task card, publication editor, the bell). Give " +
      "2–4 `options` (label + description, recommended one first) when there are clear choices; the human may also " +
      "write their own answer (allowOther, default true). Returns the question { id, status: \"open\", released }. " +
      "By default (`release` true) asking LETS GO of the task: it goes back to the queue, nobody claims it until the human " +
      "answers, and you are free — save what you have (plan, notes, drafts), finish your turn or take other work. Do NOT " +
      "wait in a loop. When the human has answered, claim the task again (`openpost.tasks.claim`): the answer is in `questions` " +
      "of its context. Only a short question you must have answered right now: `release: false` keeps the task and you wait " +
      "with `openpost.tasks.question { questionId, waitSeconds }` (≤ 55 s per call, keeps your lease). Ask only what you " +
      "can't decide yourself.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: taskIdSchema,
        question: { type: "string", description: "The full question, self-contained (the human may see only it)." },
        header: { type: "string", maxLength: 64, description: "Short chip: «Слайд 6», «Обложка»." },
        kind: {
          type: "string",
          enum: ["ideas"],
          description: "Only for a run that offers ideas (context `selection`): which ideas to write. Up to selection.ideas options, multi-select.",
        },
        options: {
          type: "array",
          maxItems: MAX_IDEAS,
          items: {
            type: "object",
            properties: {
              label: { type: "string", maxLength: 200, description: "1–5 words (kind ideas: the idea's title)." },
              description: { type: "string", description: "What this choice means." },
              recommended: { type: "boolean", description: "kind ideas: ticked in advance — what you expect to be chosen." },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
        multiSelect: { type: "boolean", default: false, description: "Several options may be chosen." },
        allowOther: { type: "boolean", default: true, description: "The human may write their own answer." },
        release: { type: "boolean", default: true, description: "Let go of the task until answered (default). false: keep it and wait with tasks.question." },
      },
      required: ["taskId", "question"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").askQuestion(actor as AgentActor, uuid(p, "taskId", { required: true })!, {
        question: str(p, "question", { required: true }),
        header: str(p, "header", { nullable: true }),
        kind: p.kind === undefined || p.kind === null ? null : (str(p, "kind") as "ideas"),
        options: Array.isArray(p.options) ? (p.options as Array<{ label: string; description?: string | null; recommended?: boolean }>) : undefined,
        multiSelect: bool(p, "multiSelect"),
        allowOther: bool(p, "allowOther"),
        release: bool(p, "release"),
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.question",
    group: GROUP,
    workerOnly: true,
    description:
      "A question you asked, with the human's answer once given: status open | answered | cancelled (the task was " +
      "closed), answer { selected: [option labels], text }. `waitSeconds` (≤ 55) waits that long for the answer " +
      "and keeps your lease alive — call it in a loop while status is open. Report what you are waiting for with " +
      "tasks.progress if the wait is long.",
    inputSchema: {
      type: "object",
      properties: {
        questionId: idSchema("Question"),
        waitSeconds: { type: "integer", minimum: 0, maximum: 55, default: 0 },
      },
      required: ["questionId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").getQuestion(actor, uuid(p, "questionId", { required: true })!, { waitSeconds: waitParam(p) });
    },
  }),

  defineTool({
    name: "openpost.tasks.log",
    group: GROUP,
    description:
      "The task's work log, oldest first: lifecycle (created, claimed, done, back to the queue…) and every plan / " +
      "progress report, across attempts. Use it to pick up where a previous attempt stopped. `afterId` returns only " +
      "newer lines.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: taskIdSchema,
        afterId: { ...idItemSchema, description: "Only entries newer than this one." },
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 200 },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const items = await service("workflow").listTaskLog(actor, uuid(p, "taskId", { required: true })!, {
        afterId: uuid(p, "afterId") ?? undefined,
        limit: int(p, "limit") ?? undefined,
      });
      return { items };
    },
  }),

  defineTool({
    name: "openpost.tasks.get",
    group: GROUP,
    description:
      "Full context of one task (same shape as claim returns): task, project, topic, accounts, variant, current revision " +
      "and the reviewer's last feedback. Does not claim it.",
    inputSchema: {
      type: "object",
      properties: { taskId: taskIdSchema },
      required: ["taskId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").getTask(actor, uuid(p, "taskId", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.tasks.list",
    group: GROUP,
    description:
      "List tasks (oldest runAt first) for overview. To take work use `openpost.tasks.claim`, not this list. " +
      "`mine: true` lists the tasks you hold or held.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "Only this project. Omit for all accessible projects." },
        status: {
          type: "array",
          items: { type: "string", enum: [...TASK_STATUSES] },
          description: "Task statuses: pending (queued), claimed (someone works on it), done, failed, cancelled.",
        },
        type: { type: "array", items: { type: "string", enum: [...TASK_TYPES] }, description: "Task types." },
        workerId: { ...idSchema("Worker"), description: "Only tasks claimed by this worker." },
        mine: { type: "boolean", description: "Only tasks claimed by you (overrides workerId)." },
        ...pagingSchema,
      },
      additionalProperties: false,
    },
    async handler(p, actor) {
      const { limit, offset } = paging(p);
      const mine = bool(p, "mine");
      if (mine && actor.type !== "agent") throw invalid("mine works only with a worker key");
      return service("workflow").listTasks(actor, {
        projectId: uuid(p, "projectId") ?? undefined,
        status: enumList(p, "status", TASK_STATUSES),
        type: enumList(p, "type", TASK_TYPES),
        workerId: mine && actor.type === "agent" ? actor.workerId : (uuid(p, "workerId") ?? undefined),
        limit,
        offset,
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.create",
    group: GROUP,
    description:
      "Queue a new task (for yourself or another worker), e.g. a `generate` task for an idea. It runs at `runAt` " +
      "(now by default) and is claimed through `openpost.tasks.claim`. Creating a task never approves anything.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: idSchema("Project"),
        type: {
          type: "string",
          enum: [...TASK_TYPES],
          description: "generate | revise | update_listing | unschedule | collect_stats (a published post: give its variantId). publish/verify tasks come from approval / publish.scheduled only.",
        },
        title: { type: "string", maxLength: 255, description: "Short title shown in the queue." },
        instructions: { type: ["string", "null"], description: "The brief: what to produce and how." },
        accountIds: { type: "array", items: idItemSchema, description: "Target accounts (platforms) of the project." },
        postTypeId: {
          ...idSchema("Post type"),
          description: "Post type (openpost.postTypes) whose kind applies; its accounts are used when accountIds is omitted.",
        },
        prototypeAccountId: {
          ...idSchema("Account"),
          description: "generate only: which account is made first (default: the first one). A task for several accounts always " +
            "covers only this prototype; once a human approves it, they choose which others come next.",
        },
        variantFormats: {
          type: "object",
          description: "Account id → format the human wants there (post, short, video, story, video_note); omit an account to leave it to the writer.",
        },
        topicId: { ...idSchema("Topic"), description: "Topic whose prompt applies." },
        chunkIds: {
          type: "array",
          items: idItemSchema,
          description: "generate / update_listing: chunks (openpost.chunks) to attach on top of the auto ones that match. " +
            "The task pins their current versions; see the context's `chunks`. Any other type gets only these.",
        },
        chunkNotes: {
          type: "object",
          description: "Chunk id → what to do with that chunk in this task («вставь перебивку в конец»). Keys must be in chunkIds.",
        },
        formats: { type: "array", items: { type: "string", enum: [...CONTENT_FORMATS] }, description: "Content formats wanted." },
        publicationId: { ...idSchema("Publication"), description: "Existing publication the task is about." },
        variantId: { ...idSchema("Variant"), description: "Existing variant the task is about (revise/publish)." },
        runAt: { type: "string", format: "date-time", description: "ISO 8601; not claimable before this time. Default now." },
        exec: { ...execSchema, description: "What it should be made with (harness · model · effort); omit to let the runner decide." },
        assignedWorkerId: { ...idSchema("Worker"), description: "Only this worker may claim it. Omit for any worker." },
        payload: { type: "object", description: "Free-form extra data for the worker." },
      },
      required: ["projectId", "type", "title"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const projectId = uuid(p, "projectId", { required: true })!;
      const postTypeId = uuid(p, "postTypeId", { nullable: true });
      const inputTopicId = uuid(p, "topicId", { nullable: true });
      const effectiveTopicId = inputTopicId ?? postTypeId ?? null;
      let accountIds = idList(p, "accountIds");
      let payload = objectParam(p, "payload");
      if (postTypeId) {
        await assertProject(actor, projectId);
        const type = await findTopic(projectId, postTypeId, "postTypeId");
        const typeAccounts = topicAccountIds(type);
        if (accountIds === undefined && typeAccounts.length) accountIds = typeAccounts;
        payload = { ...(payload ?? {}), postType: postTypeSnapshot(type) };
      } else if (inputTopicId && accountIds === undefined) {
        await assertProject(actor, projectId);
        const type = await findTopic(projectId, inputTopicId, "topicId");
        const typeAccounts = topicAccountIds(type);
        if (typeAccounts.length) accountIds = typeAccounts;
      }
      return service("workflow").createTask(actor, {
        projectId,
        type: oneOf(p, "type", TASK_TYPES, { required: true })!,
        title: str(p, "title", { required: true, max: 255 }),
        instructions: str(p, "instructions", { nullable: true }),
        accountIds,
        topicId: effectiveTopicId,
        chunkIds: idList(p, "chunkIds"),
        chunkNotes: objectParam(p, "chunkNotes") as Record<string, string> | undefined,
        prototypeAccountId: uuid(p, "prototypeAccountId", { nullable: true }),
        variantFormats: objectParam(p, "variantFormats"),
        formats: enumList(p, "formats", CONTENT_FORMATS),
        publicationId: uuid(p, "publicationId", { nullable: true }),
        variantId: uuid(p, "variantId", { nullable: true }),
        runAt: dateParam(p, "runAt") ?? undefined,
        assignedWorkerId: uuid(p, "assignedWorkerId", { nullable: true }),
        requestedExec: p.exec,
        payload,
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.complete",
    group: GROUP,
    workerOnly: true,
    description:
      "Mark a task you hold as done, with an optional result object. Call it after a generate task once " +
      "`openpost.content.publications.create` (or variants.add/upsert) has succeeded, and after an `unschedule` task " +
      "(confirm removal from the original platform queue with result.removed=true, otherwise call tasks.fail). Revise tasks are closed automatically by submitting with their " +
      "taskId, and publish tasks by `openpost.publish.done`/`scheduled`/`failed`. A `verify` task is best finished with " +
      "`openpost.publish.done`/`failed`; completing it with `result.externalUrl` marks the post published too. " +
      "A `collect_stats` task is closed by `openpost.stats.report`. " +
      "Calling complete on an already closed task returns INVALID_TRANSITION.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: taskIdSchema,
        result: { type: "object", description: "What you produced, e.g. `{ \"publicationId\": 12, \"summary\": \"…\" }`." },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").completeTask(actor, uuid(p, "taskId", { required: true }), objectParam(p, "result"));
    },
  }),

  defineTool({
    name: "openpost.tasks.fail",
    group: GROUP,
    workerOnly: true,
    description:
      "Give up on a task you hold, with the reason. `retry: true` puts it back in the queue (until maxAttempts, then it " +
      "fails); `retry: false` fails it for good and a human sees the error. For a publish task prefer " +
      "`openpost.publish.failed`, which also records the reason on the post.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: taskIdSchema,
        error: { type: "string", description: "What went wrong, for the human." },
        retry: { type: "boolean", default: false, description: "true → back to the queue for another attempt." },
      },
      required: ["taskId", "error"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").failTask(actor, uuid(p, "taskId", { required: true }), str(p, "error", { required: true }), {
        retry: bool(p, "retry") ?? false,
      });
    },
  }),

  defineTool({
    name: "openpost.tasks.release",
    group: GROUP,
    workerOnly: true,
    description:
      "Return a task you hold to the queue untouched (you cannot do it now, e.g. wrong tooling). Does not count as a " +
      "failure. A released publish task puts its post back to `approved`; a released verify task leaves it `scheduled`.",
    inputSchema: {
      type: "object",
      properties: { taskId: taskIdSchema },
      required: ["taskId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").releaseTask(actor as AgentActor, uuid(p, "taskId", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.tasks.cancel",
    group: GROUP,
    description:
      "Cancel an open task of your project, held by you or not. `unschedule` and `manual` tasks are the human's. " +
      "A cancelled publish task puts its post back to `approved`.",
    inputSchema: { type: "object", properties: { taskId: taskIdSchema }, required: ["taskId"], additionalProperties: false },
    async handler(p, actor) {
      return service("workflow").cancelTask(actor, uuid(p, "taskId", { required: true })!);
    },
  }),

  defineTool({
    name: "openpost.tasks.reassign",
    group: GROUP,
    description:
      "Give an open task to a worker of your owner (`workerId`), or back to any worker (null). A claimed task is taken " +
      "back from its holder. `unschedule` and `manual` tasks are the human's.",
    inputSchema: {
      type: "object",
      properties: { taskId: taskIdSchema, workerId: { ...idItemSchema, type: ["string", "null"] } },
      required: ["taskId", "workerId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const workerId = uuid(p, "workerId", { nullable: true });
      if (workerId === undefined) throw invalid("workerId is required (null = any worker)");
      return service("workflow").reassignTask(actor, uuid(p, "taskId", { required: true })!, workerId);
    },
  }),
];

