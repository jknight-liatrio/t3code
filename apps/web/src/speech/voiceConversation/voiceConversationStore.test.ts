import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  setVoiceConversationPhase,
  setVoiceConversationTimelineBusy,
  stopVoiceConversation,
  stopVoiceConversationIn,
  toggleVoiceConversation,
  useVoiceConversationStore,
} from "./voiceConversationStore";

const state = () => useVoiceConversationStore.getState();

afterEach(() => stopVoiceConversation());

describe("voice conversation store", () => {
  it("is on in one thread at a time and toggles off where it is on", () => {
    toggleVoiceConversation("thread-a");
    expect(state().threadKey).toBe("thread-a");
    toggleVoiceConversation("thread-b");
    expect(state().threadKey).toBe("thread-b");
    toggleVoiceConversation("thread-b");
    expect(state()).toEqual({ threadKey: null, phase: null, timelineBusy: false });
  });

  it("ignores a thread that is not the one in conversation", () => {
    toggleVoiceConversation("thread-a");
    setVoiceConversationPhase("thread-b", "speaking");
    setVoiceConversationTimelineBusy("thread-b", true);
    stopVoiceConversationIn("thread-b");
    expect(state()).toEqual({ threadKey: "thread-a", phase: "waiting", timelineBusy: false });
    setVoiceConversationPhase("thread-a", "listening");
    setVoiceConversationTimelineBusy("thread-a", true);
    expect(state()).toMatchObject({ phase: "listening", timelineBusy: true });
  });

  it("starts each conversation without the last one's busy timeline", () => {
    toggleVoiceConversation("thread-a");
    setVoiceConversationTimelineBusy("thread-a", true);
    toggleVoiceConversation("thread-b");
    expect(state().timelineBusy).toBe(false);
  });
});
