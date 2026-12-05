import { describe, expect, it, vi } from "vitest";

import { DITFA_FREE_STT_URL, ditfaFreeSpeech, encodeWav, freeSttLanguage, splitWav } from "@ditfa-ide/cloud";

const seconds = (n: number) => encodeWav(new Uint8Array(16_000 * 2 * n));

describe("Ditfa Speech (free dictation)", () => {
  it("asks for Persian only when the language is Persian", () => {
    expect(freeSttLanguage("fa-IR")).toBe("fa");
    expect(freeSttLanguage("fa")).toBe("fa");
    expect(freeSttLanguage("en-US")).toBe("en");
    expect(freeSttLanguage("de")).toBe("en");
    expect(freeSttLanguage(undefined)).toBe("en");
  });

  it("keeps a short recording whole and cuts a long one into valid WAVs", () => {
    expect(splitWav(seconds(3), 110)).toHaveLength(1);
    const pieces = splitWav(seconds(250), 110);
    expect(pieces).toHaveLength(3);
    for (const piece of pieces) {
      const view = new DataView(piece.buffer);
      expect(String.fromCharCode(...piece.subarray(0, 4))).toBe("RIFF");
      expect(view.getUint32(40, true)).toBe(piece.byteLength - 44);
      expect(view.getUint32(4, true)).toBe(piece.byteLength - 8);
    }
    expect(pieces.reduce((sum, piece) => sum + piece.byteLength - 44, 0)).toBe(16_000 * 2 * 250);
  });

  it("posts the audio with its language and returns the text", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const form = init?.body as FormData;
      expect(form.get("lang")).toBe("fa");
      expect(form.get("audio")).toBeInstanceOf(Blob);
      return new Response(JSON.stringify({ text: " سلام دنیا ", seconds: 1 }), { status: 200 });
    });
    const speech = ditfaFreeSpeech(fetchImpl as unknown as typeof fetch);
    expect(speech.speaks).toBe(false);
    await expect(speech.transcribe(seconds(1), { language: "fa-IR" })).resolves.toBe("سلام دنیا");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(DITFA_FREE_STT_URL);
    await expect(speech.synthesize("hi", "nova")).resolves.toBeNull();
  });

  it("joins the pieces of a long recording and explains a busy service", async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ text: `part${(call += 1)}` }), { status: 200 }));
    const speech = ditfaFreeSpeech(fetchImpl as unknown as typeof fetch);
    await expect(speech.transcribe(seconds(150), {})).resolves.toBe("part1 part2");
    const busy = ditfaFreeSpeech((async () => new Response("", { status: 503 })) as unknown as typeof fetch);
    await expect(busy.transcribe(seconds(1), {})).rejects.toThrow(/busy/);
  });
});
