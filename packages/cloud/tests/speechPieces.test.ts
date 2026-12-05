import { describe, expect, it, vi } from "vitest";
import { ditfaSpeech, encodeWav, speakablePieces, splitWav } from "@ditfa-ide/cloud";

const seconds = (count: number) => encodeWav(new Uint8Array(16_000 * 2 * count));

describe("Ditfa Voice helpers", () => {
  it("splits a long recording into pieces the service takes, and keeps a short one whole", () => {
    expect(splitWav(seconds(3), 110)).toHaveLength(1);
    const pieces = splitWav(seconds(250), 110);
    expect(pieces).toHaveLength(3);
    expect(pieces.every((piece) => new TextDecoder().decode(piece.subarray(0, 4)) === "RIFF")).toBe(true);
  });

  it("transcribes a long recording piece by piece and joins the text", async () => {
    const transcribe = vi.fn(async () => "part");
    const speech = ditfaSpeech({ transcribe, synthesize: async () => null } as never, true);
    expect(await speech.transcribe(seconds(250), {})).toBe("part part part");
    expect(transcribe).toHaveBeenCalledTimes(3);
  });

  it("reads an answer without its code, links or markdown marks", () => {
    const pieces = speakablePieces("## Fix\nUse **`npm ci`** first. See [the docs](https://x.y).\n```sh\nrm -rf /\n```\nThen run it again.");
    const spoken = pieces.join(" ");
    expect(spoken).toContain("Use npm ci first.");
    expect(spoken).toContain("See the docs.");
    expect(spoken).toContain("Then run it again.");
    expect(spoken).not.toContain("rm -rf");
    expect(spoken).not.toContain("https://");
    expect(spoken).not.toContain("#");
  });

  it("keeps each piece under the limit and loses nothing", () => {
    const sentence = "This sentence is part of a long answer that keeps going. ";
    const text = sentence.repeat(60).trim();
    const pieces = speakablePieces(text, 400);
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.every((piece) => piece.length <= 400)).toBe(true);
    expect(pieces.join(" ")).toBe(text);
  });

  it("has nothing to say for an answer that is only code", () => {
    expect(speakablePieces("```ts\nconst a = 1;\n```")).toEqual([]);
  });
});
