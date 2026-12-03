import { describe, expect, it } from "vite-plus/test";

import {
  INTERRUPT_TUNING,
  LISTENING_TUNING,
  nextEndpoint,
  SILENT,
  type EndpointTuning,
} from "./endpoint";

/** Feeds `[level, durationMs]` runs at the meter's 50 ms cadence; returns each event with its time. */
function events(
  runs: ReadonlyArray<readonly [number, number]>,
  tuning: EndpointTuning = LISTENING_TUNING,
) {
  let memory = SILENT;
  let at = 0;
  const seen: Array<[string, number]> = [];
  for (const [level, duration] of runs) {
    for (const end = at + duration; at < end; at += 50) {
      const next = nextEndpoint(memory, { level, at }, tuning);
      memory = next.memory;
      if (next.event) seen.push([next.event, at]);
    }
  }
  return seen;
}

describe("nextEndpoint", () => {
  it.each<[string, ReadonlyArray<readonly [number, number]>, ReadonlyArray<[string, number]>]>([
    ["hears nothing in silence", [[0.01, 5000]], []],
    [
      "ignores a click shorter than speech",
      [
        [0.01, 500],
        [0.5, 100],
        [0.01, 3000],
      ],
      [],
    ],
    [
      "reports speech once it is sustained, and its end after a long pause",
      [
        [0.01, 500],
        [0.4, 2000],
        [0.01, 2000],
      ],
      [
        ["speech-started", 650],
        ["speech-ended", 4000],
      ],
    ],
    [
      "keeps one turn across a pause between sentences",
      [
        [0.4, 1000],
        [0.01, 1000],
        [0.4, 1000],
        [0.01, 2000],
      ],
      [
        ["speech-started", 150],
        ["speech-ended", 4500],
      ],
    ],
    [
      "does not end on the dips between words",
      [
        [0.4, 500],
        [0.06, 3000],
        [0.01, 1600],
      ],
      [
        ["speech-started", 150],
        ["speech-ended", 5000],
      ],
    ],
  ])("%s", (_name, runs, expected) => {
    expect(events(runs)).toEqual(expected);
  });

  it("needs a louder, longer voice to interrupt a reply", () => {
    const echo: ReadonlyArray<readonly [number, number]> = [[0.15, 3000]];
    expect(events(echo, LISTENING_TUNING)).toHaveLength(1);
    expect(events(echo, INTERRUPT_TUNING)).toEqual([]);
    expect(events([[0.5, 1000]], INTERRUPT_TUNING)).toEqual([["speech-started", 400]]);
  });
});
