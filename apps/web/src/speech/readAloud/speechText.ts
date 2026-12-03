import { markdownSpeechLines } from "~/components/chat/timelineMinimapItems";
import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";

const ENDS_SENTENCE = /[.!?:;…。！？]["')\]]*$/;

function splitLong(sentence: string, maxLength: number): string[] {
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > maxLength) {
    const space = rest.lastIndexOf(" ", maxLength);
    const cut = space > 0 ? space : maxLength;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/**
 * A response as the pieces a voice reads in order, none longer than `maxLength`. Pieces break
 * between sentences where they can, so the pause between two pieces sounds natural.
 */
export function speechChunks(
  markdown: string,
  options: { readonly maxLength: number; readonly codeBlockLabel: string },
): string[] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
  const chunks: string[] = [];
  let current = "";
  for (const line of markdownSpeechLines(
    renderCodexDirectivesForCopy(markdown),
    options.codeBlockLabel,
  )) {
    // A heading or list item without punctuation would run into the next line.
    const spoken = ENDS_SENTENCE.test(line) ? line : `${line}.`;
    for (const { segment } of segmenter.segment(spoken)) {
      for (const piece of splitLong(segment.trim(), options.maxLength)) {
        if (!piece) continue;
        if (current && current.length + 1 + piece.length > options.maxLength) {
          chunks.push(current);
          current = "";
        }
        current = current ? `${current} ${piece}` : piece;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
