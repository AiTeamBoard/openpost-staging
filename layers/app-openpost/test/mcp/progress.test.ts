import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { IMcpCaller, McpServer } from "@nodeknit/app-mcp";
import { createTestDb } from "../db.js";
import { AccountModel } from "../../models/Account.js";
import { callerOfAgent } from "../../mcp/access.js";
import { WORKFLOW_GUIDE } from "../../mcp/tools/overview.js";
import { resetServices, setServices } from "../../services/registry.js";
import { createWorkerKeys } from "../../services/workerKeys.js";
import { createProjectAccess } from "../../services/workflow/access.js";
import type { AgentActor, TaskContext, TaskDTO, TaskLogEntryDTO, TaskQuestionDTO, UserActor, WorkflowService } from "../../services/workflow/contracts.js";
import type { TaskProgress } from "../../services/workflow/progress.js";
import { createWorkflowService } from "../../services/workflow/WorkflowServiceImpl.js";
import { call, callError, fakeScheduler, serverWithTools } from "./helpers.js";

describe("task progress: the agent plans its stages and reports them", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let server: McpServer;
  let workflow: WorkflowService;
  let user: UserActor;
  let agentActor: AgentActor;
  let agent: IMcpCaller;
  let other: IMcpCaller;
  let projectId: string;
  let accountId: string;

  beforeAll(async () => {
    db = await createTestDb();
    resetServices();
    const access = createProjectAccess();
    workflow = createWorkflowService({ access });
    const workerKeys = createWorkerKeys();
    setServices({ access, workflow, workerKeys, scheduler: fakeScheduler() } as never);
    server = serverWithTools();
    const ownerId = await db.fixtures.user();
    user = { type: "user", userId: ownerId, isAdmin: false };
    projectId = String((await db.fixtures.project(ownerId)).id);
    accountId = String((await AccountModel.create({ projectId, name: "YouTube", socialNetwork: "youtube", category: "video", credentials: {} })).id);
    agentActor = (await workerKeys.resolve((await workerKeys.issue(user, { name: "video-maker" })).key))!;
    agent = callerOfAgent(agentActor);
    other = callerOfAgent((await workerKeys.resolve((await workerKeys.issue(user, { name: "other" })).key))!);
  });

  afterAll(async () => {
    await db.close();
    resetServices();
  });

  it("claim tells the agent to report, with video stages for a video task", async () => {
    const task = await workflow.createTask(user, { projectId, type: "generate", title: "Shorts", accountIds: [accountId], formats: ["video"] as never });
    const ctx = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(ctx.task.id).toBe(task.id);
    expect(ctx.task.progress).toBeNull();
    expect(ctx.reporting.required).toBe(true);
    expect(ctx.reporting.tools.plan).toBe("openpost.tasks.plan");
    expect(ctx.reporting.suggestedStages.map((s) => s.key)).toEqual(expect.arrayContaining(["voice", "edit", "render"]));
    expect(WORKFLOW_GUIDE).toContain("openpost.tasks.progress");
  });

  it("plan → progress stages → percent, lease extension and log", async () => {
    const [task] = (await workflow.listTasks(user, { projectId, status: ["claimed"] })).items;
    const planned = (await call(server, agent, "openpost.tasks.plan", {
      taskId: task.id,
      message: "30-second video, 4 scenes",
      stages: [
        { key: "script", title: "Сценарий" },
        { key: "voice", title: "Озвучка" },
        { key: "edit", title: "Монтаж" },
        { key: "submit", title: "На проверку" },
      ],
    })) as { lockedUntil: string; progress: TaskProgress };
    expect(planned.progress.stages.map((s) => s.status)).toEqual(["pending", "pending", "pending", "pending"]);
    expect(planned.progress.percent).toBe(0);

    await call(server, agent, "openpost.tasks.progress", { taskId: task.id, stage: "script", message: "Пишу сценарий" });
    const voice = (await call(server, agent, "openpost.tasks.progress", { taskId: task.id, stage: "voice", message: "Озвучка 1/4" })) as {
      progress: TaskProgress;
    };
    // starting «voice» closed «script»
    expect(voice.progress.stages.map((s) => s.status)).toEqual(["done", "active", "pending", "pending"]);
    expect(voice.progress.current).toBe("voice");
    expect(voice.progress.percent).toBe(38); // (1 + 0.5) / 4
    expect(voice.progress.message).toBe("Озвучка 1/4");

    const explicit = (await call(server, agent, "openpost.tasks.progress", {
      taskId: task.id,
      stage: "voice",
      message: "Голос перегенерирую",
      level: "warn",
      percent: 45,
      data: { attempt: 2 },
    })) as { progress: TaskProgress };
    expect(explicit.progress.percent).toBe(45);

    // an unplanned stage is appended
    const extra = (await call(server, agent, "openpost.tasks.progress", { taskId: task.id, stage: "music", message: "Подбираю музыку" })) as {
      progress: TaskProgress;
    };
    expect(extra.progress.stages.map((s) => s.key)).toEqual(["script", "voice", "edit", "submit", "music"]);

    const dto = (await workflow.listTasks(user, { projectId, status: ["claimed"] })).items[0] as TaskDTO;
    expect(dto.progress?.current).toBe("music");
    expect(dto.lastActivityAt).not.toBeNull();

    const log = ((await call(server, agent, "openpost.tasks.log", { taskId: task.id })) as { items: TaskLogEntryDTO[] }).items;
    expect(log.map((e) => e.kind)).toEqual(["status", "status", "plan", "progress", "progress", "progress", "progress"]);
    expect(log[0].message).toBe("Задание создано");
    expect(log[1].stage).toBe("claimed");
    expect(log[5]).toMatchObject({ level: "warn", data: { attempt: 2 }, percent: 45 });
    const newer = ((await call(server, agent, "openpost.tasks.log", { taskId: task.id, afterId: log[5].id })) as { items: TaskLogEntryDTO[] }).items;
    expect(newer.map((e) => e.id)).toEqual([log[6].id]);
  });

  it("validates reports and refuses a worker that does not hold the task", async () => {
    const [task] = (await workflow.listTasks(user, { projectId, status: ["claimed"] })).items;
    expect((await callError(server, agent, "openpost.tasks.progress", { taskId: task.id, message: "  " })).message).toMatch(/^VALIDATION:/);
    expect(
      (await callError(server, agent, "openpost.tasks.plan", { taskId: task.id, message: "x", stages: [{ key: "a", title: "A" }, { key: "A", title: "B" }] })).message,
    ).toMatch(/^VALIDATION:.*repeated/);
    expect((await callError(server, other, "openpost.tasks.progress", { taskId: task.id, message: "hi" })).message).toMatch(/^LEASE_LOST:/);
  });

  it("questions: the agent asks, the human answers in OpenPost, the agent gets the answer", async () => {
    const task = await workflow.createTask(user, { projectId, type: "generate", title: "Слайды", accountIds: [accountId] });
    const ctx = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(ctx.task.id).toBe(task.id);
    expect(ctx.questions).toEqual([]);

    const q = (await call(server, agent, "openpost.tasks.ask", {
      taskId: task.id,
      header: "Слайд 6",
      question: "Как показать, что настроек скидки несколько?",
      options: [
        { label: "Чек-лист", description: "3–4 пункта с галочками" },
        { label: "Галочки к карточке" },
        { label: "Сам опишу" },
      ],
      release: false,
    })) as TaskQuestionDTO;
    expect(q).toMatchObject({ status: "open", released: false, header: "Слайд 6", multiSelect: false, allowOther: true });
    expect(q.options[0]).toEqual({ label: "Чек-лист", description: "3–4 пункта с галочками" });

    // nothing yet: a short wait returns the open question
    expect(((await call(server, agent, "openpost.tasks.question", { questionId: q.id, waitSeconds: 0 })) as TaskQuestionDTO).status).toBe("open");
    expect((await workflow.listQuestions(user, { projectId, status: ["open"] })).map((x) => x.id)).toEqual([q.id]);

    // validation of the human's answer
    await expect(workflow.answerQuestion(user, q.id, { selected: ["Нет такого"] })).rejects.toThrow(/Unknown option/);
    await expect(workflow.answerQuestion(user, q.id, { selected: ["Чек-лист", "Сам опишу"] })).rejects.toThrow(/one option/);
    await expect(workflow.answerQuestion(user, q.id, {})).rejects.toThrow(/Choose an option/);

    // the agent waits; the human answers meanwhile
    const waiting = call(server, agent, "openpost.tasks.question", { questionId: q.id, waitSeconds: 5 }) as Promise<TaskQuestionDTO>;
    await new Promise((r) => setTimeout(r, 200));
    await workflow.answerQuestion(user, q.id, { selected: ["Чек-лист"], text: "зелёные галочки, как в сцене 5" });
    const answered = await waiting;
    expect(answered).toMatchObject({ status: "answered", answer: { selected: ["Чек-лист"], text: "зелёные галочки, как в сцене 5" } });
    await expect(workflow.answerQuestion(user, q.id, { text: "ещё раз" })).rejects.toThrow(/already answered/);

    // the answer comes with the task context too, and both are in the log
    const again = (await call(server, agent, "openpost.tasks.get", { taskId: task.id })) as TaskContext;
    expect(again.questions[0].answer?.selected).toEqual(["Чек-лист"]);
    const kinds = (await workflow.listTaskLog(user, task.id)).map((e) => e.kind);
    expect(kinds).toContain("question");
    expect(kinds).toContain("answer");

    // an open question is cancelled when the task closes; only the holder may ask
    const open = (await call(server, agent, "openpost.tasks.ask", { taskId: task.id, question: "Цвет фона?", release: false })) as TaskQuestionDTO;
    expect(open.allowOther).toBe(true);
    expect((await callError(server, other, "openpost.tasks.ask", { taskId: task.id, question: "?" })).message).toMatch(/^LEASE_LOST:/);
    await call(server, agent, "openpost.tasks.complete", { taskId: task.id });
    expect((await workflow.getQuestion(user, open.id)).status).toBe("cancelled");
  });

  it("ask lets go of the task: nobody claims it until the human answers, then the answer comes with the claim", async () => {
    const task = await workflow.createTask(user, { projectId, type: "generate", title: "Баннер", accountIds: [accountId] });
    const ctx = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(ctx.task.id).toBe(task.id);
    const attempt = ctx.task.attempt;

    const q = (await call(server, agent, "openpost.tasks.ask", {
      taskId: task.id,
      question: "Какой цвет?",
      options: [{ label: "Тёплый" }, { label: "Холодный" }],
    })) as TaskQuestionDTO;
    expect(q).toMatchObject({ status: "open", released: true });

    // the agent is free; the task is back in the queue but nobody (not even the same agent) can claim it
    const waiting = await workflow.getTask(user, task.id);
    expect(waiting.task).toMatchObject({ status: "pending", workerId: null, attempt: attempt - 1 });
    expect(await call(server, agent, "openpost.tasks.claim")).toBeNull();
    expect(await call(server, other, "openpost.tasks.claim")).toBeNull();
    expect((await callError(server, agent, "openpost.tasks.progress", { taskId: task.id, message: "hi" })).message).toMatch(/^LEASE_LOST:/);

    // answered: claimable again, the answer is in the context
    await workflow.answerQuestion(user, q.id, { selected: ["Тёплый"], text: "закат" });
    const again = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(again.task.id).toBe(task.id);
    expect(again.questions[0]).toMatchObject({ status: "answered", answer: { selected: ["Тёплый"], text: "закат" } });
    await call(server, agent, "openpost.tasks.complete", { taskId: task.id });
  });

  it("finishing logs the lifecycle; a new claim starts with an empty plan", async () => {
    const [task] = (await workflow.listTasks(user, { projectId, status: ["claimed"] })).items;
    await call(server, agent, "openpost.tasks.release", { taskId: task.id });
    const again = (await call(server, agent, "openpost.tasks.claim")) as TaskContext;
    expect(again.task.id).toBe(task.id);
    expect(again.task.progress).toBeNull();
    await call(server, agent, "openpost.tasks.fail", { taskId: task.id, error: "render crashed" });
    const log = await workflow.listTaskLog(user, task.id);
    const statuses = log.filter((e) => e.kind === "status").map((e) => [e.stage, e.attempt]);
    expect(statuses).toEqual([
      ["created", 0],
      ["claimed", 1],
      ["pending", 1],
      ["claimed", 2],
      ["failed", 2],
    ]);
    expect(log.at(-1)).toMatchObject({ level: "error", message: "Не выполнено: render crashed" });
    // nothing to report on a closed task
    expect((await callError(server, agent, "openpost.tasks.progress", { taskId: task.id, message: "late" })).message).toMatch(/^INVALID_TRANSITION:/);
  });
});
