import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";

import { stopReadAloudIn, useReadAloudStore } from "../readAloud/readAloudStore";
import {
  handOverSettled,
  heardVoice,
  reconcileVoice,
  VOICE_STARTED,
  type VoiceCommand,
  type VoiceInputs,
  type VoiceState,
} from "./conversation";
import { LISTENING_TUNING, nextEndpoint, SILENT, type EndpointMemory } from "./endpoint";
import { startInterruptMonitor } from "./interruptMonitor";
import {
  setVoiceConversationPhase,
  stopVoiceConversationIn,
  useVoiceConversationActive,
  useVoiceConversationStore,
} from "./voiceConversationStore";

const METER_INTERVAL_MS = 100;
// A recording nobody speaks into is dropped and restarted, so it never grows large.
const SILENT_RECORDING_MS = 45_000;
const BUSY_RETRY_MS = 300;
// How long the thread may take to react to a message before listening resumes.
const HAND_OVER_MS = 8_000;

function speechOf(state: VoiceInputState): VoiceInputs["speech"] {
  switch (state.phase) {
    case "idle":
      return "idle";
    case "preparing":
    case "recording":
      return "recording";
    case "transcribing":
    case "post-processing":
      return "finishing";
    case "error":
      if (state.errorCode === "no-speech") return "no-speech";
      return state.errorCode === "already-recording" ? "busy" : "error";
  }
}

export interface VoiceConversationInput {
  readonly threadKey: string;
  /** False while a live voice model runs the conversation instead. */
  readonly enabled: boolean;
  /** The thread is out of sight, where a conversation cannot go on. */
  readonly hidden: boolean;
  readonly speech: {
    readonly state: VoiceInputState;
    readonly available: boolean;
    readonly level: number;
    readonly start: () => Promise<unknown> | void;
    readonly cancel: () => void;
  };
  readonly canDictate: boolean;
  readonly working: boolean;
  readonly request: VoiceInputs["request"];
  /** Sends the dictated message once its transcript lands. */
  readonly submit: () => void;
  /** Reads the dictated words as the answer to the pending approval; calls back when done. */
  readonly submitApproval: (done: () => void) => void;
  /** Says what the agent is waiting on. */
  readonly speakCue: () => void;
}

/**
 * Runs a spoken conversation in one thread: listens, sends what was said when the speaker stops,
 * lets the reply be read aloud, and listens again. Lives where the composer does, since that is
 * what holds dictation and sending.
 */
