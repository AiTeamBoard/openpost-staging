/**
 * «Действует от моего имени» against the real app: the owner issues a key and allows it, the agent asks for a sign-in
 * address over MCP, the browser it opens is the owner — until the owner takes the permission back.
 *
 * Skip with E2E=0 (boots in ~10 s).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootApp, type App } from "./harness.js";

describe.skipIf(process.env.E2E === "0")("an agent's browser sign-in", () => {
  let app: App;

  beforeAll(async () => {
    app = await bootApp();
  }, 90_000);
  afterAll(async () => {
    await app?.stop();
  });

  const tool = async (key: string, method: string, params: Record<string, unknown> = {}) => {
    const res = await fetch(`${app.base}/agent/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return ((await res.json()) as { result: any }).result;
  };

  const page = (path: string, cookie: string) => fetch(`${app.base}${path}`, { headers: { cookie }, redirect: "manual" });

  it("signs in over MCP, stays within what an agent may do, and ends with the permission", async () => {
    const issued = await app.gql<{ issueWorkerKey: { key: string; worker: { id: string } } }>(
      `mutation { issueWorkerKey(name: "dot") { key worker { id } } }`,
    );
    const { key, worker } = issued.issueWorkerKey;
    const names = async () => ((await tool(key, "tools/list")).tools as Array<{ name: string }>).map((t) => t.name);
    expect(await names()).not.toContain("browser_loginLink");

    const allow = (allowed: boolean) =>
      app.gql(`mutation($id: ID!, $allowed: Boolean!) { setWorkerActsForOwner(id: $id, allowed: $allowed) { actsForOwner } }`, {
        id: worker.id,
        allowed,
      });
    await allow(true);
    expect(await names()).toEqual(expect.arrayContaining(["browser_loginLink", "review_approve"]));

    const called = await tool(key, "tools/call", { name: "browser_loginLink", arguments: {} });
    const { url } = JSON.parse(called.content[0].text) as { url: string };
    expect(url.startsWith(`${app.base}/auth/agent?code=`)).toBe(true);
    const signedIn = await fetch(url, { redirect: "manual" });
    expect(signedIn.status).toBe(303);
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
    expect((await page("/agents", cookie)).status).toBe(200);
    expect((await page(`/agents/agent/${worker.id}`, cookie)).status).toBe(200);

    const graphql = async (query: string) =>
      (await (await fetch(`${app.base}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ query }),
      })).json()) as { data?: any; errors?: Array<{ extensions?: { code?: string } }> };
    expect((await graphql("{ currentUser { id } }")).errors).toBeUndefined();
    expect((await graphql(`mutation { issueWorkerKey(name: "mine") { key } }`)).errors?.[0]?.extensions?.code).toBe("FORBIDDEN");
    const pairing = await fetch(`${app.base}/api/mobile/web/pairing-codes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: "{}",
    });
    expect(pairing.status).toBe(403);

    await allow(false);
    expect((await page("/agents", cookie)).status).toBe(302);
  }, 60_000);
});
