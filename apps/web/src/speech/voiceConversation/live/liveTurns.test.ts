import { describe, expect, it } from "vite-plus/test";

import {
  LIVE_STARTED,
  livePhase,
  nextLiveTurn,
  type LiveRequest,
  type LiveTurnCommand,
  type LiveTurnEvent,
} from "./liveTurns";

/** Feeds events in order; returns the final state and every command, in order. */
function run(events: ReadonlyArray<LiveTurnEvent>) {
  let state = LIVE_STARTED;
  const commands: LiveTurnCommand[] = [];
  for (const event of events) {
    const next = nextLiveTurn(state, event);
    state = next.state;
    commands.push(...next.commands);
  }
  return { state, commands };
}

const heard = (text: string): LiveTurnEvent => ({ type: "heard", text });
const delegated = (id: string, answer: "accept" | "decline" | null = null): LiveTurnEvent => ({
  type: "delegated",
  id,
  answer,
});
const approval = (answerable: boolean): LiveRequest => ({
  id: "r1",
  kind: "approval",
  detail: "rm -rf build",
  answerable,
});

describe("nextLiveTurn", () => {
  it("sends the person's own words when the model asks for work, then reports the reply", () => {
    const { state, commands } = run([
      heard("Hi there. "),
      heard("Add a clamp  function."),
      delegated("d1"),
      { type: "agent-working", working: true },
      { type: "agent-working", working: false },
      { type: "agent-replied", text: "Added clamp.", shortened: false },
    ]);
    expect(commands).toEqual([
      { type: "send-message", text: "Hi there. Add a clamp function." },
      expect.objectContaining({ type: "note", delegationId: "d1" }),
      { type: "say", delegationId: "d1", content: "The coding agent replied: Added clamp." },
    ]);
    expect(state.open).toEqual([]);
    expect(state.heard).toBe("");
  });

  it("does not resend words already handed over", () => {
    const { commands } = run([heard("First."), delegated("d1"), heard("Second."), delegated("d2")]);
    expect(commands).toEqual([
      { type: "send-message", text: "First." },
      { type: "send-message", text: "Second." },
    ]);
  });

  it("asks for the request again when nothing was heard", () => {
    const { state, commands } = run([delegated("d1")]);
    expect(commands).toEqual([expect.objectContaining({ type: "say", delegationId: "d1" })]);
    expect(state.open).toEqual([]);
  });

  it("answers replies in the order the work was asked for", () => {
    const { commands } = run([
      heard("One."),
      delegated("d1"),
      heard("Two."),
      delegated("d2"),
      { type: "agent-replied", text: "A", shortened: false },
      { type: "agent-replied", text: "B", shortened: true },
    ]);
    expect(commands.slice(2)).toEqual([
      { type: "say", delegationId: "d1", content: "The coding agent replied: A" },
      expect.objectContaining({ type: "say", delegationId: "d2" }),
    ]);
    expect((commands[3] as { content: string }).content).toContain("shortened");
  });

  it("passes on a reply nobody asked for by voice", () => {
    const { commands } = run([{ type: "agent-replied", text: "Done.", shortened: false }]);
    expect(commands).toEqual([
      { type: "say", delegationId: null, content: "The coding agent replied: Done." },
    ]);
  });

  it("tells the model once about an approval, and never sends words as a message meanwhile", () => {
    const { commands } = run([
      { type: "request", request: approval(false) },
      { type: "request", request: approval(false) },
      heard("Yes go ahead."),
      delegated("d1", "accept"),
    ]);
    expect(commands.map((command) => command.type)).toEqual(["say", "say"]);
    expect((commands[0] as { content: string }).content).toContain("rm -rf build");
    expect((commands[0] as { content: string }).content).toContain("on screen");
  });

  it.each([
    ["accept", "Approved."],
    ["decline", "Declined."],
  ] as const)("answers an approval aloud when that is allowed: %s", (answer, said) => {
    const { commands } = run([
      { type: "request", request: approval(true) },
      heard("whatever was said"),
      delegated("d1", answer),
    ]);
    expect(commands.slice(1)).toEqual([
      { type: "answer-approval", requestId: "r1", decision: answer },
      { type: "say", delegationId: "d1", content: said },
    ]);
  });

  it("leaves an approval unanswered by anything but approve or decline", () => {
    const { commands } = run([
      { type: "request", request: approval(true) },
      heard("Yes but check the path first."),
      delegated("d1", null),
    ]);
    expect(commands.map((command) => command.type)).toEqual(["say", "say"]);
  });
});

describe("livePhase", () => {
  it.each<[string, ReadonlyArray<LiveTurnEvent>, string]>([
    ["listens when nothing is happening", [], "listening"],
    ["speaks while the model talks", [{ type: "model-speaking", speaking: true }], "speaking"],
    ["works while a request is open", [heard("Go."), delegated("d1")], "working"],
    ["works while the agent runs", [{ type: "agent-working", working: true }], "working"],
    [
      "waits on an approval given on screen",
      [{ type: "request", request: approval(false) }],
      "waiting",
    ],
  ])("%s", (_name, events, phase) => {
    expect(livePhase(run(events).state)).toBe(phase);
  });
});