export function useVoiceConversation(input: VoiceConversationInput): { readonly active: boolean } {
  const { threadKey } = input;
  const active = useVoiceConversationActive(threadKey) && input.enabled;
  const speaking = useVoiceConversationStore(
    (state) => state.threadKey === threadKey && state.phase === "speaking",
  );
  const reading = useReadAloudStore(
    (state) => state.status !== "idle" && state.threadKey === threadKey,
  );
  const interruptByTalking = useClientSettings((settings) => settings.voiceConversationInterrupt);
  // Bumped to reconcile again after something only a ref records has changed.
  const [revision, setRevision] = useState(0);
  const stateRef = useRef<VoiceState>(VOICE_STARTED);
  const startingRef = useRef(false);
  const handOverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const busyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const meterRef = useRef<{ memory: EndpointMemory; since: number }>({ memory: SILENT, since: 0 });

  const speech = speechOf(input.speech.state);
  const canDictate = input.canDictate && input.speech.available;
  const request = input.request;
  // The timeline learns that a run ended a moment after the composer does, and reads the reply
  // then. Until it has, the microphone stays shut, so it does not open only to close again.
  const timelineBusy = useVoiceConversationStore(
    (state) => state.threadKey === threadKey && state.timelineBusy,
  );
  const working = input.working || timelineBusy;
  const requestId = request?.id;
  const requestKind = request?.kind;
  const requestAnswerable = request?.answerable === true;
  const inputs: VoiceInputs = { speech, canDictate, working, reading, request };

  const settleHandOver = useEffectEvent(() => {
    clearTimeout(handOverTimerRef.current);
    stateRef.current = handOverSettled(stateRef.current);
    setRevision((current) => current + 1);
  });

  /** Starting can stop short of recording, such as at a setup step that needs the person. */
  const recordingAttempted = useEffectEvent(() => {
    if (!startingRef.current || !active) return;
    startingRef.current = false;
    if (speech !== "idle") return;
    stopVoiceConversationIn(threadKey);
    toastManager.add({
      type: "error",
      title: m(msg("Voice conversation couldn’t start listening.")),
    });
  });

  const run = useEffectEvent((commands: ReadonlyArray<VoiceCommand>) => {
    for (const command of commands) {
      switch (command) {
        case "start-recording": {
          if (startingRef.current) break;
          startingRef.current = true;
          meterRef.current = { memory: SILENT, since: performance.now() };
          void Promise.resolve(input.speech.start()).then(() => recordingAttempted());
          break;
        }
        case "cancel-recording":
          input.speech.cancel();
          break;
        case "dismiss-error":
          // A held microphone is let go within moments; asking again at once would fail again.
          if (speech !== "busy") input.speech.cancel();
          else if (busyTimerRef.current === undefined)
            busyTimerRef.current = setTimeout(() => {
              busyTimerRef.current = undefined;
              input.speech.cancel();
            }, BUSY_RETRY_MS);
          break;
        case "submit":
          clearTimeout(handOverTimerRef.current);
          handOverTimerRef.current = setTimeout(settleHandOver, HAND_OVER_MS);
          input.submit();
          break;
        case "submit-approval":
          // The recording lets go of the microphone a moment after it hands its words over.
          input.submitApproval(() => {
            clearTimeout(handOverTimerRef.current);
            handOverTimerRef.current = setTimeout(settleHandOver, BUSY_RETRY_MS);
          });
          break;
        case "speak-cue":
          input.speakCue();
          break;
        case "turn-off":
          stopVoiceConversationIn(threadKey);
          // The conversation ends on a dictation failure; say which, since its capsule can be missed.
          toastManager.add({
            type: "error",
            title: m(msg("Voice conversation stopped")),
            description: input.speech.state.error ?? m(msg("Voice input failed")),
          });
          break;
      }
    }
  });

  const apply = useEffectEvent(
    (next: { state: VoiceState; commands: ReadonlyArray<VoiceCommand> }) => {
      stateRef.current = next.state;
      setVoiceConversationPhase(threadKey, next.state.phase);
      run(next.commands);
    },
  );

  const reconcile = useEffectEvent((seen: VoiceInputs) => {
    if (seen.speech !== "idle") startingRef.current = false;
    apply(reconcileVoice(stateRef.current, seen));
  });

  const meter = useEffectEvent(() => {
    if (speech !== "recording") return;
    const at = performance.now();
    const next = nextEndpoint(
      meterRef.current.memory,
      { level: input.speech.level, at },
      LISTENING_TUNING,
    );
    meterRef.current.memory = next.memory;
    if (next.event) return apply(heardVoice(stateRef.current, next.event, inputs));
    if (!next.memory.speaking && at - meterRef.current.since > SILENT_RECORDING_MS)
      apply(heardVoice(stateRef.current, "nothing", inputs));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the microphone and the read-aloud voice, both outside React, from what the thread shows
  useEffect(() => {
    // `revision` is read so that a change only a ref records still reconciles.
    if (!active || revision < 0) return;
    reconcile({
      speech,
      canDictate,
      working,
      reading,
      request:
        requestId === undefined || requestKind === undefined
          ? null
          : { id: requestId, kind: requestKind, answerable: requestAnswerable },
    });
  }, [
    active,
    revision,
    speech,
    canDictate,
    working,
    reading,
    requestId,
    requestKind,
    requestAnswerable,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- samples the microphone level on a clock, since silence produces no level changes to react to
  useEffect(() => {
    if (!active || speech !== "recording") return;
    const timer = setInterval(meter, METER_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, speech]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the microphone meter while a reply plays, so speaking over it can stop it
  useEffect(() => {
    if (!active || !speaking || !interruptByTalking) return;
    return startInterruptMonitor(() => stopReadAloudIn(threadKey));
  }, [active, speaking, interruptByTalking, threadKey]);

  const leave = useEffectEvent(() => {
    clearTimeout(handOverTimerRef.current);
    clearTimeout(busyTimerRef.current);
    busyTimerRef.current = undefined;
    startingRef.current = false;
    stateRef.current = VOICE_STARTED;
    if (speech === "recording" || speech === "no-speech" || speech === "busy")
      input.speech.cancel();
    stopReadAloudIn(threadKey);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the microphone and silences the voice when voice mode ends, and lets Escape end it
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopVoiceConversationIn(threadKey);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      leave();
    };
  }, [active, threadKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a conversation cannot continue in a thread that is out of sight or gone
  useEffect(() => {
    if (input.hidden) stopVoiceConversationIn(threadKey);
    return () => stopVoiceConversationIn(threadKey);
  }, [input.hidden, threadKey]);

  return { active };
}
