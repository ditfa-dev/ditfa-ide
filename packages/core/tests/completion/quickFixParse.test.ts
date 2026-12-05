import { describe, expect, it } from "vitest";

import { accountFirst, parseQuickFix } from "@ditfa-ide/core/completion/quickFix";

describe("parseQuickFix keeps how the excerpt ends", () => {
  it("adds no newline to an excerpt that ends mid-file", () => {
    expect(parseQuickFix("```ts\nconst a = 1;\n```", "const a = ;")).toBe("const a = 1;");
    expect(parseQuickFix("const a = 1;\n\n", "const a = ;")).toBe("const a = 1;");
  });

  it("keeps the final newline of an excerpt that reaches the end of the file", () => {
    expect(parseQuickFix("```ts\nconst a = 1;\n```", "const a = ;\n")).toBe("const a = 1;\n");
    expect(parseQuickFix("const a = 1;", "const a = ;\n")).toBe("const a = 1;\n");
  });

  it("keeps blank last lines", () => {
    expect(parseQuickFix("```ts\nconst a = 1;\n```", "const a = ;\n\n")).toBe("const a = 1;\n\n");
  });

  it("fixes a line in the middle of a longer excerpt", () => {
    const excerpt = "const a = 1;\nconst b = ;\nconst c = 3;";
    expect(parseQuickFix("```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```", excerpt)).toBe(
      "const a = 1;\nconst b = 2;\nconst c = 3;",
    );
  });

  it("gives up on an empty answer or one that changes nothing", () => {
    expect(parseQuickFix("```ts\n```", "const a = ;")).toBeNull();
    expect(parseQuickFix("const a = ;", "const a = ;")).toBeNull();
  });
});

describe("accountFirst", () => {
  const status = (code: number) => Object.assign(new Error(`HTTP ${code}`), { status: code });

  it("uses the account when it answers", async () => {
    const direct = async () => async () => "key";
    await expect(accountFirst(async () => "account", direct)).resolves.toBe("account");
  });

  it("falls back to the key only when the server has no account route yet", async () => {
    const direct = async () => async () => "key";
    await expect(accountFirst(() => Promise.reject(status(404)), direct)).resolves.toBe("key");
  });

  it("never falls back when the plan's usage is spent or the session ended", async () => {
    let asked = false;
    const direct = async () => {
      asked = true;
      return async () => "key";
    };
    await expect(accountFirst(() => Promise.reject(status(429)), direct)).rejects.toMatchObject({ status: 429 });
    await expect(accountFirst(() => Promise.reject(status(401)), direct)).rejects.toMatchObject({ status: 401 });
    expect(asked).toBe(false);
  });

  it("keeps the 404 when there is no key either", async () => {
    await expect(accountFirst(() => Promise.reject(status(404)), async () => null)).rejects.toMatchObject({ status: 404 });
  });
});
