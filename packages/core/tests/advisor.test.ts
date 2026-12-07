import { describe, expect, it } from "vitest";
import {
  ADVISOR_TOOL_SPEC,
  advisorMessages,
  advisorNote,
  contextLimits,
  questionsNote,
} from "../src/session/advisor";

describe("context limits", () => {
  it("asks for 500K at most, and never more than the model's listing", () => {
    expect(contextLimits(1_000_000, "cloud")).toEqual({ window: 500_000, compactAt: 450_000 });
    expect(contextLimits(1_000_000, "local")).toEqual({ window: 500_000, compactAt: 450_000 });
    expect(contextLimits(200_000, "cloud")).toEqual({ window: 200_000, compactAt: 180_000 });
  });

  it("gives an unlisted cloud model 500K and leaves an unlisted local model to the engine", () => {
    expect(contextLimits(null, "cloud")).toEqual({ window: 500_000, compactAt: 450_000 });
    expect(contextLimits(null, "local")).toBeNull();
    expect(contextLimits(0, "local")).toBeNull();
  });
});

describe("advisor", () => {
  it("builds the advisor's input from the tool call, and refuses a call without a question", () => {
    expect(advisorMessages({ question: " Why does it fail? ", context: "the error" })).toEqual([
      { role: "user", content: "Question: Why does it fail?\n\nContext:\nthe error" },
    ]);
    expect(advisorMessages({ question: "Which one?" })).toEqual([{ role: "user", content: "Question: Which one?" }]);
    expect(advisorMessages({ context: "only context" })).toBeNull();
    expect(advisorMessages(null)).toBeNull();
  });

  it("tells the model when to consult the advisor and when to ask the user instead", () => {
    const note = advisorNote({ ref: "ditfa:helixfa-pro", label: "Helixfa Pro", providerLabel: "Ditfa" });
    expect(note).toContain("Helixfa Pro");
    expect(note).toContain(ADVISOR_TOOL_SPEC.name);
    expect(note).toContain("request_user_input");
    expect(questionsNote()).toMatch(/language the user writes in/);
  });
});
