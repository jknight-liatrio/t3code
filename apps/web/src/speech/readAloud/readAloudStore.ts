import { msg } from "gt-react";
import { create } from "zustand";

import { toastManager } from "~/components/ui/toast";
import { getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";

import { speakInCloud } from "./cloudEngine";
import { speakOnDevice } from "./deviceEngine";
import type { ReadAloudEngine, ReadAloudFailure, ReadAloudRequest } from "./engine";

/** One response is read at a time, app-wide. */
export interface ReadAloudState {
  readonly threadKey: string | null;
  readonly messageId: string | null;
  readonly status: "idle" | "loading" | "speaking";
}

const IDLE: ReadAloudState = { threadKey: null, messageId: null, status: "idle" };

export const useReadAloudStore = create<ReadAloudState>(() => IDLE);

let stopCurrent: (() => void) | null = null;
let settleCurrent: (() => void) | null = null;
// Events from a reading that was replaced or stopped must not touch the one that followed.
let generation = 0;

function chosenEngine(): ReadAloudEngine {
  const voice = getClientSettings().readAloudVoice;
  return voice.kind === "cloud" ? speakInCloud(voice) : speakOnDevice(voice.voiceURI);
}

function failureMessage(failure: ReadAloudFailure): string {
  if (typeof failure === "object") return failure.message;
  switch (failure) {
    case "no-voices":
      return m(msg("No voices are installed on this device."));
    case "blocked":
      return m(msg("The browser blocked audio. Use Read aloud on the response to hear it."));
    case "failed":
      return m(msg("Couldn’t read this response aloud."));
  }
}

function finish() {
  generation++;
  stopCurrent = null;
  const settle = settleCurrent;
  settleCurrent = null;
  useReadAloudStore.setState(IDLE);
  settle?.();
}

export function stopReadAloud(): void {
  const stop = stopCurrent;
  finish();
  stop?.();
}

/** Stops reading if it is reading in `threadKey`, leaving another thread's reading alone. */
export function stopReadAloudIn(threadKey: string): void {
  if (useReadAloudStore.getState().threadKey === threadKey) stopReadAloud();
}

/** Reads `request` aloud, replacing whatever was being read. `onSettled` runs once it is over. */
export function startReadAloud(
  request: ReadAloudRequest,
  options: { readonly engine?: ReadAloudEngine; readonly onSettled?: () => void } = {},
): void {
  stopReadAloud();
  const run = ++generation;
  const current = () => run === generation;
  settleCurrent = options.onSettled ?? null;
  useReadAloudStore.setState({
    threadKey: request.threadKey,
    messageId: request.messageId,
    status: "loading",
  });
  const stop = (options.engine ?? chosenEngine())(request, {
    onStart: () => {
      if (current()) useReadAloudStore.setState({ status: "speaking" });
    },
    onEnd: () => {
      if (current()) finish();
    },
    onError: (failure) => {
      if (!current()) return;
      finish();
      toastManager.add({ type: "error", title: failureMessage(failure) });
    },
  });
  // An engine that ends before returning has already been cleaned up.
  if (current()) stopCurrent = stop;
}

/** Whether `request` is the response being read or loaded. */
function isReadingAloud(state: ReadAloudState, request: ReadAloudRequest): boolean {
  return (
    state.status !== "idle" &&
    state.threadKey === request.threadKey &&
    state.messageId === request.messageId
  );
}

export function toggleReadAloud(request: ReadAloudRequest): void {
  if (isReadingAloud(useReadAloudStore.getState(), request)) stopReadAloud();
  else startReadAloud(request);
}

const AUTO_READ_LOCK = "t3code:read-aloud:auto";

/**
 * Reads a response nobody asked for by hand. Several windows can show the same thread, so only
 * the one holding the lock speaks.
 */
export function startAutoReadAloud(request: ReadAloudRequest): void {
  if (typeof navigator === "undefined" || !navigator.locks) return startReadAloud(request);
  void navigator.locks.request(AUTO_READ_LOCK, { ifAvailable: true }, (lock) =>
    lock === null
      ? undefined
      : new Promise<void>((resolve) => startReadAloud(request, { onSettled: resolve })),
  );
}

/** What reading aloud needs from the timeline that shows a thread. */
interface ReadAloudTimeline {
  readonly threadKey: string;
  /** The thread's latest finished response, if it has one worth reading. */
  readonly latest: () => ReadAloudRequest | null;
}

// A side chat's timeline is mounted beside its parent's, so more than one can be attached.
const attachedTimelines = new Map<string, ReadAloudTimeline>();

/** Attaches the timeline showing a thread; returns the detach. */
export function attachReadAloudTimeline(timeline: ReadAloudTimeline): () => void {
  attachedTimelines.set(timeline.threadKey, timeline);
  return () => {
    if (attachedTimelines.get(timeline.threadKey) === timeline)
      attachedTimelines.delete(timeline.threadKey);
  };
}

/** Whether the thread is being read, or has a response to read. */
export function canToggleLatestReadAloud(threadKey: string): boolean {
  const state = useReadAloudStore.getState();
  return (
    (state.status !== "idle" && state.threadKey === threadKey) ||
    (attachedTimelines.get(threadKey)?.latest() ?? null) !== null
  );
}

/** Stops reading in the thread, or reads its latest response. */
export function toggleLatestReadAloud(threadKey: string): void {
  const state = useReadAloudStore.getState();
  if (state.status !== "idle" && state.threadKey === threadKey) return stopReadAloud();
  const latest = attachedTimelines.get(threadKey)?.latest() ?? null;
  if (latest) startReadAloud(latest);
}

// Speech synthesis outlives a reload unless it is cancelled.
if (typeof window !== "undefined") window.addEventListener("pagehide", stopReadAloud);
