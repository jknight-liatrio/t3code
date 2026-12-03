import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

// English is always accepted: dictation often runs in English whatever the interface language.
const APPROVE = ["approve", "approved", "yes", "allow", "accept", "go ahead"];
const DECLINE = ["decline", "deny", "no", "reject", "stop"];

const spoken = (text: string) =>
  text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** A translator lists the words as one comma-separated message. */
const words = (list: string) =>
  list
    .split(/[,،、，]/)
    .map(spoken)
    .filter(Boolean);

/**
 * What a spoken answer to an approval request means. Only an answer that is nothing but one of
 * the words counts: "yes" approves, while "yes but check the path first" answers nothing, so a
 * sentence overheard or addressed to someone else cannot run a command.
 */
export function approvalAnswer(
  transcript: string,
  resolve: MessageResolver = m,
): "accept" | "decline" | null {
  const heard = spoken(transcript);
  if (!heard) return null;
  const approve = [
    ...APPROVE,
    ...words(
      resolve(
        msg({ context: "spoken words that approve a request, comma-separated" })`approve, yes`,
      ),
    ),
  ];
  const decline = [
    ...DECLINE,
    ...words(
      resolve(
        msg({ context: "spoken words that decline a request, comma-separated" })`decline, no`,
      ),
    ),
  ];
  if (decline.includes(heard)) return "decline";
  return approve.includes(heard) ? "accept" : null;
}
