import { memo, use, useEffect, useRef } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { nextAutoRead, type AutoReadMemory } from "~/speech/readAloud/autoRead";
import {
  attachReadAloudTimeline,
  startAutoReadAloud,
  startReadAloud,
  stopReadAloudIn,
} from "~/speech/readAloud/readAloudStore";

import {
  deliverVoiceConversationResponse,
  setVoiceConversationTimelineBusy,
  useVoiceConversationActive,
} from "~/speech/voiceConversation/voiceConversationStore";

import { HiddenThreadContext } from "./backgroundThread";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/** The thread's latest finished response with something to read, and whether it ended normally. */
function latestReadableResponse(rows: ReadonlyArray<MessagesTimelineRow>) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    const closesResponse =
      row.kind === "assistant-meta" || (row.kind === "message" && row.showAssistantMeta);
    if (!closesResponse || !row.message.text.trim()) continue;
    return {
      messageId: row.message.id as string,
      markdown: row.message.text,
      completed: row.projectedItem === undefined || row.projectedItem.item.status === "completed",
    };
  }
  return null;
}

/** Connects the open thread's timeline to reading aloud; renders nothing. */
export const ReadAloudTimelineBridge = memo(function ReadAloudTimelineBridge({
  threadKey,
  rows,
  working,
  settled,
}: {
  readonly threadKey: string;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  /** The agent is running, or waiting on the user before it can go on. */
  readonly working: boolean;
  /** False while the rows lag the thread's status. */
  readonly settled: boolean;
}) {
  // A thread kept mounted under Settings or Usage is out of sight, so it stays silent.
  const shown = !use(HiddenThreadContext);
  const autoReadSetting = useClientSettings((settings) => settings.readAloudAutoRead);
  // A voice conversation is spoken both ways, whatever the setting says.
  const voiceConversation = useVoiceConversationActive(threadKey);
  const autoRead = voiceConversation || autoReadSetting;
  const latest = latestReadableResponse(rows);
  const latestId = latest?.messageId ?? null;
  const markdown = latest?.markdown ?? null;
  const completed = latest?.completed ?? false;
  const memoryRef = useRef<AutoReadMemory | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a voice reading this thread must stop when the timeline leaves it
  useEffect(() => {
    if (shown) return () => stopReadAloudIn(threadKey);
  }, [threadKey, shown]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the latest response with the read-aloud store, which shortcuts and the palette read
  useEffect(() => {
    if (!shown) return;
    return attachReadAloudTimeline({
      threadKey,
      latest: () =>
        latestId === null || markdown === null
          ? null
          : { threadKey, messageId: latestId, markdown },
    });
  }, [threadKey, shown, latestId, markdown]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts speech, an effect outside React, when a watched run ends in a new response
  useEffect(() => {
    if (!shown) {
      memoryRef.current = null;
      return;
    }
    const { memory, speak } = nextAutoRead(memoryRef.current, {
      threadKey,
      working,
      settled,
      latestId,
      latestCompletedId: completed ? latestId : null,
    });
    memoryRef.current = memory;
    if (speak && autoRead && latestId !== null && markdown !== null) {
      const response = { threadKey, messageId: latestId, markdown };
      if (!voiceConversation) startAutoReadAloud(response);
      // A live voice model tells the person itself. Otherwise the conversation's own window
      // reads the reply at once, so its microphone knows not to open.
      else if (!deliverVoiceConversationResponse(response)) startReadAloud(response);
    }
    // After the reply has started, so the conversation never sees the thread idle and silent.
    if (voiceConversation) setVoiceConversationTimelineBusy(threadKey, working || !settled);
  }, [
    threadKey,
    shown,
    working,
    settled,
    latestId,
    markdown,
    completed,
    autoRead,
    voiceConversation,
  ]);

  return null;
});
