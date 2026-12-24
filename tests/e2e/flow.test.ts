/**
 * End-to-end: the real app in a child process (temp SQLite + temp MEDIA_ROOT), a user over the real
 * login + GraphQL, and devtools/fakeAgent.ts over /mcp with a worker key:
 * plan → generate → submit → approve VK / changes on Dzen → revise → approve Dzen → publish (VK done,
 * Dzen failed) → «Опубликовал вручную».
 *
 * Skip with E2E=0. Boots in ~10 s; the whole file runs well under a minute.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeAgent, type StepResult } from "../../devtools/fakeAgent.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const ENABLED = process.env.E2E !== "0";
const ADMIN_KEY = `e2e-admin-${Math.random().toString(36).slice(2)}`;

// ---- boot -----------------------------------------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/**
 * tsx applies experimentalDecorators only to files its tsconfig includes; app-graphql & co. are
 * symlinked from node_modules/@nodeknit into some local_modules dir (the main checkout's, when this
 * runs from a git worktree). The temp tsconfig includes wherever they really live.
 */
function writeRuntimeTsconfig(dir: string): string {
  const moduleDirs = new Set<string>([path.join(ROOT, "local_modules")]);
  const scope = path.join(ROOT, "node_modules/@nodeknit");
  for (const entry of fs.existsSync(scope) ? fs.readdirSync(scope) : []) {
    try {
      moduleDirs.add(path.dirname(fs.realpathSync(path.join(scope, entry))));
    } catch {
      // a dangling link: ignore
    }
  }
  const file = path.join(dir, "tsconfig.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      extends: path.join(ROOT, "tsconfig.runtime.json"),
      include: [
        path.join(ROOT, "index.ts"),
        path.join(ROOT, "config/**/*.ts"),
        path.join(ROOT, "devtools/**/*.ts"),
        path.join(ROOT, "layers/**/*.ts"),
        ...[...moduleDirs].flatMap((dir) => [path.join(dir, "**/*.ts"), path.join(dir, "**/*.tsx")]),
      ],
    }),
  );
  return file;
}

async function waitForHealth(base: string, child: ChildProcess, output: () => string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`app exited with ${child.exitCode}:\n${output()}`);
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`app did not answer /health in ${timeoutMs} ms:\n${output()}`);
}

// ---- HTTP helpers ---------------------------------------------------------------------------

type GqlResult<T> = { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };

let base = "";
let cookie = "";

async function gqlRaw<T = any>(query: string, variables: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<GqlResult<T>> {
  const res = await fetch(`${base}/graphql`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ query, variables }),
  });
  return (await res.json()) as GqlResult<T>;
}

/** GraphQL as the signed-in user; throws on errors. */
async function gql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const result = await gqlRaw<T>(query, variables, { Cookie: cookie });
  if (result.errors?.length) {
    throw new Error(`GraphQL: ${result.errors.map((e) => `${e.extensions?.code ?? "?"} ${e.message}`).join("; ")}`);
  }
  return result.data as T;
}

const VARIANT_FIELDS = /* GraphQL */ `
  id publicationId accountId status content mediaIds currentRevisionId currentRevisionNumber
  approvedRevisionId externalUrl screenshotMediaId screenshotUrl publishedAt errorReason needsHuman openTaskId
  account { id socialNetwork }
  media { id status mimeType url }
  events { action fromStatus toStatus comment actorType taskId }
`;

// ---- the flow -------------------------------------------------------------------------------

