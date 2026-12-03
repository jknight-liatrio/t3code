import { createLiveVoiceSession } from "@t3tools/client-runtime/voice-input";
import { LiveVoiceError, type EnvironmentId, type LiveVoiceChoice } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { readPreparedConnection } from "~/state/session";

import { chooseRecordingMicrophone } from "../../browserMicrophones";
import { requestMicrophone } from "../../requestMicrophone";
import { runEnvironmentSpeech } from "../../runEnvironmentSpeech";
import { parseLiveServerEvent, type LiveClientEvent, type LiveServerEvent } from "./liveEvents";

const isLiveVoiceError = Schema.is(LiveVoiceError);
// The channel name OpenAI's Live API expects its events on.
const EVENTS_CHANNEL = "oai-events";

export interface LiveConnection {
  readonly send: (event: LiveClientEvent) => void;
  readonly close: () => void;
}

/** Why a session could not start or carry on, in words to show as they are when there are any. */
export type LiveConnectionFailure = { readonly message: string | null };

/**
 * Opens a live voice session: the microphone and the model's voice travel between this browser
 * and the provider directly, and only the opening handshake goes through the environment, which
 * holds the key. `onFailure` is called at most once, and never after `close`.
 */
export function openLiveConnection(input: {
  readonly environmentId: EnvironmentId;
  readonly choice: LiveVoiceChoice;
  readonly onEvent: (event: LiveServerEvent) => void;
  readonly onFailure: (failure: LiveConnectionFailure) => void;
}): LiveConnection {
  const abort = new AbortController();
  const peer = new RTCPeerConnection();
  const voice = new Audio();
  const channel = peer.createDataChannel(EVENTS_CHANNEL);
  let microphone: MediaStream | undefined;
  let ended = false;
  // Commands given before the channel opens are sent once it has.
  let unsent: LiveClientEvent[] = [];

  const release = () => {
    ended = true;
    abort.abort();
    microphone?.getTracks().forEach((track) => track.stop());
    voice.pause();
    voice.srcObject = null;
    peer.close();
  };
  const fail = (message: string | null) => {
    if (ended) return;
    release();
    input.onFailure({ message });
  };
  const send = (event: LiveClientEvent) => {
    if (ended) return;
    if (channel.readyState === "open") channel.send(JSON.stringify(event));
    else unsent.push(event);
  };

  channel.addEventListener("open", () => {
    const queued = unsent;
    unsent = [];
    queued.forEach(send);
  });
  channel.addEventListener("message", ({ data }) => {
    const event = ended ? null : parseLiveServerEvent(data);
    if (event) input.onEvent(event);
  });
  peer.addEventListener("track", ({ streams }) => {
    voice.srcObject = streams[0] ?? null;
    void voice.play().catch(() => fail(null));
  });
  peer.addEventListener("connectionstatechange", () => {
    if (peer.connectionState === "failed" || peer.connectionState === "closed") fail(null);
  });

  const open = async () => {
    const prepared = readPreparedConnection(input.environmentId);
    if (!prepared) return fail(null);
    microphone = await requestMicrophone(await chooseRecordingMicrophone(), abort.signal);
    for (const track of microphone.getAudioTracks()) peer.addTrack(track, microphone);
    await peer.setLocalDescription(await peer.createOffer());
    const sdp = peer.localDescription?.sdp;
    if (!sdp) return fail(null);
    const answer = await runEnvironmentSpeech(
      createLiveVoiceSession(prepared, input.choice.provider, {
        sdp,
        voice: input.choice.voice,
      }).pipe(
        Effect.map((session) => ({ sdp: session.sdp, message: null })),
        Effect.catch((error) =>
          Effect.succeed({
            sdp: null,
            message:
              error._tag === "RemoteEnvironmentAuthFetchError" && isLiveVoiceError(error.cause)
                ? error.cause.message
                : null,
          }),
        ),
      ),
      { signal: abort.signal },
    );
    if (ended) return;
    if (answer.sdp === null) return fail(answer.message);
    await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  };
  void open().catch(() => fail(null));

  return {
    send,
    close: () => {
      if (ended) return;
      // Ending the session by name stops its billing at once instead of at a timeout.
      if (channel.readyState === "open") channel.send(JSON.stringify({ type: "session.close" }));
      release();
    },
  };
}
