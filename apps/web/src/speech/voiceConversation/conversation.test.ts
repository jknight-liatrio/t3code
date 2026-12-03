import { describe, expect, it } from "vite-plus/test";

import {
  handOverSettled,
  heardVoice,
  reconcileVoice,
  VOICE_STARTED,
  type VoiceCommand,
  type VoiceInputs,
  type VoicePhase,
  type VoiceState,
} from "./conversation";

const idle: VoiceInputs = {
  speech: "idle",
  canDictate: true,
  working: false,
  reading: false,
  request: null,
};
const see = (overrides: Partial<VoiceInputs>): VoiceInputs => ({ ...idle, ...overrides });
const at = (phase: VoicePhase, overrides: Partial<VoiceState> = {}): VoiceState => ({
  ...VOICE_STARTED,
  phase,
  ...overrides,
});
const approval = (answerable: boolean) => ({ id: "r1", kind: "approval" as const, answerable });

describe("reconcileVoice", () => {
  it.each<[string, VoiceState, VoiceInputs, VoicePhase, ReadonlyArray<VoiceCommand>]>([
    [
      "starts listening when nothing is happening",
      VOICE_STARTED,
      idle,
      "listening",
      ["start-recording"],
    ],
    [
      "keeps listening while it records",
      at("listening"),
      see({ speech: "recording" }),
      "listening",
      [],
    ],
    [
      "keeps hearing while it records speech",
      at("hearing"),
      see({ speech: "recording" }),
      "hearing",
      [],
    ],
    [
      "shows sending while the transcript is made",
      at("hearing"),
      see({ speech: "finishing" }),
      "sending",
      [],
    ],
    [
      "waits for the agent to pick up what was handed over",
      at("sending", { handedOver: true }),
      idle,
      "sending",
      [],
    ],
    [
      "stands by while the agent works",
      at("sending", { handedOver: true }),
      see({ working: true }),
      "working",
      [],
    ],
    [
      "closes the microphone if the agent starts working",
      at("listening"),
      see({ working: true, speech: "recording" }),
      "working",
      ["cancel-recording"],
    ],
    [
      "closes the microphone while a reply is read",
      at("listening"),
      see({ reading: true, speech: "recording" }),
      "speaking",
      ["cancel-recording"],
    ],
    ["listens again once the reply ends", at("speaking"), idle, "listening", ["start-recording"]],
    [
      "listens again after a recording that held no speech",
      at("sending", { handedOver: true }),
      see({ speech: "no-speech" }),
      "listening",
      ["dismiss-error", "start-recording"],
    ],
    [
      "turns off when dictation fails",
      at("listening"),
      see({ speech: "error" }),
      "listening",
      ["turn-off"],
    ],
    [
      "waits when dictation is not allowed",
      at("speaking"),
      see({ canDictate: false }),
      "waiting",
      [],
    ],
  ])("%s", (_name, state, inputs, phase, commands) => {
    const next = reconcileVoice(state, inputs);
    expect(next.state.phase).toBe(phase);
    expect(next.commands).toEqual(commands);
  });

  it("tries again when the microphone is still held, but not forever", () => {
    const busy = see({ speech: "busy" });
    let state = at("listening");
    for (let attempt = 0; attempt < 5; attempt++) {
      const retry = reconcileVoice(state, busy);
      expect(retry.commands).toEqual(["dismiss-error"]);
      state = reconcileVoice(retry.state, idle).state;
    }
    expect(reconcileVoice(state, busy).commands).toEqual(["turn-off"]);
    const recovered = reconcileVoice(state, see({ speech: "recording" })).state;
    expect(reconcileVoice(recovered, busy).commands).toEqual(["dismiss-error"]);
  });

  it("says once that the agent needs approval, then waits on screen", () => {
    const inputs = see({ working: true, canDictate: false, request: approval(false) });
    const cued = reconcileVoice(at("working"), inputs);
    expect(cued.commands).toEqual(["speak-cue"]);
    expect(cued.state).toMatchObject({ phase: "speaking", cuedRequestId: "r1" });
    const after = reconcileVoice(cued.state, inputs);
    expect(after.commands).toEqual([]);
    expect(after.state.phase).toBe("waiting");
  });

  it("listens for a spoken answer to an approval only when that is allowed", () => {
    const inputs = see({ working: true, canDictate: false, request: approval(true) });
    const next = reconcileVoice(at("speaking", { cuedRequestId: "r1" }), inputs);
    expect(next.state.phase).toBe("listening");
    expect(next.commands).toEqual(["start-recording"]);
  });

  it("listens for the answer to a question the agent asked", () => {
    const question = { id: "q1", kind: "input" as const, answerable: false };
    const inputs = see({ working: true, request: question });
    const next = reconcileVoice(at("speaking", { cuedRequestId: "q1" }), inputs);
    expect(next.commands).toEqual(["start-recording"]);
  });
});

describe("heardVoice", () => {
  const recording = see({ speech: "recording" });

  it("sends what was said when the speaker stops", () => {
    const hearing = heardVoice(at("listening"), "speech-started", recording);
    expect(hearing.state.phase).toBe("hearing");
    const sent = heardVoice(hearing.state, "speech-ended", recording);
    expect(sent.commands).toEqual(["submit"]);
    expect(sent.state).toMatchObject({ phase: "sending", handedOver: true });
  });

  it("answers an approval instead of sending a message", () => {
    const inputs = see({ speech: "recording", request: approval(true) });
    expect(heardVoice(at("hearing"), "speech-ended", inputs).commands).toEqual(["submit-approval"]);
  });

  it("drops a recording nobody spoke into, without sending it", () => {
    expect(heardVoice(at("listening"), "nothing", recording).commands).toEqual([
      "cancel-recording",
    ]);
    expect(heardVoice(at("hearing"), "nothing", recording).commands).toEqual([]);
  });

  it("ignores the microphone once the recording is over", () => {
    expect(heardVoice(at("hearing"), "speech-ended", idle).commands).toEqual([]);
  });

  it("resumes listening when what was handed over went nowhere", () => {
    const stuck = at("sending", { handedOver: true });
    expect(reconcileVoice(handOverSettled(stuck), idle).commands).toEqual(["start-recording"]);
  });
});
