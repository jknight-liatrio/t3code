/** How loud, and for how long, counts as someone speaking. Levels are the microphone meter's 0–1. */
export interface EndpointTuning {
  readonly threshold: number;
  /** Sound must stay above the threshold this long before it counts as speech. */
  readonly startMs: number;
  /** Quiet must last this long before the speaker is taken to have finished. */
  readonly endMs: number;
}

export const LISTENING_TUNING: EndpointTuning = { threshold: 0.08, startMs: 150, endMs: 1500 };
// A reply playing through speakers reaches the microphone, so interrupting it takes a clearer voice.
export const INTERRUPT_TUNING: EndpointTuning = { threshold: 0.25, startMs: 400, endMs: 1500 };

// Speech dips between words; it ends only once it falls well below where it started.
const RELEASE = 0.6;

export interface EndpointMemory {
  readonly speaking: boolean;
  /** When the level first crossed toward the other state, if it has not crossed back since. */
  readonly crossedAt: number | null;
}

export const SILENT: EndpointMemory = { speaking: false, crossedAt: null };

/** Follows one microphone level sample; reports the moment speech starts or ends. */
export function nextEndpoint(
  memory: EndpointMemory,
  sample: { readonly level: number; readonly at: number },
  tuning: EndpointTuning,
): { readonly memory: EndpointMemory; readonly event: "speech-started" | "speech-ended" | null } {
  const crossing = memory.speaking
    ? sample.level < tuning.threshold * RELEASE
    : sample.level >= tuning.threshold;
  if (!crossing) return { memory: { ...memory, crossedAt: null }, event: null };
  const crossedAt = memory.crossedAt ?? sample.at;
  const held = sample.at - crossedAt;
  if (held < (memory.speaking ? tuning.endMs : tuning.startMs))
    return { memory: { ...memory, crossedAt }, event: null };
  return {
    memory: { speaking: !memory.speaking, crossedAt: null },
    event: memory.speaking ? "speech-ended" : "speech-started",
  };
}
