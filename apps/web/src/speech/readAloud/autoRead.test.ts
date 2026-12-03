import { describe, expect, it } from "vite-plus/test";

import { nextAutoRead, type AutoReadMemory, type AutoReadSnapshot } from "./autoRead";

const snapshot = (overrides: Partial<AutoReadSnapshot> = {}): AutoReadSnapshot => ({
  threadKey: "thread-a",
  working: false,
  settled: true,
  latestId: null,
  latestCompletedId: null,
  ...overrides,
});
const finished = (id: string) => snapshot({ latestId: id, latestCompletedId: id });

/** Feeds snapshots in order and returns which ones asked for a reading. */
function spoken(snapshots: ReadonlyArray<AutoReadSnapshot>) {
  let memory: AutoReadMemory | null = null;
  return snapshots.map((next) => {
    const result = nextAutoRead(memory, next);
    memory = result.memory;
    return result.speak;
  });
}

describe("nextAutoRead", () => {
  it.each<[string, ReadonlyArray<AutoReadSnapshot>, ReadonlyArray<boolean>]>([
    [
      "stays silent on a thread opened after its response",
      [finished("m1"), finished("m1")],
      [false, false],
    ],
    [
      "reads the response a watched run ends in, once",
      [finished("m1"), snapshot({ working: true, latestId: "m1" }), finished("m2"), finished("m2")],
      [false, false, true, false],
    ],
    [
      "reads when the thread was opened mid-run",
      [snapshot({ working: true }), finished("m1")],
      [false, true],
    ],
    [
      "waits for rows that lag the status",
      [
        snapshot({ working: true, latestId: "m1" }),
        snapshot({ settled: false, latestId: "m1", latestCompletedId: "m1" }),
        finished("m2"),
      ],
      [false, false, true],
    ],
    [
      "skips a response that was cut short",
      [snapshot({ working: true }), snapshot({ latestId: "m1" }), finished("m1")],
      [false, false, false],
    ],
    [
      "skips a run that ended without a new response",
      [finished("m1"), snapshot({ working: true, latestId: "m1" }), finished("m1")],
      [false, false, false],
    ],
    [
      "starts over silently on another thread",
      [snapshot({ working: true }), { ...finished("m9"), threadKey: "thread-b" }],
      [false, false],
    ],
    [
      "ignores a response that appears without a watched run",
      [finished("m1"), finished("m2")],
      [false, false],
    ],
  ])("%s", (_name, snapshots, expected) => {
    expect(spoken(snapshots)).toEqual(expected);
  });
});
