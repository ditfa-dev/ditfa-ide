import * as vscode from "vscode";
import { speakablePieces, type SpeechBackend } from "@ditfa-ide/cloud";
import type { HostMessage, WebviewMessage } from "@ditfa-ide/contract";
import type { Logger } from "@ditfa-ide/vscode/util/logger";

export interface ReadAloudDeps {
  /** What speaks: Ditfa Voice through the account, or the user's OpenAI key. */
  backend(): Promise<SpeechBackend | null>;
  /** The answer's text, by entry id. */
  text(entryId: string): string | null;
  logger: Logger;
  post(message: HostMessage): void;
}

/**
 * The speaker button under an answer: reads it aloud without its code, piece by piece. The first piece plays as
 * soon as it is ready and the next one is asked for while it plays; the panel plays them back to back. One answer
 * at a time: reading another, or the stop button, ends the one before.
 */
export class ReadAloud implements vscode.Disposable {
  private run: { entryId: string; abort: AbortController } | null = null;

  constructor(private readonly deps: ReadAloudDeps) {}

  async handle(message: WebviewMessage): Promise<void> {
    if (message.type === "stopReadAloud") this.stop();
    else if (message.type === "readAloud") await this.read(message.entryId);
  }

  stop(): void {
    this.run?.abort.abort();
    this.run = null;
  }

  dispose(): void {
    this.stop();
  }

  private async read(entryId: string): Promise<void> {
    this.stop();
    const run = { entryId, abort: new AbortController() };
    this.run = run;
    const { signal } = run.abort;
    const fail = (message: string) => {
      if (this.run !== run) return;
      this.run = null;
      this.deps.post({ type: "readAloudFailed", entryId, message });
      void vscode.window.showWarningMessage(message);
    };

    const pieces = speakablePieces(this.deps.text(entryId) ?? "");
    if (pieces.length === 0) return fail("There is nothing to read aloud in this answer: it is only code.");
    const backend = await this.deps.backend().catch(() => null);
    if (signal.aborted) return;
    if (!backend?.speaks) return fail("Sign in to Ditfa, or add an OpenAI API key in Settings → Models, to have answers read aloud.");

    const voice = vscode.workspace.getConfiguration("ditfa").get<string>("voice.voice", "nova") || "nova";
    const speak = (index: number) => backend.synthesize(pieces[index]!, voice, signal);
    let next = speak(0);
    try {
      for (let index = 0; index < pieces.length; index += 1) {
        const audio = await next;
        if (signal.aborted) return;
        if (index + 1 < pieces.length) {
          next = speak(index + 1);
          // Awaited on the next round; a failure there is reported then.
          next.catch(() => undefined);
        }
        if (!audio) continue;
        this.deps.post({ type: "readAloudAudio", entryId, data: Buffer.from(audio.bytes).toString("base64"), mime: audio.type });
      }
      if (this.run === run) {
        this.run = null;
        this.deps.post({ type: "readAloudEnd", entryId });
      }
    } catch (error) {
      if (signal.aborted) return;
      this.deps.logger.warn(`read aloud failed: ${(error as Error).message}`);
      fail(`${backend.label} could not read this answer right now. Try again in a moment.`);
    }
  }
}
