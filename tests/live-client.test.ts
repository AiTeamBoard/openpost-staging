/**
 * lib/live.ts (browser) under node: stub EventSource/fetch/window/document, fake timers.
 * Server down → «offline» after a grace period; back with the same version → online + refetch;
 * back with another version → window.location.reload().
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static OPEN = 1;
  readyState = 0;
  onerror: (() => void) | null = null;
  private handlers = new Map<string, Array<(e: { data: string }) => void>>();
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: (e: { data: string }) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  emit(type: string, data: unknown) {
    this.readyState = 1;
    for (const fn of this.handlers.get(type) ?? []) fn({ data: JSON.stringify(data) });
  }
  fail() {
    this.readyState = 2;
    this.onerror?.();
  }
  close() {
    this.readyState = 2;
  }
  static last() {
    return FakeEventSource.instances[FakeEventSource.instances.length - 1];
  }
}

let server: { up: boolean; version: string; authenticated: boolean };
const reload = vi.fn();

async function load() {
  vi.resetModules();
  return import("../layers/app-openpost-web/web/src/lib/live.ts");
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.instances = [];
  reload.mockReset();
  server = { up: true, version: "v1", authenticated: true };
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("window", { location: { reload } });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (!server.up) throw new TypeError("Failed to fetch");
      return { ok: true, json: async () => ({ version: server.version, authenticated: server.authenticated }) };
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("live client: server restarts", () => {
  it("shows offline while down, comes back on the same version without reload and refetches", async () => {
    const live = await load();
    const refetch = vi.fn();
    const stop = live.subscribeLive(refetch);
    FakeEventSource.last().emit("ready", { version: "v1" });
    expect(live.getLiveStatus()).toBe("online");

    server.up = false;
    FakeEventSource.last().fail();
    await vi.advanceTimersByTimeAsync(1000);
    expect(live.getLiveStatus()).toBe("online"); // grace period: no flash on a blip
    await vi.advanceTimersByTimeAsync(1000);
    expect(live.getLiveStatus()).toBe("offline");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(live.getLiveStatus()).toBe("offline");

    server.up = true;
    await vi.advanceTimersByTimeAsync(6000); // next probe succeeds → new stream
    const es = FakeEventSource.last();
    es.emit("ready", { version: "v1" });
    expect(live.getLiveStatus()).toBe("online");
    await vi.advanceTimersByTimeAsync(400);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    stop();
  });

  it("reloads the page when the server comes back with another version", async () => {
    const live = await load();
    const stop = live.subscribeLive(() => {});
    FakeEventSource.last().emit("ready", { version: "v1" });

    server.up = false;
    FakeEventSource.last().fail();
    await vi.advanceTimersByTimeAsync(3000);
    expect(live.getLiveStatus()).toBe("offline");

    server = { up: true, version: "v2", authenticated: true };
    await vi.advanceTimersByTimeAsync(6000);
    expect(reload).toHaveBeenCalledTimes(1);
    stop();
  });

  it("reloads on a quick restart caught by the stream itself (new version in «ready»)", async () => {
    const live = await load();
    const stop = live.subscribeLive(() => {});
    FakeEventSource.last().emit("ready", { version: "v1" });
    FakeEventSource.last().fail();
    server.version = "v2";
    await vi.advanceTimersByTimeAsync(1100);
    expect(reload).toHaveBeenCalledTimes(1);
    stop();
  });

  it("reloads to the login page when the session is gone, but never loops without a session", async () => {
    let live = await load();
    let stop = live.subscribeLive(() => {});
    FakeEventSource.last().emit("ready", { version: "v1" });
    server.authenticated = false;
    FakeEventSource.last().fail();
    await vi.advanceTimersByTimeAsync(1100);
    expect(reload).toHaveBeenCalledTimes(1);
    stop();

    reload.mockReset();
    live = await load();
    stop = live.subscribeLive(() => {});
    FakeEventSource.last().fail(); // 401 on the very first connect
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reload).not.toHaveBeenCalled();
    expect(live.getLiveStatus()).toBe("connecting");
    stop();
  });
});
