import { chooseRecordingMicrophone } from "../browserMicrophones";
import workletUrl from "../pcmWorklet.ts?worker&url";
import { requestMicrophone } from "../requestMicrophone";
import { INTERRUPT_TUNING, nextEndpoint, SILENT } from "./endpoint";

/**
 * Listens for someone starting to speak while a reply is read aloud, and calls `onSpeech` once.
 * The microphone is only metered: nothing is recorded or sent, so the reply itself is never
 * transcribed. Returns the stop. A microphone that cannot be opened simply never interrupts.
 */
export function startInterruptMonitor(onSpeech: () => void): () => void {
  const abort = new AbortController();
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  const release = () => {
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close();
    stream = undefined;
    context = undefined;
  };
  const open = async () => {
    stream = await requestMicrophone(await chooseRecordingMicrophone(), abort.signal);
    context = new AudioContext();
    await context.audioWorklet.addModule(workletUrl);
    if (abort.signal.aborted) return release();
    const meter = new AudioWorkletNode(context, "t3-pcm-capture", {
      channelCount: 1,
      processorOptions: { meterOnly: true },
    });
    let memory = SILENT;
    meter.port.onmessage = ({ data }: MessageEvent<number | "stopped">) => {
      if (abort.signal.aborted || typeof data !== "number") return;
      const next = nextEndpoint(memory, { level: data, at: performance.now() }, INTERRUPT_TUNING);
      memory = next.memory;
      if (next.event !== "speech-started") return;
      abort.abort();
      release();
      onSpeech();
    };
    context.createMediaStreamSource(stream).connect(meter);
    // The processor emits silence, keeping the graph active without microphone playback.
    meter.connect(context.destination);
    await context.resume();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    meter.port.postMessage("start");
  };
  void open().catch(release);
  return () => {
    abort.abort();
    release();
  };
}
