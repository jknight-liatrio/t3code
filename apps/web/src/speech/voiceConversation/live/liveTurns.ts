/* oxlint-disable t3code/no-untranslated-copy -- every sentence here is told to the voice model, which is instructed in English; none is shown to the person */
import type { VoicePhase } from "../conversation";

// The session accepts 500 tokens of commentary; this leaves room for the words around a reply.
export const LIVE_REPLY_MAX_LENGTH = 1_500;

/** The approval or question the coding agent is waiting on. */
export interface LiveRequest {
  readonly id: string;
  readonly kind: "approval" | "input";
  /** What an approval asks to do, such as a command. */
  readonly detail: string | null;
  /** An approval this person may answer aloud. */
  readonly answerable: boolean;
}

export interface LiveTurnState {
  /** What the person has said since the model last asked for work. */
  readonly heard: string;
  /** Work the model asked for that has no result yet, oldest first. */
  readonly open: ReadonlyArray<string>;
  /** Open work the model has been told is under way. */
  readonly progressed: ReadonlyArray<string>;
  /** The request the model has been told about, so it is told once. */
  readonly cuedRequestId: string | null;
  readonly modelSpeaking: boolean;
  readonly agentWorking: boolean;
  readonly request: LiveRequest | null;
}

export const LIVE_STARTED: LiveTurnState = {
  heard: "",
  open: [],
  progressed: [],
  cuedRequestId: null,
  modelSpeaking: false,
  agentWorking: false,
  request: null,
};

export type LiveTurnEvent =
  | { readonly type: "heard"; readonly text: string }
  | { readonly type: "model-speaking"; readonly speaking: boolean }
  /** The model asked for work. `answer` is what the words mean as an answer to an approval. */
  | {
      readonly type: "delegated";
      readonly id: string;
      readonly answer: "accept" | "decline" | null;
    }
  | { readonly type: "agent-working"; readonly working: boolean }
  | { readonly type: "request"; readonly request: LiveRequest | null }
  /** The coding agent finished a response. `shortened` when `text` is not all of it. */
  | { readonly type: "agent-replied"; readonly text: string; readonly shortened: boolean };

export type LiveTurnCommand =
  /** Send the person's words to the coding agent as a message. */
  | { readonly type: "send-message"; readonly text: string }
  | {
      readonly type: "answer-approval";
      readonly requestId: string;
      readonly decision: "accept" | "decline";
    }
  /** Give the model something to say. */
  | { readonly type: "say"; readonly delegationId: string | null; readonly content: string }
  /** Give the model something to know. */
  | { readonly type: "note"; readonly delegationId: string | null; readonly content: string };

type Step = {
  readonly state: LiveTurnState;
  readonly commands: ReadonlyArray<LiveTurnCommand>;
};

const without = (ids: ReadonlyArray<string>, id: string) => ids.filter((other) => other !== id);

function requestCue(request: LiveRequest): string {
  if (request.kind === "input")
    return "The coding agent has asked the developer a question, shown on screen. Whatever they say next is passed to it as the answer.";
  const asks = request.detail ? ` It wants to: ${request.detail.slice(0, 300)}.` : "";
  return request.answerable
    ? `The coding agent needs the developer's approval before it continues.${asks} They can say "approve" or "decline", or respond on screen.`
    : `The coding agent needs the developer's approval before it continues.${asks} They must respond on screen.`;
}

/**
 * Follows a live voice session. The model converses on its own; this decides what the coding
 * agent is sent when the model asks for work, and what the model is told as the agent goes.
 */
export function nextLiveTurn(state: LiveTurnState, event: LiveTurnEvent): Step {
  switch (event.type) {
    case "heard":
      return { state: { ...state, heard: state.heard + event.text }, commands: [] };
    case "model-speaking":
      return { state: { ...state, modelSpeaking: event.speaking }, commands: [] };
    case "delegated": {
      const text = state.heard.replace(/\s+/g, " ").trim();
      const cleared = { ...state, heard: "" };
      const say = (content: string): Step => ({
        state: cleared,
        commands: [{ type: "say", delegationId: event.id, content }],
      });
      const approval = state.request?.kind === "approval" ? state.request : null;
      // While an approval is shown, a message would decline it, so words are never sent as one.
      if (approval) {
        if (!approval.answerable)
          return say("The coding agent is waiting for approval. It must be given on screen.");
        if (!event.answer)
          return say(
            'The coding agent is still waiting for approval. Only "approve" or "decline" answers it; anything else must wait.',
          );
        return {
          state: cleared,
          commands: [
            { type: "answer-approval", requestId: approval.id, decision: event.answer },
            {
              type: "say",
              delegationId: event.id,
              content: event.answer === "accept" ? "Approved." : "Declined.",
            },
          ],
        };
      }
      if (!text) return say("No request was heard. Ask the developer to say it again.");
      return {
        state: { ...cleared, open: [...state.open, event.id] },
        commands: [{ type: "send-message", text }],
      };
    }
    case "agent-working": {
      const next = { ...state, agentWorking: event.working };
      const waiting = state.open.filter((id) => !state.progressed.includes(id));
      if (!event.working || waiting.length === 0) return { state: next, commands: [] };
      return {
        state: { ...next, progressed: [...state.progressed, ...waiting] },
        commands: waiting.map((delegationId) => ({
          type: "note",
          delegationId,
          content: "The coding agent has received the request and is working on it.",
        })),
      };
    }
    case "request": {
      const request = event.request;
      const next = { ...state, request };
      if (!request || request.id === state.cuedRequestId) return { state: next, commands: [] };
      return {
        state: { ...next, cuedRequestId: request.id },
        commands: [
          { type: "say", delegationId: state.open[0] ?? null, content: requestCue(request) },
        ],
      };
    }
    case "agent-replied": {
      // A reply answers the oldest open request; with none open it is news the model passes on.
      const delegationId = state.open[0] ?? null;
      const tail = event.shortened
        ? " (This reply was shortened; the full reply is on screen.)"
        : "";
      return {
        state: {
          ...state,
          open: delegationId ? without(state.open, delegationId) : state.open,
          progressed: delegationId ? without(state.progressed, delegationId) : state.progressed,
        },
        commands: [
          { type: "say", delegationId, content: `The coding agent replied: ${event.text}${tail}` },
        ],
      };
    }
  }
}

/** What the conversation looks like to the person. */
export function livePhase(state: LiveTurnState): VoicePhase {
  if (state.modelSpeaking) return "speaking";
  if (state.request && !(state.request.kind === "approval" && state.request.answerable))
    return state.request.kind === "input" ? "listening" : "waiting";
  return state.agentWorking || state.open.length > 0 ? "working" : "listening";
}
