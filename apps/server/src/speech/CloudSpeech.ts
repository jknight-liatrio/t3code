import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  CloudSpeechSlug,
  CloudSpeechSynthesisError,
  type CloudSpeechConnection,
  type CloudSpeechCredentialProvider,
  type CloudSpeechSynthesisProvider,
  type CloudSpeechSynthesisRequest,
  type CloudSpeechVoice,
  DEFAULT_OPENAI_SPEECH_MODEL,
  LIVE_VOICE_MODEL,
  LiveVoiceError,
  type LiveVoiceProvider,
  type LiveVoiceSession,
  type LiveVoiceSessionRequest,
  SettingsSecretValue,
  isSecretReference,
  type SecretReference,
  type ServerSettingsError,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  EnvironmentSpeechTranscriptionResult,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import { LIVE_VOICE_INSTRUCTIONS } from "./liveVoiceInstructions.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "./SpeechService.ts";

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
};
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const OPENAI_SPEECH_URL = "https://api.openai.com/v1/audio/speech";
const OPENAI_LIVE_URL = "https://api.openai.com/v1/live/sessions";
const azureOpenAiLiveUrl = (endpoint: string) => `https://${endpoint}/openai/v1/live/sessions`;
const LiveSessionCreated = Schema.Struct({
  session: Schema.Struct({ id: Schema.String }),
  transport: Schema.Struct({ sdp: Schema.String }),
});
// The endpoint schema admits only Azure's own resource domains, so the key cannot go elsewhere.
const AZURE_OPENAI_API_VERSION = "2025-03-01-preview";
const azureOpenAiSpeechUrl = (endpoint: string, deployment: string) =>
  `https://${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/audio/speech?api-version=${AZURE_OPENAI_API_VERSION}`;
// The region schema admits only a bare region name, so this cannot name another host.
const azureSpeechUrl = (region: string, path: string) =>
  `https://${region}.tts.speech.microsoft.com/cognitiveservices/${path}`;
const AZURE_KEY_HEADER = "Ocp-Apim-Subscription-Key";
const AzureVoices = Schema.Array(
  Schema.Struct({
    ShortName: Schema.String,
    DisplayName: Schema.optionalKey(Schema.String),
    Locale: Schema.optionalKey(Schema.String),
  }),
);
const isSlug = Schema.is(CloudSpeechSlug);
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});

function wave(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (at: number, value: string) =>
    new Uint8Array(buffer, at, 4).set(new TextEncoder().encode(value));
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - 44, true);
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

function audioBody(
  provider: "openai" | "xai",
  audio: ArrayBuffer,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  )) {
    if (provider === "openai" && /[<>\r\n]/.test(term)) continue;
    form.append(provider === "openai" ? "keywords[]" : "keyterm", term);
  }
  if (provider === "xai") {
    if (language !== "auto") form.set("format", "true");
    form.set(
      "filler_words",
      String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
    );
    if (!options.speechSilenceFiltering) form.set("vad_threshold", "0");
  }
  // xAI ignores options that follow the file part.
  form.set("file", new Blob([audio], { type: "audio/wav" }), "dictation.wav");
  return HttpClientRequest.bodyFormData(form);
}

