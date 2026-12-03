/** Why reading stopped early. A string is a message to show as it is. */
export type ReadAloudFailure = "no-voices" | "blocked" | "failed" | { readonly message: string };

export interface ReadAloudEvents {
  readonly onStart: () => void;
  readonly onEnd: () => void;
  readonly onError: (failure: ReadAloudFailure) => void;
}

export interface ReadAloudRequest {
  readonly threadKey: string;
  readonly messageId: string;
  readonly markdown: string;
}

/** Starts reading and returns the stop. No event fires after stop. */
export type ReadAloudEngine = (request: ReadAloudRequest, events: ReadAloudEvents) => () => void;