describe.skipIf(!ENABLED)("e2e: plan → agent → human review → publish", () => {
  let child: ChildProcess | undefined;
  let tmp = "";
  let logs = "";
  let agent: FakeAgent;
  let workerKey = "";

  const ids = { project: 0, vk: 0, dzen: 0, topic: 0, plan: 0, publication: 0, vkVariant: 0, dzenVariant: 0 };
  /** Which networks the fake agent fails to publish to. */
  const failNetworks = new Set<string>(["dzen"]);

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openpost-e2e-"));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const tsconfig = writeRuntimeTsconfig(tmp);

    const env: NodeJS.ProcessEnv = { ...process.env };
    // vitest sets NODE_ENV=test; the app's dev defaults (seed, fixture salt) need it unset.
    delete env.NODE_ENV;
    delete env.VITE_ENV;
    for (const key of Object.keys(env)) if (key.startsWith("VITEST")) delete env[key];
    Object.assign(env, {
      PORT: String(port),
      DB_DIALECT: "sqlite",
      DB_STORAGE: path.join(tmp, "openpost.sqlite"),
      MEDIA_ROOT: path.join(tmp, "media"),
      PLAN_SCHEDULER: "off",
      NOTIFIER: "off",
      MCP_ENABLED: "true",
      MCP_ADMIN_KEY: ADMIN_KEY,
      AP_PASSWORD_SALT: "FIXTURE",
      JWT_SECRET: "openpost-e2e-jwt-secret",
      PUBLIC_URL: base,
      TELEGRAM_BOT_TOKEN: "",
    });

    child = spawn(path.join(ROOT, "node_modules/.bin/tsx"), ["--tsconfig", tsconfig, "./index.ts"], {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true, // own process group: tsx starts a node child, both are killed in afterAll
    });
    child.stdout?.on("data", (data) => (logs += String(data)));
    child.stderr?.on("data", (data) => (logs += String(data)));
    await waitForHealth(base, child, () => logs.slice(-4000), 45_000);

    // The real login form: POST /auth/login sets the openpost_token cookie and redirects.
    const login = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "admin@openpost.io", password: "password" }),
      redirect: "manual",
    });
    expect(login.status).toBe(302);
    expect(login.headers.get("location")).toBe("/");
    const token = /openpost_token=([^;]+)/.exec(login.headers.get("set-cookie") ?? "")?.[1];
    expect(token, "login must set the openpost_token cookie").toBeTruthy();
    cookie = `openpost_token=${token}`;
  }, 60_000);

  afterAll(async () => {
    if (child?.pid && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            process.kill(-child!.pid!, "SIGKILL");
          } catch {
            // gone
          }
          resolve();
        }, 3000);
        child!.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      // tsx may exit before the app it started: make sure nothing of the group is left.
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("the user sets up a project, two platforms, a topic, a plan and a worker key (GraphQL)", async () => {
    const { createProject } = await gql(
      `mutation($input: ProjectInput!) { createProject(input: $input) { id name ownerId } }`,
      { input: { name: "E2E кофейня", timezone: "Europe/Moscow", agentPrompt: "Пиши тепло и коротко." } },
    );
    ids.project = createProject.id;

    const account = `mutation($projectId: ID!, $input: AccountInput!) { createAccount(projectId: $projectId, input: $input) { id socialNetwork category } }`;
    const vk = await gql(account, { projectId: ids.project, input: { name: "VK кофейни", socialNetwork: "vk", url: "https://vk.com/e2e" } });
    const dzen = await gql(account, { projectId: ids.project, input: { name: "Дзен кофейни", socialNetwork: "dzen", url: "https://dzen.ru/e2e" } });
    ids.vk = vk.createAccount.id;
    ids.dzen = dzen.createAccount.id;
    expect(dzen.createAccount.category).toBe("blog");

    const { createTopic } = await gql(
      `mutation($projectId: ID!, $input: TopicInput!) { createTopic(projectId: $projectId, input: $input) { id } }`,
      { projectId: ids.project, input: { name: "Новинки меню", prompt: "Расскажи о новинке", formats: ["text", "image"] } },
    );
    ids.topic = createTopic.id;

    const { createContentPlan } = await gql(
      `mutation($projectId: ID!, $input: ContentPlanInput!) {
         createContentPlan(projectId: $projectId, input: $input) { id cron accountIds nextRunAt }
       }`,
      {
        projectId: ids.project,
        input: {
          name: "Каждый день",
          schedule: { frequency: "daily", time: "10:00" },
          brief: "Пост о сезонном напитке",
          topicId: ids.topic,
          accountIds: [ids.vk, ids.dzen],
          formats: ["text", "image"],
        },
      },
    );
    ids.plan = createContentPlan.id;
    expect(createContentPlan.accountIds).toEqual([ids.vk, ids.dzen]);

    const { issueWorkerKey } = await gql(
      `mutation($name: String!, $p: [ID!]) { issueWorkerKey(name: $name, allowedProjectIds: $p) { key header mcpUrl worker { id status } } }`,
      { name: "fake agent", p: [ids.project] },
    );
    workerKey = issueWorkerKey.key;
    expect(workerKey).toMatch(/^opw_/);
    agent = new FakeAgent({
      url: base,
      key: workerKey,
      projectId: ids.project,
      log: () => undefined,
      failPublish: (context) => {
        const account = context.accounts.find((item) => item.id === context.variant?.accountId);
        return failNetworks.has(account?.socialNetwork ?? "");
      },
    });
    const tools = await agent.connect();
    expect(tools).toContain("openpost.tasks.claim");
  });

  it("runPlanNow creates a generate task; the agent makes the prototype, then the platform the user picks", async () => {
    const { runPlanNow } = await gql(`mutation($id: ID!) { runPlanNow(id: $id) { planId taskId task { type status accountIds } } }`, {
      id: ids.plan,
    });
    expect(runPlanNow.task).toMatchObject({ type: "generate", status: "pending" });

    const step = (await agent.step()) as StepResult;
    expect(step).not.toBeNull();
    expect(step.context.task.id).toBe(runPlanNow.taskId);
    expect(step.outcome.kind).toBe("generated");
    if (step.outcome.kind !== "generated") return;
    ids.publication = step.outcome.publicationId;
    expect(step.outcome.variantIds).toHaveLength(1);

    // The user approves the prototype and picks Dzen; then takes the approval back for the steps below.
    const prototypeId = step.outcome.variantIds[0];
    const proto = await gql(`query($id: ID!) { variant(id: $id) { currentRevisionId } }`, { id: prototypeId });
    await gql(`mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status } }`, {
      v: prototypeId,
      r: proto.variant.currentRevisionId,
    });
    const state = await gql(`query($id: ID!) { publication(id: $id) { prototype { approved waitingAccountIds } } }`, { id: ids.publication });
    expect(state.publication.prototype).toEqual({ approved: true, waitingAccountIds: [ids.dzen] });
    await gql(`mutation($p: ID!, $a: [ID!]!) { continuePrototype(publicationId: $p, accountIds: $a) { id } }`, {
      p: ids.publication,
      a: [ids.dzen],
    });
    expect(((await agent.step(["generate"])) as StepResult).outcome.kind).toBe("generated");
    await gql(`mutation($v: ID!) { revokeApproval(variantId: $v) { status } }`, { v: prototypeId });

    const { publication } = await gql(`query($id: ID!) { publication(id: $id) { id rollup variants { ${VARIANT_FIELDS} } } }`, {
      id: ids.publication,
    });
    expect(publication.variants).toHaveLength(2);
    for (const variant of publication.variants) {
      expect(variant.status).toBe("pending_review");
      expect(variant.mediaIds).toHaveLength(1);
      expect(variant.media[0]).toMatchObject({ status: "ready", mimeType: "image/png" });
    }
    ids.vkVariant = publication.variants.find((v: any) => v.accountId === ids.vk).id;
    ids.dzenVariant = publication.variants.find((v: any) => v.accountId === ids.dzen).id;

    const { task } = await gql(`query($id: ID!) { task(id: $id) { task { status } } }`, { id: runPlanNow.taskId });
    expect(task.task.status).toBe("done");
  });

  it("the agent cannot approve: no such tool, its key is no GraphQL session, keys in the URL are refused", async () => {
    const search = await fetch(`${base}/mcp/search?q=approve`, { headers: { Authorization: `Bearer ${workerKey}` } });
    expect(search.status).toBe(200);
    const found = (await search.json()) as { tools: Array<{ name: string }> };
    expect(found.tools.filter((tool) => /approve|reject|revoke/i.test(tool.name))).toEqual([]);

    const catalogue = await agent.catalogue();
    const allTools = catalogue.groups.flatMap((group) => group.tools.map((tool) => tool.name));
    expect(allTools.filter((name) => /approve|reject|revoke/i.test(name))).toEqual([]);

    const call = await fetch(`${base}/mcp/call/openpost.review.approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${workerKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ variantId: ids.vkVariant }),
    });
    expect(call.status).toBe(404);

    const variant = await gql(`query($id: ID!) { variant(id: $id) { currentRevisionId } }`, { id: ids.vkVariant });
    const asAgent = await gqlRaw(
      `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status } }`,
      { v: ids.vkVariant, r: variant.variant.currentRevisionId },
      { Authorization: `Bearer ${workerKey}` },
    );
    expect(asAgent.errors?.[0]?.extensions?.code).toBe("UNAUTHENTICATED");

    const queryKey = await fetch(`${base}/mcp?mcp_key=${encodeURIComponent(workerKey)}`);
    expect(queryKey.status).toBe(401);
    const queryAdminKey = await fetch(`${base}/mcp/call/openpost.tasks.claim?mcp_key=${encodeURIComponent(ADMIN_KEY)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(queryAdminKey.status).toBe(401);

    // Still waiting for a human.
    const after = await gql(`query($id: ID!) { variant(id: $id) { status approvedRevisionId } }`, { id: ids.vkVariant });
    expect(after.variant).toEqual({ status: "pending_review", approvedRevisionId: null });
  });

  it("the user approves VK and requests changes on Dzen; the agent revises Dzen; the user approves it", async () => {
    const vk = await gql(`query($id: ID!) { variant(id: $id) { currentRevisionId } }`, { id: ids.vkVariant });
    const { approveVariant } = await gql(
      `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r, comment: "ок") { status approvedRevisionId } }`,
      { v: ids.vkVariant, r: vk.variant.currentRevisionId },
    );
    expect(approveVariant).toEqual({ status: "approved", approvedRevisionId: vk.variant.currentRevisionId });

    const feedback = "Добавьте цену и время работы";
    const { requestChanges } = await gql(
      `mutation($v: ID!, $c: String!) { requestChanges(variantId: $v, comment: $c) { status openTaskId } }`,
      { v: ids.dzenVariant, c: feedback },
    );
    expect(requestChanges.status).toBe("changes_requested");

    // Only the revise task: the VK publish task waits for its own claim (types filter).
    const revise = (await agent.step(["revise"])) as StepResult;
    expect(revise.context.task.type).toBe("revise");
    expect(revise.context.variant?.id).toBe(ids.dzenVariant);
    expect(revise.context.lastFeedback).toBe(feedback);
    expect(revise.outcome).toMatchObject({ kind: "revised", variantId: ids.dzenVariant, feedback });

    const dzen = await gql(`query($id: ID!) { variant(id: $id) { status currentRevisionId currentRevisionNumber content } }`, {
      id: ids.dzenVariant,
    });
    expect(dzen.variant.status).toBe("pending_review");
    expect(dzen.variant.currentRevisionNumber).toBe(2);
    expect(dzen.variant.content).toContain(feedback);

    const { task } = await gql(`query($id: ID!) { task(id: $id) { task { status } } }`, { id: revise.context.task.id });
    expect(task.task.status).toBe("done");

    const approved = await gql(
      `mutation($v: ID!, $r: ID!) { approveVariant(variantId: $v, expectedRevisionId: $r) { status } }`,
      { v: ids.dzenVariant, r: dzen.variant.currentRevisionId },
    );
    expect(approved.approveVariant.status).toBe("approved");
  });

  it("the agent publishes one task at a time: VK done with a link and a screenshot, Dzen failed (needs a human)", async () => {
    const outcomes: StepResult[] = [];
    for (let i = 0; i < 2; i += 1) {
      const result = await agent.step(["publish"]);
      expect(result, `publish task #${i + 1}`).not.toBeNull();
      outcomes.push(result!);
    }
    expect(await agent.step()).toBeNull();

    const byVariant = new Map(outcomes.map((result) => [result.context.variant?.id, result.outcome]));
    expect(byVariant.get(ids.vkVariant)).toMatchObject({ kind: "published" });
    expect(byVariant.get(ids.dzenVariant)).toMatchObject({ kind: "publish_failed" });

    // The registry.
    const { variants } = await gql(`query($f: VariantFilterInput) { variants(filter: $f) { total items { ${VARIANT_FIELDS} } } }`, {
      f: { projectId: ids.project },
    });
    const vk = variants.items.find((v: any) => v.id === ids.vkVariant);
    const dzen = variants.items.find((v: any) => v.id === ids.dzenVariant);
    expect(vk).toMatchObject({ status: "published", needsHuman: false });
    expect(vk.externalUrl).toMatch(/^https:\/\/example\.com\/vk\/posts\//);
    expect(vk.screenshotMediaId).toMatch(/^[0-9a-f-]{36}$/);
    expect(vk.screenshotUrl).toBe(`/media/${vk.screenshotMediaId}`);
    expect(vk.publishedAt).toBeTruthy();
    expect(dzen).toMatchObject({ status: "failed", needsHuman: true });
    expect(dzen.errorReason).toContain("captcha");

    const { variants: needsHelp } = await gql(`query($f: VariantFilterInput) { variants(filter: $f) { items { id } } }`, {
      f: { projectId: ids.project, needsHuman: true },
    });
    expect(needsHelp.items.map((v: any) => v.id)).toEqual([ids.dzenVariant]);

    // Media: cookie → 200 with the PNG bytes, nothing → 401.
    const withCookie = await fetch(`${base}/media/${vk.screenshotMediaId}`, { headers: { Cookie: cookie } });
    expect(withCookie.status).toBe(200);
    expect(withCookie.headers.get("content-type")).toBe("image/png");
    const bytes = new Uint8Array(await withCookie.arrayBuffer());
    expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const anonymous = await fetch(`${base}/media/${vk.screenshotMediaId}`);
    expect(anonymous.status).toBe(401);
    const postImage = await fetch(`${base}${vk.media[0].url}`, { headers: { Cookie: cookie } });
    expect(postImage.status).toBe(200);

    // The journal: the full chain of statuses.
    const chain = (variant: any) =>
      variant.events.filter((e: any) => e.toStatus && e.toStatus !== e.fromStatus).map((e: any) => e.toStatus);
    expect(chain(vk)).toEqual(expect.arrayContaining(["pending_review", "approved", "publishing", "published"]));
    expect(isSubsequence(["pending_review", "approved", "publishing", "published"], chain(vk))).toBe(true);
    expect(
      isSubsequence(["pending_review", "changes_requested", "pending_review", "approved", "publishing", "failed"], chain(dzen)),
    ).toBe(true);
    const actions = (variant: any) => variant.events.map((e: any) => e.action);
    expect(actions(vk)).toEqual(expect.arrayContaining(["submitted", "approved", "publish_started", "published"]));
    expect(actions(dzen)).toEqual(
      expect.arrayContaining(["submitted", "changes_requested", "revision_added", "approved", "publish_started", "publish_failed"]),
    );
    const decisions = dzen.events.filter((e: any) => ["approved", "changes_requested"].includes(e.action));
    expect(decisions.every((e: any) => e.actorType === "user")).toBe(true);
    expect(dzen.events.find((e: any) => e.action === "changes_requested").comment).toBe("Добавьте цену и время работы");
  });

  it("the user marks Dzen as published manually", async () => {
    const { markPublishedManually } = await gql(
      `mutation($v: ID!, $u: String!) { markPublishedManually(variantId: $v, externalUrl: $u) { ${VARIANT_FIELDS} } }`,
      { v: ids.dzenVariant, u: "https://dzen.ru/a/e2e-manual" },
    );
    expect(markPublishedManually).toMatchObject({
      status: "published",
      externalUrl: "https://dzen.ru/a/e2e-manual",
      needsHuman: false,
    });
    expect(markPublishedManually.events.map((e: any) => e.action)).toContain("manual_published");

    const { publication } = await gql(`query($id: ID!) { publication(id: $id) { rollup variants { status } } }`, {
      id: ids.publication,
    });
    expect(publication.variants.map((v: any) => v.status)).toEqual(["published", "published"]);
    expect(publication.rollup).toBe("published");
  });

  it("a plan that offers ideas: settings and the run button (GraphQL), question and texts (MCP), history", async () => {
    const account = await gql(`mutation($projectId: ID!, $input: AccountInput!) { createAccount(projectId: $projectId, input: $input) { id } }`, {
      projectId: ids.project,
      input: { name: "Телеграм кофейни", socialNetwork: "telegram", url: "https://t.me/e2e" },
    });
    const telegram = account.createAccount.id;

    const PLAN = `id ideas picks askIdeas skills exec { harness model effort }`;
    const input = {
      name: "Идеи недели",
      schedule: { frequency: "weekly", time: "10:00", weekdays: [1] },
      brief: "Про доставку",
      topicId: ids.topic,
      accountIds: [ids.vk, telegram],
      ideas: 4,
      picks: 2,
      skills: ["/feed-ideas"],
      exec: { harness: "claude", model: "sonnet", effort: "medium" },
    };
    const CREATE = `mutation($projectId: ID!, $input: ContentPlanInput!) { createContentPlan(projectId: $projectId, input: $input) { ${PLAN} } }`;
    const noTelegram = await gqlRaw(CREATE, { projectId: ids.project, input: { ...input, accountIds: [ids.vk] } }, { Cookie: cookie });
    expect(noTelegram.errors?.[0]?.extensions?.code).toBe("VALIDATION");
    const { createContentPlan: plan } = await gql(CREATE, { projectId: ids.project, input });
    expect(plan).toMatchObject({ ideas: 4, picks: 2, askIdeas: true, skills: ["feed-ideas"], exec: input.exec });

    const RUN = `mutation($id: ID!, $input: PlanRunInput) {
      runPlanNow(id: $id, input: $input) { taskId task { accountIds requestedExec { harness model effort } } }
    }`;
    const { runPlanNow } = await gql(RUN, { id: plan.id, input: { note: "Без праздников", exec: { effort: "high" } } });
    expect(runPlanNow.task).toEqual({ accountIds: [telegram], requestedExec: { harness: "claude", model: "sonnet", effort: "high" } });
    const twice = await gqlRaw(RUN, { id: plan.id }, { Cookie: cookie });
    expect(twice.errors?.[0]?.extensions?.code).toBe("CONFLICT");

    const { execCatalog } = await gql(`{ execCatalog }`);
    expect(execCatalog.harnesses.map((h: any) => h.key)).toContain("claude");

    const taskId: string = runPlanNow.taskId;
    const claim = () => agent.claim(["generate"]) as Promise<any>;
    const first = await claim();
    expect(first.task.id).toBe(taskId);
    expect(first).toMatchObject({ runNote: "Без праздников", skills: ["feed-ideas"], selection: { ideas: 4, picks: 2, answered: false } });
    await agent.call("openpost.tasks.ask", {
      taskId,
      kind: "ideas",
      question: "Какие темы берём?",
      options: [1, 2, 3, 4].map((n) => ({ label: `Тема ${n}`, description: `Суть ${n}`, recommended: n <= 2 })),
    });

    const { taskQuestions } = await gql(`{ taskQuestions { id taskId kind multiSelect allowOther options { label recommended } } }`);
    const question = taskQuestions.find((q: any) => q.taskId === taskId);
    expect(question).toMatchObject({ kind: "ideas", multiSelect: true, allowOther: true });
    expect(question.options.filter((o: any) => o.recommended).map((o: any) => o.label)).toEqual(["Тема 1", "Тема 2"]);
    await gql(`mutation($id: ID!, $selected: [String!]) { answerTaskQuestion(id: $id, selected: $selected) { id } }`, {
      id: question.id,
      selected: ["Тема 1", "Тема 3"],
    });

    const second = await claim();
    expect(second.selection).toMatchObject({ answered: true, limit: 2 });
    for (const name of ["Тема 1", "Тема 3"]) {
      await agent.call("openpost.content.publications.create", {
        projectId: ids.project,
        name,
        taskId,
        variants: [{ accountId: telegram, content: `${name}: текст для канала` }],
      });
    }
    await agent.call("openpost.tasks.complete", { taskId, result: { summary: "2 поста" } });

    const { task } = await gql(`query($id: ID!) { task(id: $id) { task { status madePublications { name } } skills runNote selection } }`, {
      id: taskId,
    });
    expect(task.task).toEqual({ status: "done", madePublications: [{ name: "Тема 1" }, { name: "Тема 3" }] });
    expect(task).toMatchObject({ skills: ["feed-ideas"], runNote: "Без праздников", selection: { ideas: 4, picks: 2 } });

    const history = (await agent.call("openpost.plans.history", { id: plan.id })) as any;
    expect(history.posts.map((p: any) => [p.name, p.outcome])).toEqual([["Тема 3", "waiting"], ["Тема 1", "waiting"]]);
    expect(history.ideaRounds[0].chosen.map((i: any) => i.title)).toEqual(["Тема 1", "Тема 3"]);
    expect(history.ideaRounds[0].passed.map((i: any) => i.title)).toEqual(["Тема 2", "Тема 4"]);
  });
});

/** `needle` appears in `haystack` in order (not necessarily contiguous). */
function isSubsequence(needle: string[], haystack: string[]): boolean {
  let i = 0;
  for (const item of haystack) if (item === needle[i]) i += 1;
  return i === needle.length;
}
