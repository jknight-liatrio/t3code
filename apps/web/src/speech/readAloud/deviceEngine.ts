import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";

import type { ReadAloudEngine } from "./engine";
import { speechChunks } from "./speechText";

// Chrome stops a long utterance mid-sentence, so each one stays short.
const UTTERANCE_MAX_LENGTH = 200;
const VOICES_TIMEOUT_MS = 1_500;

const synthesis = () => (typeof window === "undefined" ? undefined : window.speechSynthesis);

/** Browsers fill the voice list after the page loads, some only once asked. */
function loadVoices(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const voices = synth.getVoices();
  if (voices.length > 0) return Promise.resolve(voices);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      synth.removeEventListener("voiceschanged", done);
      resolve(synth.getVoices());
    };
    const timer = setTimeout(done, VOICES_TIMEOUT_MS);
    synth.addEventListener("voiceschanged", done);
  });
}

// Chrome can drop an utterance that nothing references before it finishes speaking.
let speaking: SpeechSynthesisUtterance[] = [];

export const speakOnDevice =
  (voiceURI: string): ReadAloudEngine =>
  (request, events) => {
    const synth = synthesis();
    if (!synth) {
      events.onError("no-voices");
      return () => {};
    }
    let stopped = false;
    void loadVoices(synth).then((voices) => {
      if (stopped) return;
      if (voices.length === 0) return events.onError("no-voices");
      const voice = voices.find((candidate) => candidate.voiceURI === voiceURI);
      const chunks = speechChunks(request.markdown, {
        maxLength: UTTERANCE_MAX_LENGTH,
        codeBlockLabel: m(msg("Code block.")),
      });
      if (chunks.length === 0) return events.onEnd();
      synth.cancel();
      speaking = chunks.map((text, index) => {
        const utterance = new SpeechSynthesisUtterance(text);
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        if (index === 0) utterance.onstart = () => !stopped && events.onStart();
        if (index === chunks.length - 1) utterance.onend = () => !stopped && events.onEnd();
        utterance.onerror = ({ error }) => {
          if (stopped || error === "canceled" || error === "interrupted") return;
          stopped = true;
          synth.cancel();
          events.onError(error === "not-allowed" ? "blocked" : "failed");
        };
        return utterance;
      });
      for (const utterance of speaking) synth.speak(utterance);
    });
    return () => {
      stopped = true;
      speaking = [];
      synth.cancel();
    };
  };

let listedVoices: ReadonlyArray<SpeechSynthesisVoice> = [];

function readVoices() {
  const next = synthesis()?.getVoices() ?? [];
  const same =
    next.length === listedVoices.length &&
    next.every((voice, index) => voice.voiceURI === listedVoices[index]?.voiceURI);
  if (!same) listedVoices = next;
  return listedVoices;
}

function subscribeVoices(onChange: () => void) {
  const synth = synthesis();
  synth?.addEventListener("voiceschanged", onChange);
  return () => synth?.removeEventListener("voiceschanged", onChange);
}

const NO_VOICES: ReadonlyArray<SpeechSynthesisVoice> = [];

/** The voices this device can speak with; empty until the browser has listed them. */
export function useDeviceVoices(): ReadonlyArray<SpeechSynthesisVoice> {
  return useSyncExternalStore(subscribeVoices, readVoices, () => NO_VOICES);
}
