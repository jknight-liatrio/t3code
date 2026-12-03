import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { synthesizeCloudSpeech } from "@t3tools/client-runtime/voice-input";
import {
  CLOUD_SPEECH_SYNTHESIS_MAX_TEXT,
  CloudSpeechSynthesisError,
  type EnvironmentId,
  type ReadAloudVoice,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { readPreparedConnection } from "~/state/session";

import { runEnvironmentSpeech } from "../runEnvironmentSpeech";
import type { ReadAloudEngine, ReadAloudFailure } from "./engine";
import { speechChunks } from "./speechText";

export type CloudReadAloudVoice = Extract<ReadAloudVoice, { kind: "cloud" }>;

const isSynthesisError = Schema.is(CloudSpeechSynthesisError);

type Synthesized = { readonly audio: Uint8Array } | { readonly failure: ReadAloudFailure };

/** One piece of the response as MP3, from the environment that owns the thread. */
function synthesize(
  environmentId: EnvironmentId,
  voice: CloudReadAloudVoice,
  text: string,
  signal: AbortSignal,
): Promise<Synthesized> {
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) return Promise.resolve({ failure: "failed" });
  return runEnvironmentSpeech(
    synthesizeCloudSpeech(prepared, voice.provider, {
      text,
      voice: voice.voice,
      ...(voice.provider === "openai" && voice.model ? { model: voice.model } : {}),
    }).pipe(
      Effect.map((audio): Synthesized => ({ audio })),
      Effect.catch((error) =>
        Effect.succeed<Synthesized>({
          failure:
            error._tag === "RemoteEnvironmentAuthFetchError" && isSynthesisError(error.cause)
              ? { message: error.cause.message }
              : "failed",
        }),
      ),
    ),
    { signal },
  );
}

const played = (audio: HTMLAudioElement) =>
  new Promise<boolean>((resolve) => {
    audio.onended = () => resolve(true);
    audio.onerror = () => resolve(false);
  });

export const speakInCloud =
  (voice: CloudReadAloudVoice, environmentId?: EnvironmentId): ReadAloudEngine =>
  (request, events) => {
    const environment = environmentId ?? parseScopedThreadKey(request.threadKey)?.environmentId;
    const chunks = speechChunks(request.markdown, {
      maxLength: CLOUD_SPEECH_SYNTHESIS_MAX_TEXT - 96,
      codeBlockLabel: m(msg("Code block.")),
    });
    const audio = new Audio();
    const abort = new AbortController();
    let stopped = false;
    let url: string | null = null;
    const release = () => {
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    const fail = (failure: ReadAloudFailure) => {
      if (stopped) return;
      stopped = true;
      release();
      events.onError(failure);
    };
    const run = async () => {
      if (!environment) return fail("failed");
      const fetch = (index: number) => synthesize(environment, voice, chunks[index]!, abort.signal);
      // The next piece is fetched while this one plays, so the voice does not pause between them.
      let next = chunks.length > 0 ? fetch(0) : null;
      for (let index = 0; next !== null; index++) {
        const result = await next;
        if (stopped) return;
        if ("failure" in result) return fail(result.failure);
        next = index + 1 < chunks.length ? fetch(index + 1) : null;
        release();
        url = URL.createObjectURL(new Blob([result.audio.slice()], { type: "audio/mpeg" }));
        audio.src = url;
        const finished = played(audio);
        try {
          await audio.play();
        } catch (error) {
          return fail(
            error instanceof DOMException && error.name === "NotAllowedError"
              ? "blocked"
              : "failed",
          );
        }
        if (stopped) return;
        if (index === 0) events.onStart();
        if (!(await finished)) return fail("failed");
        if (stopped) return;
      }
      stopped = true;
      release();
      events.onEnd();
    };
    void run().catch(() => fail("failed"));
    return () => {
      stopped = true;
      abort.abort();
      audio.pause();
      audio.removeAttribute("src");
      release();
    };
  };
