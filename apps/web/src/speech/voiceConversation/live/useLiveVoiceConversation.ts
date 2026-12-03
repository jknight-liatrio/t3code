import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { LiveVoiceChoice } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";

import { stopReadAloudIn } from "../../readAloud/readAloudStore";
import { speechChunks } from "../../readAloud/speechText";
import { approvalAnswer } from "../approvalWords";
import {
  setVoiceConversationPhase,
  stopVoiceConversationIn,
  takeVoiceConversationResponses,
  useVoiceConversationActive,
  useVoiceConversationStore,
} from "../voiceConversationStore";
import { openLiveConnection, type LiveConnection } from "./liveConnection";
import type { LiveServerEvent } from "./liveEvents";
import {
  LIVE_REPLY_MAX_LENGTH,
  LIVE_STARTED,
  livePhase,
  nextLiveTurn,
  type LiveRequest,
  type LiveTurnEvent,
  type LiveTurnState,
} from "./liveTurns";

// The session reports speech in fragments and never says it has stopped; a gap this long has.
const MODEL_QUIET_MS = 1_200;

export interface LiveVoiceConversationInput {
  readonly threadKey: string;
  /** True while the live voice model, not dictation and read aloud, runs the conversation. */
  readonly enabled: boolean;
  readonly choice: LiveVoiceChoice;
  /** The agent is running, or a message is on its way to it. */
  readonly working: boolean;
  readonly request: LiveRequest | null;
  /** Sends text to the thread's agent, as pressing Send on it would. */
  readonly sendMessage: (text: string) => void;
  readonly answerApproval: (requestId: string, decision: "accept" | "decline") => void;
}

/**
 * Runs a voice conversation on a live voice model. The model listens and talks; this passes the
 * person's requests to the thread's agent and tells the model what the agent did.
 */
export function useLiveVoiceConversation(input: LiveVoiceConversationInput): void {
  const { threadKey } = input;
  const active = useVoiceConversationActive(threadKey) && input.enabled;
  // The timeline learns of a run's end a moment after the composer does; see useVoiceConversation.
  const timelineBusy = useVoiceConversationStore(
    (state) => state.threadKey === threadKey && state.timelineBusy,
  );
  const working = input.working || timelineBusy;
  const request = input.request;
  const requestId = request?.id ?? null;
  const requestKind = request?.kind ?? "input";
  const requestDetail = request?.detail ?? null;
  const requestAnswerable = request?.answerable === true;
  const { provider, voice } = input.choice;
  const stateRef = useRef<LiveTurnState>(LIVE_STARTED);
  const connectionRef = useRef<LiveConnection | null>(null);
  const quietTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const apply = useEffectEvent((event: LiveTurnEvent) => {
    const next = nextLiveTurn(stateRef.current, event);
    stateRef.current = next.state;
    setVoiceConversationPhase(threadKey, livePhase(next.state));
    for (const command of next.commands) {
      switch (command.type) {
        case "send-message":
          input.sendMessage(command.text);
          break;
        case "answer-approval":
          input.answerApproval(command.requestId, command.decision);
          break;
        case "say":
          connectionRef.current?.send({
            type: "session.commentary.append",
            delegation_id: command.delegationId,
            content: command.content,
          });
          break;
        case "note":
          connectionRef.current?.send({
            type: "session.thinking.append",
            delegation_id: command.delegationId,
            content: command.content,
          });
          break;
      }
    }
  });

  const end = useEffectEvent((reason: string | null) => {
    stopVoiceConversationIn(threadKey);
    toastManager.add({
      type: "error",
      title: m(msg("Voice conversation stopped")),
      description: reason ?? m(msg("The live voice session ended.")),
    });
  });

  const onServerEvent = useEffectEvent((event: LiveServerEvent) => {
    switch (event.type) {
      case "session.started":
        return setVoiceConversationPhase(threadKey, livePhase(stateRef.current));
      case "session.input_transcript.delta":
        return apply({ type: "heard", text: event.delta });
      case "session.output_transcript.delta":
        clearTimeout(quietTimerRef.current);
        quietTimerRef.current = setTimeout(
          () => apply({ type: "model-speaking", speaking: false }),
          MODEL_QUIET_MS,
        );
        if (!stateRef.current.modelSpeaking) apply({ type: "model-speaking", speaking: true });
        return;
      case "session.delegation.created":
        // Work the session hands to another backend is not T3 Code's to do.
        if (event.delegation.target !== "client") return;
        return apply({
          type: "delegated",
          id: event.delegation.id,
          answer: approvalAnswer(stateRef.current.heard),
        });
      case "session.closed":
        return end(event.reason === "close_requested" ? null : m(msg("The provider ended it.")));
      case "error":
        // The session reports rejected commands here and carries on.
        return console.warn("[live voice]", event.error.code ?? "error", event.error.message);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens and closes the live voice session, a network connection and the microphone, with the conversation
  useEffect(() => {
    if (!active) return;
    const environmentId = parseScopedThreadKey(threadKey)?.environmentId;
    if (!environmentId) return end(null);
    // A reply being read by the other engine would talk over the model.
    stopReadAloudIn(threadKey);
    stateRef.current = LIVE_STARTED;
    const connection = openLiveConnection({
      environmentId,
      choice: { provider, voice },
      onEvent: onServerEvent,
      onFailure: ({ message }) =>
        end(message ?? m(msg("Couldn’t connect to the live voice session. Try again."))),
    });
    connectionRef.current = connection;
    const stopTaking = takeVoiceConversationResponses((response) => {
      const [text = "", ...rest] = speechChunks(response.markdown, {
        maxLength: LIVE_REPLY_MAX_LENGTH,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- part of what the voice model is told, which is in English like its instructions
        codeBlockLabel: "(code, shown on screen)",
      });
      if (text) apply({ type: "agent-replied", text, shortened: rest.length > 0 });
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopVoiceConversationIn(threadKey);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      stopTaking();
      clearTimeout(quietTimerRef.current);
      connectionRef.current = null;
      connection.close();
    };
  }, [active, threadKey, provider, voice]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the live voice session, outside React, when the thread's agent starts and stops working
  useEffect(() => {
    if (active) apply({ type: "agent-working", working });
  }, [active, working]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the live voice session, outside React, what the thread's agent is waiting on
  useEffect(() => {
    if (!active) return;
    apply({
      type: "request",
      request:
        requestId === null
          ? null
          : {
              id: requestId,
              kind: requestKind,
              detail: requestDetail,
              answerable: requestAnswerable,
            },
    });
  }, [active, requestId, requestKind, requestDetail, requestAnswerable]);
}
