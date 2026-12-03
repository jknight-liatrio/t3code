import {
  assistantCitationsToPlainText,
  splitsSurrogatePair,
} from "@t3tools/shared/assistantCitations";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import type { Nodes } from "hast";

import { markdownTree } from "~/markdown/wordsHast";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export interface TimelineMinimapItem {
  readonly id: string;
  readonly rowIndex: number;
  readonly userText: string | null;
  readonly assistantText: string | null;
}

export function deriveTimelineMinimapItems(
  rows: ReadonlyArray<MessagesTimelineRow>,
): TimelineMinimapItem[] {
  const items: TimelineMinimapItem[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row?.kind !== "message" || row.message.role !== "user") {
      continue;
    }

    items.push({
      id: row.id,
      rowIndex: index,
      userText: isAttachmentOnlyBootstrapPrompt(row.message.text) ? "" : row.message.text,
      assistantText: resolveFinalAssistantTextForTurn(rows, index),
    });
  }
  return items;
}

function resolveFinalAssistantTextForTurn(
  rows: ReadonlyArray<MessagesTimelineRow>,
  userRowIndex: number,
) {
  let finalAssistantText: string | null = null;
  for (let index = userRowIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (row?.kind !== "message") {
      continue;
    }
    if (row.message.role === "user") {
      break;
    }
    if (row.message.role === "assistant") {
      finalAssistantText = row.message.text ?? null;
    }
  }
  return finalAssistantText;
}

// Elements whose children run together; every other element is separated by a space.
// A tight list item holds its text bare, without the paragraph a loose one wraps it in.
const INLINE_PARENTS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "td",
  "th",
  "em",
  "strong",
  "del",
  "a",
  "code",
  "span",
  "sup",
  "sub",
]);

// Elements a listener hears as separate sentences.
const SPOKEN_BLOCKS = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "blockquote"]);

/** With `codeBlockLabel`, the text is for speech: blocks end a line and code blocks are named, not read. */
function markdownNodeText(node: Nodes, codeBlockLabel?: string): string {
  // Speech breaks lines itself, so a newline in the source is only a space.
  if (node.type === "text")
    return codeBlockLabel === undefined ? node.value : node.value.replace(/\n/g, " ");
  if (node.type === "element" && node.tagName === "br") return " ";
  if (node.type === "element" && node.tagName === "img") return String(node.properties.alt ?? "");
  if (node.type !== "element" && node.type !== "root") return "";
  // Footnote markers and the footnote list are not part of the message's prose.
  if (
    node.type === "element" &&
    (node.properties.dataFootnotes !== undefined || node.properties.dataFootnoteRef !== undefined)
  )
    return "";
  const spoken = codeBlockLabel !== undefined && node.type === "element";
  if (spoken && node.tagName === "pre") return `\n${codeBlockLabel}\n`;
  const separator = node.type === "element" && INLINE_PARENTS.has(node.tagName) ? "" : " ";
  const children = node.children.map((child) => markdownNodeText(child, codeBlockLabel));
  const joined = children.join(separator);
  // A thread autolink's only text is its URL.
  const text =
    node.type === "element" && node.tagName === "a" && parseThreadLinkHref(joined) !== null
      ? "a thread"
      : joined;
  if (!spoken) return text;
  // A pause after each table cell keeps a row from running together.
  if (node.tagName === "td" || node.tagName === "th") return `${text}, `;
  return SPOKEN_BLOCKS.has(node.tagName) ? `${text}\n` : text;
}

/** Markdown as one line of the text it renders, without markup or link targets. */
export function markdownPlainText(markdown: string): string {
  return markdownNodeText(markdownTree(markdown)).replace(/\s+/g, " ").trim();
}

/** Markdown as the lines a voice reads, each code block replaced by `codeBlockLabel`. */
export function markdownSpeechLines(markdown: string, codeBlockLabel: string): string[] {
  return markdownNodeText(markdownTree(markdown), codeBlockLabel)
    .split("\n")
    .map((line) =>
      line
        .replace(/\s+/g, " ")
        .replace(/(?:\s*,)+\s*$/, "")
        .trim(),
    )
    .filter(Boolean);
}

// The tooltip shows a few lines; bound parsing work for long messages and streaming responses.
function markdownMinimapPreview(markdown: string | null) {
  if (markdown === null) return null;
  const compact = markdownPlainText(
    markdown.slice(0, splitsSurrogatePair(markdown, 1_500) ? 1_499 : 1_500),
  );
  return compact.length > 0 ? compact : null;
}

export function resolveTimelineMinimapPreview(
  item: TimelineMinimapItem | null,
): TimelineMinimapItem | null {
  return item === null
    ? null
    : {
        ...item,
        // Before markdown parsing, which would reduce a citation link to "Assistant quote".
        userText: markdownMinimapPreview(
          item.userText === null
            ? null
            : assistantCitationsToPlainText(
                replaceComposerContextReferences(item.userText, (reference) => reference.label),
              ),
        ),
        assistantText: markdownMinimapPreview(item.assistantText),
      };
}
