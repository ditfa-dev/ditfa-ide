import { describe, expect, it } from "vitest";

import { fixHeadline, fixOutcome, type ProblemInfo } from "@ditfa-ide/core/completion/quickFix";

const problem = (line: number, message: string, extra: Partial<ProblemInfo> = {}): ProblemInfo => ({
  startLine: line,
  endLine: line,
  severity: "error",
  message,
  source: "ts",
  code: "1005",
  ...extra,
});

const window = { startLine: 1, endLine: 10 };

describe("what a quick fix did", () => {
  it("counts a fix that cleared its problems as clean", () => {
    const comma = problem(1, "',' expected.");
    expect(fixOutcome([comma], [comma], [], window)).toEqual({ left: 0, introduced: 0 });
  });

  it("finds the problem it was asked to fix, even on another line", () => {
    const comma = problem(1, "',' expected.");
    expect(fixOutcome([comma], [comma], [problem(3, "',' expected.")], window)).toEqual({ left: 1, introduced: 0 });
  });

  it("tells a new problem from one that was there already", () => {
    const target = problem(1, "',' expected.");
    const old = problem(4, "Unused variable.", { severity: "warning", code: "6133" });
    const fresh = problem(5, "Cannot find name 'x'.", { code: "2304" });
    expect(fixOutcome([target], [target, old], [old, fresh], window)).toEqual({ left: 0, introduced: 1 });
  });

  it("ignores hints and problems outside the fixed lines", () => {
    const target = problem(1, "',' expected.");
    const hint = problem(2, "Could be const.", { severity: "hint" });
    const far = problem(40, "Somewhere else.", { code: "9" });
    expect(fixOutcome([target], [target], [hint, far], window)).toEqual({ left: 0, introduced: 0 });
  });
});

describe("the line above the fix", () => {
  it("says it plainly", () => {
    expect(fixHeadline(1, null)).toBe("Fixed by Ditfa");
    expect(fixHeadline(1, { left: 0, introduced: 0 })).toBe("Fixed by Ditfa");
    expect(fixHeadline(3, { left: 0, introduced: 0 })).toBe("Fixed 3 problems");
    expect(fixHeadline(3, { left: 1, introduced: 0 })).toBe("Fixed 2 of 3 problems");
    expect(fixHeadline(1, { left: 1, introduced: 0 })).toBe("Ditfa's change did not fix the problem");
    expect(fixHeadline(1, { left: 0, introduced: 2 })).toBe("The fix brought 2 new problems");
    // Silence from the language server proves nothing, so the line does not claim a fix.
    expect(fixHeadline(1, { left: 0, introduced: 0, unchecked: true })).toBe("Ditfa's fix is in, not yet checked");
  });
});
