import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "~/i18n/messages";

import { approvalAnswer } from "./approvalWords";

describe("approvalAnswer", () => {
  it.each([
    ["Approve.", "accept"],
    ["  YES! ", "accept"],
    ["go ahead", "accept"],
    ["Decline", "decline"],
    ["No.", "decline"],
    ["yes but check the path first", null],
    ["don't approve that", null],
    ["no no no wait", null],
    ["approve and decline", null],
    ["", null],
    ["…", null],
  ] as const)("%j answers %s", (transcript, answer) => {
    expect(approvalAnswer(transcript)).toBe(answer);
  });

  it("accepts the interface language's words beside English", () => {
    // The approving words are resolved first, then the declining ones.
    const german = () => {
      const lists = ["genehmigen, ja", "ablehnen, nein"];
      return (() => lists.shift() ?? "") as unknown as MessageResolver;
    };
    expect(approvalAnswer("Ja.", german())).toBe("accept");
    expect(approvalAnswer("Nein", german())).toBe("decline");
    expect(approvalAnswer("yes", german())).toBe("accept");
  });
});
