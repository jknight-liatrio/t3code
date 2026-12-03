import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ReadAloudEngine, ReadAloudEvents } from "./engine";
import {
  attachReadAloudTimeline,
  canToggleLatestReadAloud,
  startReadAloud,
  stopReadAloud,
  stopReadAloudIn,
  toggleLatestReadAloud,
  useReadAloudStore,
} from "./readAloudStore";

vi.mock("~/components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));

const request = (messageId: string, threadKey = "thread-a") => ({
  threadKey,
  messageId,
  markdown: "Hello.",
});

/** An engine that speaks only when the test says so. */
function fakeEngine() {
  const runs: Array<{ events: ReadAloudEvents; stop: ReturnType<typeof vi.fn> }> = [];
  const engine: ReadAloudEngine = (_request, events) => {
    const stop = vi.fn();
    runs.push({ events, stop });
    return stop;
  };
  return { engine, runs };
}

const status = () => useReadAloudStore.getState();

afterEach(() => stopReadAloud());

describe("read aloud store", () => {
  it("loads, speaks and returns to idle when the reading ends", () => {
    const { engine, runs } = fakeEngine();
    const onSettled = vi.fn();
    startReadAloud(request("m1"), { engine, onSettled });
    expect(status()).toEqual({ threadKey: "thread-a", messageId: "m1", status: "loading" });
    runs[0]!.events.onStart();
    expect(status().status).toBe("speaking");
    runs[0]!.events.onEnd();
    expect(status().status).toBe("idle");
    expect(onSettled).toHaveBeenCalledOnce();
  });

  it("stops the previous reading when another starts, and ignores its late events", () => {
    const { engine, runs } = fakeEngine();
    const firstSettled = vi.fn();
    startReadAloud(request("m1"), { engine, onSettled: firstSettled });
    startReadAloud(request("m2"), { engine });
    expect(runs[0]!.stop).toHaveBeenCalledOnce();
    expect(firstSettled).toHaveBeenCalledOnce();
    runs[0]!.events.onEnd();
    runs[0]!.events.onError("failed");
    expect(status()).toEqual({ threadKey: "thread-a", messageId: "m2", status: "loading" });
  });

  it("stops only the thread it is reading in", () => {
    const { engine, runs } = fakeEngine();
    startReadAloud(request("m1"), { engine });
    stopReadAloudIn("thread-b");
    expect(status().status).toBe("loading");
    stopReadAloudIn("thread-a");
    expect(status().status).toBe("idle");
    expect(runs[0]!.stop).toHaveBeenCalledOnce();
  });

  it("returns to idle when the engine fails", () => {
    const { engine, runs } = fakeEngine();
    startReadAloud(request("m1"), { engine });
    runs[0]!.events.onError("no-voices");
    expect(status().status).toBe("idle");
    expect(runs[0]!.stop).not.toHaveBeenCalled();
  });

  it("toggles between reading a thread's latest response and stopping", () => {
    const { engine, runs } = fakeEngine();
    expect(canToggleLatestReadAloud("thread-a")).toBe(false);
    const detach = attachReadAloudTimeline({ threadKey: "thread-a", latest: () => null });
    expect(canToggleLatestReadAloud("thread-a")).toBe(false);
    startReadAloud(request("m1"), { engine });
    expect(canToggleLatestReadAloud("thread-a")).toBe(true);
    toggleLatestReadAloud("thread-a");
    expect(status().status).toBe("idle");
    expect(runs[0]!.stop).toHaveBeenCalledOnce();
    detach();
  });
});
