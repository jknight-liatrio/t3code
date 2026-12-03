import { create } from "zustand";

import type { VoicePhase } from "./conversation";

/** Voice mode is on in at most one thread: the one whose composer drives it. */
export interface VoiceConversationState {
  readonly threadKey: string | null;
  readonly phase: VoicePhase | null;
  /** The thread's timeline still shows a run in progress, or has not caught up with its end. */
  readonly timelineBusy: boolean;
}

const OFF: VoiceConversationState = { threadKey: null, phase: null, timelineBusy: false };

export const useVoiceConversationStore = create<VoiceConversationState>(() => OFF);

export function stopVoiceConversation(): void {
  if (useVoiceConversationStore.getState().threadKey !== null)
    useVoiceConversationStore.setState(OFF);
}

/** Turns voice mode off if it is on in `threadKey`, leaving another thread's alone. */
export function stopVoiceConversationIn(threadKey: string): void {
  if (useVoiceConversationStore.getState().threadKey === threadKey) stopVoiceConversation();
}

/** Turns voice mode on in the thread, or off if it is already on there. */
export function toggleVoiceConversation(threadKey: string): void {
  if (useVoiceConversationStore.getState().threadKey === threadKey) stopVoiceConversation();
  else useVoiceConversationStore.setState({ threadKey, phase: "waiting", timelineBusy: false });
}

export function setVoiceConversationPhase(threadKey: string, phase: VoicePhase): void {
  const state = useVoiceConversationStore.getState();
  if (state.threadKey === threadKey && state.phase !== phase)
    useVoiceConversationStore.setState({ phase });
}

export function setVoiceConversationTimelineBusy(threadKey: string, timelineBusy: boolean): void {
  const state = useVoiceConversationStore.getState();
  if (state.threadKey === threadKey && state.timelineBusy !== timelineBusy)
    useVoiceConversationStore.setState({ timelineBusy });
}

/** A response the thread's agent finished, in the form the read-aloud voice takes. */
export interface VoiceConversationResponse {
  readonly threadKey: string;
  readonly messageId: string;
  readonly markdown: string;
}

let liveResponseHandler: ((response: VoiceConversationResponse) => void) | null = null;

/** A live voice model tells the person about responses itself; returns the unregister. */
export function takeVoiceConversationResponses(
  handler: (response: VoiceConversationResponse) => void,
): () => void {
  liveResponseHandler = handler;
  return () => {
    if (liveResponseHandler === handler) liveResponseHandler = null;
  };
}

/** Hands a finished response to the live voice model. False when none is in conversation. */
export function deliverVoiceConversationResponse(response: VoiceConversationResponse): boolean {
  if (!liveResponseHandler) return false;
  liveResponseHandler(response);
  return true;
}

export function useVoiceConversationActive(threadKey: string | null): boolean {
  return useVoiceConversationStore((state) => threadKey !== null && state.threadKey === threadKey);
}
