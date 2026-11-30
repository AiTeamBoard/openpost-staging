import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../test/db.js";
import { AccountModel } from "../../models/Account.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { RubricModel } from "../../models/Rubric.js";
import { forbidden, WorkflowError, type Actor, type CreateTaskInput, type ProjectAccess, type TaskDTO, type WorkflowService } from "../workflow/contracts.js";
import { createPlanScheduler, cronFromSchedule, scheduleFromCron, type PlanSchedule } from "./PlanSchedulerImpl.js";

const silent = { info() {}, warn() {}, error() {} };

function fakeWorkflow() {
  const calls: Array<{ actor: Actor; input: CreateTaskInput }> = [];
  const expired: Date[] = [];
  let seq = 0;
  let failFor: ((input: CreateTaskInput) => boolean) | null = null;
  const wf = {
    async createTask(actor: Actor, input: CreateTaskInput) {
      if (failFor?.(input)) throw new Error("boom");
      calls.push({ actor, input });
      seq += 1;
      return { id: seq, projectId: input.projectId } as TaskDTO;
    },
    async expireLeases(now?: Date) {
      expired.push(now!);
      return 0;
    },
  } as unknown as WorkflowService;
  return { wf, calls, expired, failOn: (fn: (input: CreateTaskInput) => boolean) => (failFor = fn) };
}

const access = (allowedProjectIds: number[]): ProjectAccess => ({
  async projectIdsFor() {
    return allowedProjectIds;
  },
  async assertProject(actor, projectId) {
    if (actor.type === "system") return;
    if (!allowedProjectIds.includes(projectId)) throw forbidden();
  },
});

