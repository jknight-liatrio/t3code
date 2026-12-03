/** What voice mode is doing, as the person sees it. */
export type VoicePhase =
  /** Recording, and nobody has spoken yet. */
  | "listening"
  /** Recording someone who is speaking. */
  | "hearing"
  /** Turning what was said into text and handing it over. */
  | "sending"
  /** The agent is working. */
  | "working"
  /** A reply or a cue is being read aloud. */
  | "speaking"
  /** The agent needs something that has to be done on screen. */
  | "waiting";

/** What voice mode can see of the thread and the microphone. */
export interface VoiceInputs {
  /**
   * `finishing` covers transcription and cleanup; `no-speech` is a recording that held none;
   * `busy` is a start refused because the last recording had not let go of the microphone yet.
   */
  readonly speech: "idle" | "recording" | "finishing" | "no-speech" | "busy" | "error";
  /** Dictation is allowed into the composer right now. */
  readonly canDictate: boolean;
  /** The agent is running, or a message is on its way to it. */
  readonly working: boolean;
  /** Something is being read aloud in this thread. */
  readonly reading: boolean;
  /** The approval or question the agent is waiting on. */
  readonly request: {
    readonly id: string;
    readonly kind: "approval" | "input";
    /** An approval this person may answer aloud. */
    readonly answerable: boolean;
  } | null;
}

export interface VoiceState {
  readonly phase: VoicePhase;
  /** The request whose cue has been spoken, so it is said once. */
  readonly cuedRequestId: string | null;
  /** What was said was handed over, and the thread has not reacted to it yet. */
  readonly handedOver: boolean;
  /** Starts in a row that found the microphone still held. */
  readonly busyStarts: number;
}

// The microphone is let go within moments; more refusals than this mean something else holds it.
const MAX_BUSY_STARTS = 5;

export type VoiceCommand =
  | "start-recording"
  | "cancel-recording"
  /** Sends what was said as a message, or as the answer to a question. */
  | "submit"
  /** Reads what was said as the answer to an approval, without sending it. */
  | "submit-approval"
  | "speak-cue"
  /** A recording that held no speech leaves an error behind; clear it before listening again. */
  | "dismiss-error"
  /** Voice mode cannot go on. */
  | "turn-off";

export const VOICE_STARTED: VoiceState = {
  phase: "waiting",
  cuedRequestId: null,
  handedOver: false,
  busyStarts: 0,
};

type Step = { readonly state: VoiceState; readonly commands: ReadonlyArray<VoiceCommand> };

const step = (state: VoiceState, ...commands: VoiceCommand[]): Step => ({ state, commands });

/**
 * Brings voice mode in line with what it can see. It is given the whole picture each time, not
 * the change, so a missed update cannot leave the microphone open or the conversation stuck.
 */
export function reconcileVoice(state: VoiceState, inputs: VoiceInputs): Step {
  if (inputs.speech === "error") return step(state, "turn-off");
  if (inputs.speech === "busy")
    return state.busyStarts >= MAX_BUSY_STARTS
      ? step(state, "turn-off")
      : step({ ...state, busyStarts: state.busyStarts + 1 }, "dismiss-error");
  const recording = inputs.speech === "recording";
  if (recording && state.busyStarts > 0) state = { ...state, busyStarts: 0 };
  // Nothing is recorded while a voice is speaking: the microphone would hear it.
  if (inputs.reading)
    return step(
      { ...state, phase: "speaking", handedOver: false },
      ...(recording ? (["cancel-recording"] as const) : []),
    );
  if (inputs.speech === "finishing") return step({ ...state, phase: "sending" });

  const request = inputs.request;
  if (request && request.id !== state.cuedRequestId)
    return step(
      { ...state, phase: "speaking", cuedRequestId: request.id, handedOver: false },
      ...(recording ? (["cancel-recording"] as const) : []),
      "speak-cue",
    );

  // An approval is never answered by a message: sending one would decline it.
  const mayListen = request?.kind === "approval" ? request.answerable : inputs.canDictate;
  if (inputs.working && !request)
    return step(
      { ...state, phase: "working", handedOver: false },
      ...(recording ? (["cancel-recording"] as const) : []),
    );
  // Between handing a message over and the agent starting on it, the thread still looks idle.
  if (state.handedOver && inputs.speech === "idle") return step({ ...state, phase: "sending" });
  if (!mayListen)
    return step(
      { ...state, phase: "waiting" },
      ...(recording ? (["cancel-recording"] as const) : []),
    );
  if (recording)
    return step({ ...state, phase: state.phase === "hearing" ? "hearing" : "listening" });
  return step(
    { ...state, phase: "listening", handedOver: false },
    ...(inputs.speech === "no-speech" ? (["dismiss-error"] as const) : []),
    "start-recording",
  );
}

/** What the microphone heard while recording, or that it heard nothing for too long. */
export type VoiceHeard = "speech-started" | "speech-ended" | "nothing";

export function heardVoice(state: VoiceState, heard: VoiceHeard, inputs: VoiceInputs): Step {
  if (inputs.speech !== "recording") return step(state);
  if (heard === "speech-started" && state.phase === "listening")
    return step({ ...state, phase: "hearing" });
  if (heard === "speech-ended" && state.phase === "hearing")
    return step(
      { ...state, phase: "sending", handedOver: true },
      inputs.request?.kind === "approval" ? "submit-approval" : "submit",
    );
  // A long silent recording is dropped unsent; reconciling starts a fresh one.
  if (heard === "nothing" && state.phase === "listening") return step(state, "cancel-recording");
  return step(state);
}

/** The message was not taken up (or was an approval answer), so listening can resume. */
export function handOverSettled(state: VoiceState): VoiceState {
  return state.handedOver ? { ...state, handedOver: false } : state;
}
