import { describe, expect, it } from "vite-plus/test";

import { speechChunks } from "./speechText";

const read = (markdown: string, maxLength = 4000) =>
  speechChunks(markdown, { maxLength, codeBlockLabel: "Code block." });

describe("speechChunks", () => {
  it.each([
    [
      "drops markup and link targets",
      "Run **this** [guide](https://example.com/x).",
      "Run this guide.",
    ],
    ["ends headings and list items", "# Plan\n\n- one\n- two", "Plan. one. two."],
    [
      "names a code block instead of reading it",
      "Try:\n\n```ts\nconst a = 1;\n```\n\nDone.",
      "Try: Code block. Done.",
    ],
    [
      "reads a table row as one sentence",
      "| Step | Tool |\n|---|---|\n| Read | `read` |\n",
      "Step, Tool. Read, read.",
    ],
    ["joins a paragraph's wrapped lines", "one\ntwo", "one two."],
    ["keeps inline code", "Call `run()` now", "Call run() now."],
    ["reads nothing for an empty response", "  \n", ""],
  ])("%s", (_name, markdown, spoken) => {
    expect(read(markdown).join(" ")).toBe(spoken);
  });

  it("breaks between sentences and never exceeds the limit", () => {
    const chunks = read("First sentence here. Second sentence here. Third one.", 30);
    expect(chunks).toEqual(["First sentence here.", "Second sentence here.", "Third one."]);
  });

  it("splits a sentence longer than the limit at a space", () => {
    const chunks = read("alpha beta gamma delta epsilon", 12);
    expect(chunks.every((chunk) => chunk.length <= 12)).toBe(true);
    expect(chunks.join(" ")).toBe("alpha beta gamma delta epsilon.");
  });
});