describe("PlanScheduler", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let projectId: number;
  let accA: number;
  let accB: number;
  let accOff: number;
  let topicId: number;

  beforeAll(async () => {
    db = await createTestDb();
    const owner = await db.fixtures.user();
    const project = await db.fixtures.project(owner, { agentPrompt: "Пиши дружелюбно", timezone: "Europe/Moscow" });
    projectId = project.id;
    const mk = (name: string, isActive = true) =>
      AccountModel.create({ projectId, name, socialNetwork: "vk", category: "social", credentials: {}, isActive } as never);
    accA = (await mk("VK")).id;
    accB = (await mk("Дзен")).id;
    accOff = (await mk("Off", false)).id;
    topicId = (await RubricModel.create({ projectId, name: "Экспертная статья", prompt: "p", expectedOutput: "e", formats: ["text"] } as never)).id;
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await ContentPlanModel.destroy({ where: {} });
  });

  const plan = (extra: Record<string, unknown> = {}) =>
    ContentPlanModel.create({
      projectId,
      name: "Блог",
      cron: "0 10 * * 1",
      brief: "Статья недели",
      accountIds: [accA, accOff, accB],
      formats: ["text", "image"],
      topicId,
      ...extra,
    } as never);

  const make = (wf: WorkflowService, now = new Date("2026-12-07T07:00:30Z")) =>
    createPlanScheduler({ workflow: () => wf, access: () => access([projectId]), now: () => now, log: silent });

  it("due plan creates exactly one task with a snapshot and advances nextRunAt", async () => {
    const { wf, calls, expired } = fakeWorkflow();
    const now = new Date("2026-12-07T07:00:30Z"); // Monday 10:00:30 MSK
    const p = await plan({ nextRunAt: new Date("2026-12-07T07:00:00Z") });
    const s = make(wf, now);

    expect(await s.tick(now)).toBe(1);
    expect(calls).toHaveLength(1);
    const { actor, input } = calls[0];
    expect(actor).toEqual({ type: "system" });
    expect(input).toMatchObject({
      projectId,
      type: "generate",
      title: "Блог — 07.12.2026 10:00",
      instructions: "Статья недели",
      accountIds: [accA, accB], // inactive account dropped, order kept
      topicId,
      formats: ["text", "image"],
      planId: p.id,
    });
    expect(input.payload).toMatchObject({
      plan: { id: p.id, name: "Блог", brief: "Статья недели", accountIds: [accA, accB] },
      project: { agentPrompt: "Пиши дружелюбно", timezone: "Europe/Moscow" },
      topic: { id: topicId, name: "Экспертная статья", prompt: "p", expectedOutput: "e", formats: ["text"] },
    });
    expect(expired).toEqual([now]);

    await p.reload();
    expect(p.nextRunAt!.toISOString()).toBe("2026-12-14T07:00:00.000Z");
    expect(p.lastRunAt!.toISOString()).toBe(now.toISOString());
  });

  it("not-yet-due plan is left alone", async () => {
    const { wf, calls } = fakeWorkflow();
    await plan({ nextRunAt: new Date("2026-12-07T07:01:00Z") });
    expect(await make(wf).tick(new Date("2026-12-07T07:00:30Z"))).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("timezone: 0 10 * * 1 in Europe/Moscow fires at 07:00Z on Mondays", () => {
    const { wf } = fakeWorkflow();
    const runs = make(wf).preview("0 10 * * 1", "Europe/Moscow", 3, new Date("2026-12-01T00:00:00Z"));
    expect(runs).toEqual(["2026-12-07T07:00:00.000Z", "2026-12-14T07:00:00.000Z", "2026-12-21T07:00:00.000Z"]);
    for (const r of runs) expect(new Date(r).getUTCDay()).toBe(1);
  });

  it("double tick creates one task", async () => {
    const { wf, calls } = fakeWorkflow();
    await plan({ nextRunAt: new Date("2026-12-07T07:00:00Z") });
    const s = make(wf);
    const now = new Date("2026-12-07T07:00:30Z");
    expect(await s.tick(now)).toBe(1);
    expect(await s.tick(now)).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("concurrent ticks from two instances create one task", async () => {
    const { wf, calls } = fakeWorkflow();
    await plan({ nextRunAt: new Date("2026-12-07T07:00:00Z") });
    await plan({ name: "VK", nextRunAt: new Date("2026-12-07T06:00:00Z") });
    const now = new Date("2026-12-07T07:00:30Z");
    const a = make(wf, now);
    const b = make(wf, now);
    const results = await Promise.all([a.tick(now), b.tick(now), a.tick(now), b.tick(now)]);
    expect(results.reduce((x, y) => x + y, 0)).toBe(2);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.input.planId)).size).toBe(2);
  });

  it("missed runs collapse into one task; nextRunAt computed from now", async () => {
    const { wf, calls } = fakeWorkflow();
    // Daily at 10:00 MSK, server was down for ~5 days.
    const p = await plan({ cron: "0 10 * * *", nextRunAt: new Date("2026-12-02T07:00:00Z") });
    const now = new Date("2026-12-07T12:00:00Z");
    const s = make(wf, now);
    expect(await s.tick(now)).toBe(1);
    expect(await s.tick(now)).toBe(0);
    expect(calls).toHaveLength(1);
    await p.reload();
    expect(p.nextRunAt!.toISOString()).toBe("2026-12-08T07:00:00.000Z");
  });

  it("inactive plan is ignored", async () => {
    const { wf, calls } = fakeWorkflow();
    const p = await plan({ isActive: false, nextRunAt: new Date("2026-12-07T07:00:00Z") });
    expect(await make(wf).tick(new Date("2026-12-07T07:00:30Z"))).toBe(0);
    expect(calls).toHaveLength(0);
    await p.reload();
    expect(p.lastRunAt).toBeNull();
  });

  it("plan with no active accounts is skipped but still advanced", async () => {
    const { wf, calls } = fakeWorkflow();
    const p = await plan({ accountIds: [accOff], nextRunAt: new Date("2026-12-07T07:00:00Z") });
    expect(await make(wf).tick(new Date("2026-12-07T07:00:30Z"))).toBe(0);
    expect(calls).toHaveLength(0);
    await p.reload();
    expect(p.nextRunAt!.toISOString()).toBe("2026-12-14T07:00:00.000Z");
  });

  it("an error in one plan doesn't block the others", async () => {
    const f = fakeWorkflow();
    const bad = await plan({ name: "Bad", nextRunAt: new Date("2026-12-07T06:00:00Z") });
    const broken = await plan({ name: "Broken cron", cron: "nonsense here a b c", nextRunAt: new Date("2026-12-07T06:30:00Z") });
    const good = await plan({ name: "Good", nextRunAt: new Date("2026-12-07T07:00:00Z") });
    f.failOn((input) => input.planId === bad.id);
    const now = new Date("2026-12-07T07:00:30Z");
    expect(await make(f.wf, now).tick(now)).toBe(1);
    expect(f.calls.map((c) => c.input.planId)).toEqual([good.id]);
    expect(f.expired).toHaveLength(1);
    await broken.reload();
    expect(broken.nextRunAt).toBeNull();
  });

  it("runNow creates a task immediately, sets lastRunAt, keeps nextRunAt", async () => {
    const { wf, calls } = fakeWorkflow();
    const next = new Date("2026-12-14T07:00:00Z");
    const p = await plan({ nextRunAt: next });
    const now = new Date("2026-12-08T09:30:00Z");
    const s = make(wf, now);
    const user: Actor = { type: "user", userId: 1, isAdmin: false };
    const res = await s.runNow(user, p.id);
    expect(res).toEqual({ planId: p.id, taskId: 1, ranAt: now.toISOString() });
    expect(calls).toHaveLength(1);
    expect(calls[0].actor).toBe(user);
    expect(calls[0].input).toMatchObject({ type: "generate", planId: p.id, title: "Блог — 08.12.2026 12:30" });
    await p.reload();
    expect(p.nextRunAt!.toISOString()).toBe(next.toISOString());
    expect(p.lastRunAt!.toISOString()).toBe(now.toISOString());
  });

  it("runNow checks project access", async () => {
    const { wf, calls } = fakeWorkflow();
    const p = await plan({ nextRunAt: null });
    const s = createPlanScheduler({ workflow: () => wf, access: () => access([]), log: silent });
    await expect(s.runNow({ type: "user", userId: 2, isAdmin: false }, p.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(s.runNow({ type: "system" }, 999999)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls).toHaveLength(0);
  });

  it("preview returns the next N ISO times", () => {
    const { wf } = fakeWorkflow();
    const s = make(wf);
    expect(s.preview("30 9 * * *", "UTC", 2, new Date("2026-12-01T10:00:00Z"))).toEqual([
      "2026-12-02T09:30:00.000Z",
      "2026-12-03T09:30:00.000Z",
    ]);
    // default count = 3, from = now()
    expect(s.preview("0 10 * * 1", "Europe/Moscow")).toEqual([
      "2026-12-14T07:00:00.000Z",
      "2026-12-21T07:00:00.000Z",
      "2026-12-28T07:00:00.000Z",
    ]);
  });

  it("invalid cron or timezone throws VALIDATION", () => {
    const { wf } = fakeWorkflow();
    const s = make(wf);
    for (const cron of ["", "0 10 * *", "0 0 10 * * 1", "61 10 * * *", "0 10 * * 8", "foo bar baz qux quux"]) {
      expect(() => s.preview(cron, "UTC"), cron).toThrowError(WorkflowError);
      try {
        s.preview(cron, "UTC");
      } catch (e) {
        expect((e as WorkflowError).code).toBe("VALIDATION");
      }
    }
    expect(() => s.preview("0 10 * * 1", "Nope/Zone")).toThrow(expect.objectContaining({ code: "VALIDATION" }));
  });

  it("reschedule recomputes nextRunAt, nulls it for inactive plans", async () => {
    const { wf } = fakeWorkflow();
    const s = make(wf, new Date("2026-12-07T07:00:30Z"));
    const p = await plan({ nextRunAt: null });
    await s.reschedule(p.id);
    await p.reload();
    expect(p.nextRunAt!.toISOString()).toBe("2026-12-14T07:00:00.000Z");
    await p.update({ isActive: false });
    await s.reschedule(p.id);
    await p.reload();
    expect(p.nextRunAt).toBeNull();
  });

  it("start() initialises nextRunAt for active plans; stop() clears the timer", async () => {
    const { wf } = fakeWorkflow();
    const s = createPlanScheduler({ workflow: () => wf, access: () => access([projectId]), now: () => new Date("2026-12-07T07:00:30Z"), tickSeconds: 3600, log: silent });
    const active = await plan({ nextRunAt: null });
    const off = await plan({ isActive: false, nextRunAt: null });
    s.start();
    await new Promise((r) => setTimeout(r, 50));
    s.stop();
    await active.reload();
    await off.reload();
    expect(active.nextRunAt!.toISOString()).toBe("2026-12-14T07:00:00.000Z");
    expect(off.nextRunAt).toBeNull();
  });
});

describe("cronFromSchedule / scheduleFromCron", () => {
  const cases: Array<[PlanSchedule, string]> = [
    [{ frequency: "daily", time: "09:05" }, "5 9 * * *"],
    [{ frequency: "weekly", time: "10:00", weekdays: [1] }, "0 10 * * 1"],
    [{ frequency: "weekly", time: "18:30", weekdays: [1, 3, 5, 7] }, "30 18 * * 0,1,3,5"],
    [{ frequency: "monthly", time: "00:00", monthDay: 15 }, "0 0 15 * *"],
  ];

  it("round-trips", () => {
    for (const [schedule, cron] of cases) {
      expect(cronFromSchedule(schedule)).toBe(cron);
      expect(scheduleFromCron(cron)).toEqual(schedule);
    }
  });

  it("normalises weekdays and parses ranges", () => {
    expect(cronFromSchedule({ frequency: "weekly", time: "7:00", weekdays: [5, 1, 1] })).toBe("0 7 * * 1,5");
    expect(scheduleFromCron("0 9 * * 1-5")).toEqual({ frequency: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5] });
    expect(cronFromSchedule({ frequency: "monthly", time: "12:00" })).toBe("0 12 1 * *");
  });

  it("returns null for custom crons", () => {
    for (const cron of ["*/15 * * * *", "0 10 1 1 *", "0 10 1 * 1", "0 9-17 * * *", "bad"]) expect(scheduleFromCron(cron)).toBeNull();
  });

  it("rejects bad input", () => {
    expect(() => cronFromSchedule({ frequency: "daily", time: "25:00" })).toThrow(WorkflowError);
    expect(() => cronFromSchedule({ frequency: "weekly", time: "10:00", weekdays: [] })).toThrow(WorkflowError);
    expect(() => cronFromSchedule({ frequency: "weekly", time: "10:00", weekdays: [0] })).toThrow(WorkflowError);
    expect(() => cronFromSchedule({ frequency: "monthly", time: "10:00", monthDay: 32 })).toThrow(WorkflowError);
  });
});