function openRouterBody(model: string, audio: ArrayBuffer, language: string) {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: { data: Buffer.from(audio).toString("base64"), format: "wav" },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

const XML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/** One voice reading plain text. The voice is a slug, so only the text needs escaping. */
function azureSsml(voice: string, text: string) {
  const locale = /^[a-z]{2,3}-[a-z\d]+/i.exec(voice)?.[0] ?? "en-US";
  const escaped = text
    // XML 1.0 cannot carry these control characters, even escaped.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, " ")
    .replace(/[&<>"']/g, (character) => XML_ENTITIES[character]!);
  return `<speak version="1.0" xml:lang="${locale}"><voice name="${voice}">${escaped}</voice></speak>`;
}

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly configured: Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
    /** OpenRouter's public transcription catalog, cached briefly on this server. */
    readonly models: Effect.Effect<ReadonlyArray<CloudSpeechModel>, CloudSpeechError>;
    readonly setKey: (
      provider: CloudSpeechCredentialProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly transcribe: (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string | undefined,
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
    /**
     * Starts a live voice session for the browser's WebRTC offer and returns the provider's
     * answer. Only this handshake passes through here; the audio itself does not.
     */
    readonly createLiveSession: (
      provider: LiveVoiceProvider,
      request: LiveVoiceSessionRequest,
    ) => Effect.Effect<LiveVoiceSession, LiveVoiceError | ServerSettingsError>;
    /** Saves where a read-aloud provider is reached; fields left out keep their value. */
    readonly setConnection: (
      connection: CloudSpeechConnection,
    ) => Effect.Effect<void, ServerSettingsError>;
    /** The Azure voices the saved key and region can use. */
    readonly voices: Effect.Effect<
      ReadonlyArray<CloudSpeechVoice>,
      CloudSpeechSynthesisError | ServerSettingsError
    >;
    /** MP3 audio of `request.text` read by the chosen voice. */
    readonly synthesize: (
      provider: CloudSpeechSynthesisProvider,
      request: CloudSpeechSynthesisRequest,
    ) => Effect.Effect<Uint8Array, CloudSpeechSynthesisError | ServerSettingsError>;
  }
>()("t3/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const configured = credentials.pipe(
      Effect.map(({ openai, xai, openrouter, azure, azureOpenAi }) => ({
        openai: Boolean(openai),
        xai: Boolean(xai),
        openrouter: Boolean(openrouter),
        azure: Boolean(azure),
        azureOpenAi: Boolean(azureOpenAi),
      })),
    );
    const readKey = Effect.fnUntraced(function* <E>(
      source: SettingsSecretValue,
      unreadable: () => E,
    ) {
      // A vault that locked since the last request must not authorize a new upload.
      if (isSecretReference(source)) yield* resolver.invalidate([source]);
      const key = yield* requireSettingsSecret(resolver, source).pipe(Effect.mapError(unreadable));
      return isApiKey(key) ? key : yield* Effect.fail(unreadable());
    });
    /** A catalog fetch or vault lookup may have outlived the credential it started with. */
    const credentialChange = (
      provider: CloudSpeechCredentialProvider,
      source: SettingsSecretValue,
    ) =>
      credentials.pipe(
        Effect.map((all) => {
          const current = all[provider];
          if (!current) return "missing-key" as const;
          return sameCredential(source, current) ? null : ("key-changed" as const);
        }),
      );
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        );
    const fetchCatalog = Effect.fn("CloudSpeech.catalog")(function* () {
      const unavailable = () =>
        new CloudSpeechError({ provider: "openrouter", reason: "unavailable" });
      const response = yield* execute(HttpClientRequest.get(OPENROUTER_CATALOG_URL)).pipe(
        Effect.mapError(unavailable),
      );
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      const { data } = yield* HttpClientResponse.schemaBodyJson(OpenRouterCatalog)(response).pipe(
        Effect.mapError(unavailable),
      );
      return data.flatMap(({ id, name }) =>
        isModelId(id) ? [{ id, name: name?.trim() || id }] : [],
      );
    });
    // The catalog is public, so the cache holds no credential or consent state.
    const models = yield* Effect.cachedWithTTL(
      fetchCatalog().pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(new CloudSpeechError({ provider: "openrouter", reason: "unavailable" })),
        }),
      ),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const setKey = Effect.fn("CloudSpeech.setKey")(function* (
      provider: CloudSpeechCredentialProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) {
      yield* settings.updateSettings({
        cloudSpeechCredentials: {
          [provider]: Redacted.isRedacted(key) ? Redacted.value(key) : (key ?? ""),
        },
      });
    });
    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        const source = (yield* credentials)[provider];
        if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
        if (provider === "openrouter" && (!model || !isModelId(model)))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const samples = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const key = yield* readKey(
          source,
          () => new CloudSpeechError({ provider, reason: "unreadable-key" }),
        );
        const audio = wave(samples);
        const request = HttpClientRequest.post(endpoints[provider].url).pipe(
          HttpClientRequest.bearerToken(Redacted.make(key)),
          provider === "openrouter"
            ? openRouterBody(model!, audio, language)
            : audioBody(provider, audio, language, options),
        );
        const unavailable = () => new CloudSpeechError({ provider, reason: "unavailable" });
        const changed = yield* credentialChange(provider, source);
        if (changed) return yield* new CloudSpeechError({ provider, reason: changed });
        const response = yield* execute(request).pipe(Effect.mapError(unavailable));
        if (response.status < 200 || response.status >= 300)
          return yield* new CloudSpeechError({
            provider,
            reason:
              response.status === 429
                ? "rate-limit"
                : [401, 402, 403].includes(response.status)
                  ? "rejected-key"
                  : response.status === 404 && provider === "openrouter"
                    ? "model-unavailable"
                    : "unavailable",
          });
        const { text } = yield* HttpClientResponse.schemaBodyJson(
          EnvironmentSpeechTranscriptionResult,
        )(response).pipe(Effect.mapError(unavailable));
        const corrected = applySpeechAliases(text, options.speechCustomWords);
        return (
          options.speechRemoveFillerWords
            ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
            : corrected
        ).trim();
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    const setConnection = Effect.fn("CloudSpeech.setConnection")(function* ({
      region,
      endpoint,
      deployment,
      liveDeployment,
    }: CloudSpeechConnection) {
      yield* settings.updateSettings({
        ...(liveDeployment === undefined
          ? {}
          : { cloudSpeechAzureOpenAiLiveDeployment: liveDeployment }),
        ...(region === undefined ? {} : { cloudSpeechAzureRegion: region }),
        ...(endpoint === undefined ? {} : { cloudSpeechAzureOpenAiEndpoint: endpoint }),
        ...(deployment === undefined ? {} : { cloudSpeechAzureOpenAiDeployment: deployment }),
      });
    });
    const azureAccess = Effect.fnUntraced(function* () {
      const fail = (reason: CloudSpeechSynthesisError["reason"]) =>
        new CloudSpeechSynthesisError({ provider: "azure", reason });
      const { cloudSpeechCredentials, cloudSpeechAzureRegion: region } =
        yield* settings.getSettings;
      const source = cloudSpeechCredentials.azure;
      if (!source) return yield* fail("missing-key");
      if (!region) return yield* fail("missing-region");
      return { source, region, key: yield* readKey(source, () => fail("unreadable-key")) };
    });
    const synthesisFailure = (provider: CloudSpeechSynthesisProvider, status: number) =>
      new CloudSpeechSynthesisError({
        provider,
        reason:
          status === 429
            ? "rate-limit"
            : [401, 402, 403].includes(status)
              ? "rejected-key"
              : // The voice and model are the only parts of the request a provider can reject.
                status === 400 || status === 404
                ? "voice-unavailable"
                : "unavailable",
      });
    const synthesisTimeout = <A, E, R>(
      provider: CloudSpeechSynthesisProvider,
      effect: Effect.Effect<A, E, R>,
    ) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: "1 minute",
          orElse: () =>
            Effect.fail(new CloudSpeechSynthesisError({ provider, reason: "unavailable" })),
        }),
      );
    const voices = Effect.gen(function* () {
      const unavailable = () =>
        new CloudSpeechSynthesisError({ provider: "azure", reason: "unavailable" });
      const { region, key } = yield* azureAccess();
      const response = yield* execute(
        HttpClientRequest.get(azureSpeechUrl(region, "voices/list")).pipe(
          HttpClientRequest.setHeader(AZURE_KEY_HEADER, key),
        ),
      ).pipe(Effect.mapError(unavailable));
      if (response.status < 200 || response.status >= 300)
        return yield* synthesisFailure("azure", response.status);
      const listed = yield* HttpClientResponse.schemaBodyJson(AzureVoices)(response).pipe(
        Effect.mapError(unavailable),
      );
      return listed.flatMap(({ ShortName, DisplayName, Locale }) =>
        isSlug(ShortName)
          ? [{ id: ShortName, name: DisplayName?.trim() || ShortName, locale: Locale ?? "" }]
          : [],
      );
    }).pipe((effect) => synthesisTimeout("azure", effect), Effect.withSpan("CloudSpeech.voices"));
    const synthesize = Effect.fn("CloudSpeech.synthesize")(
      function* (provider: CloudSpeechSynthesisProvider, request: CloudSpeechSynthesisRequest) {
        const fail = (reason: CloudSpeechSynthesisError["reason"]) =>
          new CloudSpeechSynthesisError({ provider, reason });
        let source: SettingsSecretValue;
        let upstream: HttpClientRequest.HttpClientRequest;
        if (provider === "azure") {
          const azure = yield* azureAccess();
          source = azure.source;
          upstream = HttpClientRequest.post(azureSpeechUrl(azure.region, "v1")).pipe(
            HttpClientRequest.setHeaders({
              [AZURE_KEY_HEADER]: azure.key,
              "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
              "User-Agent": "t3code",
            }),
            HttpClientRequest.bodyText(
              azureSsml(request.voice, request.text),
              "application/ssml+xml",
            ),
          );
        } else if (provider === "openai") {
          const saved = (yield* credentials).openai;
          if (!saved) return yield* fail("missing-key");
          source = saved;
          const key = yield* readKey(source, () => fail("unreadable-key"));
          upstream = HttpClientRequest.post(OPENAI_SPEECH_URL).pipe(
            HttpClientRequest.bearerToken(Redacted.make(key)),
            HttpClientRequest.bodyJsonUnsafe({
              model: request.model ?? DEFAULT_OPENAI_SPEECH_MODEL,
              input: request.text,
              voice: request.voice,
              response_format: "mp3",
            }),
          );
        } else {
          const {
            cloudSpeechCredentials,
            cloudSpeechAzureOpenAiEndpoint: endpoint,
            cloudSpeechAzureOpenAiDeployment: deployment,
          } = yield* settings.getSettings;
          const saved = cloudSpeechCredentials.azureOpenAi;
          if (!saved) return yield* fail("missing-key");
          if (!endpoint) return yield* fail("missing-endpoint");
          if (!deployment) return yield* fail("missing-deployment");
          source = saved;
          const key = yield* readKey(source, () => fail("unreadable-key"));
          upstream = HttpClientRequest.post(azureOpenAiSpeechUrl(endpoint, deployment)).pipe(
            HttpClientRequest.setHeader("api-key", key),
            HttpClientRequest.bodyJsonUnsafe({
              model: deployment,
              input: request.text,
              voice: request.voice,
              response_format: "mp3",
            }),
          );
        }
        const changed = yield* credentialChange(provider, source);
        if (changed) return yield* fail(changed);
        const response = yield* execute(upstream).pipe(Effect.mapError(() => fail("unavailable")));
        if (response.status < 200 || response.status >= 300)
          return yield* synthesisFailure(provider, response.status);
        return new Uint8Array(
          yield* response.arrayBuffer.pipe(Effect.mapError(() => fail("unavailable"))),
        );
      },
      (effect, provider) => synthesisTimeout(provider, effect),
    );
    const createLiveSession = Effect.fn("CloudSpeech.createLiveSession")(
      function* (provider: LiveVoiceProvider, request: LiveVoiceSessionRequest) {
        const fail = (reason: LiveVoiceError["reason"]) => new LiveVoiceError({ provider, reason });
        const {
          cloudSpeechCredentials,
          cloudSpeechAzureOpenAiEndpoint: endpoint,
          cloudSpeechAzureOpenAiLiveDeployment: deployment,
        } = yield* settings.getSettings;
        const source = cloudSpeechCredentials[provider];
        if (!source) return yield* fail("missing-key");
        const azure = provider === "azureOpenAi";
        if (azure && !endpoint) return yield* fail("missing-endpoint");
        if (azure && !deployment) return yield* fail("missing-deployment");
        const key = yield* readKey(source, () => fail("unreadable-key"));
        const upstream = HttpClientRequest.post(
          azure ? azureOpenAiLiveUrl(endpoint) : OPENAI_LIVE_URL,
        ).pipe(
          azure
            ? HttpClientRequest.setHeader("api-key", key)
            : HttpClientRequest.bearerToken(Redacted.make(key)),
          HttpClientRequest.bodyJsonUnsafe({
            session: {
              // An Azure deployment is addressed by the name it was given, not the model's.
              model: azure ? deployment : LIVE_VOICE_MODEL,
              instructions: LIVE_VOICE_INSTRUCTIONS,
              // Delegated work comes back to T3 Code, which hands it to the thread's agent.
              delegation: { type: "client" },
              audio: { output: { voice: request.voice } },
            },
            transport: { type: "webrtc", sdp: request.sdp },
          }),
        );
        const changed = yield* credentialChange(provider, source);
        if (changed) return yield* fail(changed);
        const response = yield* execute(upstream).pipe(Effect.mapError(() => fail("unavailable")));
        if (response.status < 200 || response.status >= 300)
          return yield* fail(
            response.status === 429
              ? "rate-limit"
              : [401, 402, 403].includes(response.status)
                ? "rejected-key"
                : response.status === 404
                  ? "model-unavailable"
                  : "unavailable",
          );
        const created = yield* HttpClientResponse.schemaBodyJson(LiveSessionCreated)(response).pipe(
          Effect.mapError(() => fail("unavailable")),
        );
        return { sessionId: created.session.id, sdp: created.transport.sdp };
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(new LiveVoiceError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    return CloudSpeech.of({
      createLiveSession,
      configured,
      models,
      setKey,
      transcribe,
      setConnection,
      voices,
      synthesize,
    });
  }),
);
