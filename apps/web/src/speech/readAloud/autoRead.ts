/** What the open timeline shows, as far as automatic reading cares. */
export interface AutoReadSnapshot {
  readonly threadKey: string;
  /** The agent is running, or waiting on the user before it can go on. */
  readonly working: boolean;
  /** False while the timeline's rows lag the thread's status. */
  readonly settled: boolean;
  /** The id of the latest response that finished normally, if the thread ends in one. */
  readonly latestCompletedId: string | null;
  /** The id of the latest finished response, however it ended. */
  readonly latestId: string | null;
}

export interface AutoReadMemory {
  readonly threadKey: string;
  /** A run was seen in progress, so the response it ends in is new. */
  readonly armed: boolean;
  readonly lastId: string | null;
}

/**
 * Decides whether the snapshot's latest response should be read. A response is read once, only
 * after this timeline watched the run that produced it, and never when it was cut short. A thread
 * opened on a finished response stays silent.
 */
export function nextAutoRead(
  previous: AutoReadMemory | null,
  snapshot: AutoReadSnapshot,
): { readonly memory: AutoReadMemory; readonly speak: boolean } {
  if (previous === null || previous.threadKey !== snapshot.threadKey) {
    return {
      memory: { threadKey: snapshot.threadKey, armed: snapshot.working, lastId: snapshot.latestId },
      speak: false,
    };
  }
  if (snapshot.working) return { memory: { ...previous, armed: true }, speak: false };
  if (!snapshot.settled) return { memory: previous, speak: false };
  const isNew = snapshot.latestId !== null && snapshot.latestId !== previous.lastId;
  return {
    memory: {
      threadKey: snapshot.threadKey,
      armed: false,
      lastId: snapshot.latestId ?? previous.lastId,
    },
    speak: previous.armed && isNew && snapshot.latestCompletedId === snapshot.latestId,
  };
}
