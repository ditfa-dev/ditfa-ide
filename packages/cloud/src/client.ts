import { fetchProfile, type CloudProfile } from "./account";
import { revokeSignIn } from "./auth";
import { DitfaApiError, HttpClient, type HttpOptions } from "./http";
import { streamChat, type LlmRequest, type LlmResult } from "./llm";
import { fetchConnectorIcon, fetchConnectors } from "./connectors";
import { fetchApiModels, fetchCatalog, fetchMediaModels, type CloudCatalog, type ModelType } from "./models";
import { fetchVoiceConfig, synthesize, transcribe, voiceSocketUrl, type VoiceConfig } from "./voice";

export interface DitfaCloudOptions extends HttpOptions {
  /** The current session token, or `null` when signed out. */
  getToken(): Promise<string | null>;
  /** Called once a request was refused because the session ended (revoked, expired, signed out elsewhere). */
  onSessionEnded?(): void;
}

/**
 * The signed-in editor's view of Ditfa. Every call carries the session token; a 401 ends the session locally so
 * the panel can show the sign-in screen instead of failing call after call.
 */
export class DitfaCloud {
  readonly http: HttpClient;

  constructor(private readonly options: DitfaCloudOptions) {
    this.http = new HttpClient(options);
  }

  get webUrl(): string {
    return this.http.webUrl;
  }

  profile(signal?: AbortSignal): Promise<CloudProfile> {
    return this.authed((token) => fetchProfile(this.http, token, signal));
  }

  catalog(signal?: AbortSignal): Promise<CloudCatalog> {
    return this.authed((token) => fetchCatalog(this.http, token, signal));
  }

  /** The models the editor's key can call, with capabilities and whether the plan includes each. */
  apiModels(signal?: AbortSignal) {
    return this.authed((token) => fetchApiModels(this.http, token, signal));
  }

  /** The account's connectors (connected first, then the catalog), which the agent reaches through Ditfa tools. */
  connectors(signal?: AbortSignal) {
    return this.authed((token) => fetchConnectors(this.http, token, signal));
  }

  /** A connector's logo inlined as a `data:` URI, or null. The route is public: no token is sent. */
  connectorIcon(iconUrl: string, signal?: AbortSignal): Promise<string | null> {
    return fetchConnectorIcon(this.http, iconUrl, signal);
  }

  mediaModels(type: Exclude<ModelType, "chat">, signal?: AbortSignal) {
    return this.authed((token) => fetchMediaModels(this.http, token, type, signal));
  }

  voiceConfig(signal?: AbortSignal): Promise<VoiceConfig> {
    return this.authed((token) => fetchVoiceConfig(this.http, token, signal));
  }

  transcribe(audio: Uint8Array, options: { mimeType?: string; language?: string; signal?: AbortSignal } = {}) {
    return this.authed((token) => transcribe(this.http, token, audio, options));
  }

  synthesize(text: string, voice: string, signal?: AbortSignal) {
    return this.authed((token) => synthesize(this.http, token, text, voice, signal));
  }

  voiceSocketUrl(socketPath?: string | null): string {
    return voiceSocketUrl(this.http.webUrl, socketPath ?? undefined);
  }

  /**
   * One short model call of the editor's own (Fix with Ditfa), signed with the session rather than an API key, so
   * every signed-in account has it: the server answers with a model the plan includes and charges the account's
   * usage (`/api/ide/assist`). `model` is the one the chat uses; the server falls back when the plan lacks it.
   */
  assist(
    model: string,
    request: LlmRequest,
    signal: AbortSignal,
    onDelta: (text: string) => void = () => undefined,
  ): Promise<LlmResult> {
    return this.authed((token) =>
      streamChat(
        { kind: "openai-compatible", baseUrl: this.http.url("/api/ide/assist"), apiKey: token, model },
        request,
        signal,
        onDelta,
        this.options.fetch,
      ),
    );
  }

  /** The token for a caller that must pass it on itself (the voice socket's `hello`). */
  async token(): Promise<string> {
    const token = await this.options.getToken();
    if (!token) throw new DitfaApiError(401, "SIGNED_OUT", "Sign in to Ditfa first.");
    return token;
  }

  /** Revokes this editor's keys and ends the session; a session that is already gone is not an error. */
  async signOut(keyIds: string[]): Promise<void> {
    const token = await this.options.getToken();
    if (!token) return;
    try {
      await revokeSignIn(this.http, token, keyIds);
    } catch (error) {
      if (!(error instanceof DitfaApiError && error.unauthorized)) throw error;
    }
  }

  private async authed<T>(call: (token: string) => Promise<T>): Promise<T> {
    const token = await this.token();
    try {
      return await call(token);
    } catch (error) {
      if (error instanceof DitfaApiError && error.unauthorized) this.options.onSessionEnded?.();
      throw error;
    }
  }
}
