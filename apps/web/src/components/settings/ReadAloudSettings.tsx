import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getCloudSpeechKeys,
  getCloudSpeechVoices,
  setCloudSpeechConnection,
  setCloudSpeechKey,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CLOUD_SPEECH_SYNTHESIS_NAMES,
  CloudSpeechApiKey,
  CloudSpeechAzureOpenAiDeployment,
  CloudSpeechAzureOpenAiEndpoint,
  CloudSpeechAzureRegion,
  DEFAULT_AZURE_SPEECH_VOICE,
  DEFAULT_OPENAI_SPEECH_MODEL,
  DEFAULT_OPENAI_SPEECH_VOICE,
  LIVE_VOICES,
  LiveVoiceProvider,
  OPENAI_SPEECH_MODELS,
  OPENAI_SPEECH_VOICES,
  type ServerSettings,
  type CloudSpeechSynthesisProvider,
  type CloudSpeechVoice,
  type EnvironmentId,
  type ReadAloudVoice,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { HttpClient } from "effect/http";
import { Atom, AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { SquareIcon, Volume2Icon } from "lucide-react";
import { useId, useState } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { speakInCloud } from "../../speech/readAloud/cloudEngine";
import { speakOnDevice, useDeviceVoices } from "../../speech/readAloud/deviceEngine";
import {
  startReadAloud,
  stopReadAloud,
  useReadAloudStore,
} from "../../speech/readAloud/readAloudStore";
import {
  inEnvironmentSpeechRuntime,
  runEnvironmentSpeech,
} from "../../speech/runEnvironmentSpeech";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  useComboboxFilter,
} from "../ui/combobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const PREVIEW_THREAD_KEY = "settings:read-aloud-preview";
const DEVICE = "device";
const SYSTEM_VOICE = "system";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isRegion = Schema.is(CloudSpeechAzureRegion);
const isEndpoint = Schema.is(CloudSpeechAzureOpenAiEndpoint);
const isDeployment = Schema.is(CloudSpeechAzureOpenAiDeployment);

/** The host of a pasted endpoint, since the Azure portal shows it as a full URL. */
function endpointHost(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "");
}

/** Whether the environment knows where to reach the provider, apart from its key. */
function connectionSaved(
  provider: CloudSpeechSynthesisProvider,
  settings: ServerSettings | undefined,
) {
  // OpenAI's own API has one address, so its key is all it needs.
  if (provider === "openai") return true;
  return provider === "azure"
    ? Boolean(settings?.cloudSpeechAzureRegion)
    : Boolean(
        settings?.cloudSpeechAzureOpenAiEndpoint && settings.cloudSpeechAzureOpenAiDeployment,
      );
}
type Engine = typeof DEVICE | CloudSpeechSynthesisProvider;

// Per mount, not an Atom.family: keys and voices must be read fresh each time the section opens.
function useCloudRead<A, E>(
  prepared: PreparedConnection | null,
  read: (prepared: PreparedConnection) => Effect.Effect<A, E, HttpClient.HttpClient>,
) {
  const make = (connection: PreparedConnection | null) => ({
    prepared: connection,
    atom: Atom.make(
      connection ? inEnvironmentSpeechRuntime(read(connection)) : Effect.succeed(null),
    ),
  });
  const [current, setCurrent] = useState(() => make(prepared));
  if (current.prepared !== prepared) setCurrent(make(prepared));
  return [useAtomValue(current.atom), useAtomRefresh(current.atom)] as const;
}

function defaultVoice(engine: Engine): ReadAloudVoice {
  if (engine === "openai")
    return {
      kind: "cloud",
      provider: "openai",
      model: DEFAULT_OPENAI_SPEECH_MODEL,
      voice: DEFAULT_OPENAI_SPEECH_VOICE,
    };
  if (engine === "azureOpenAi")
    return { kind: "cloud", provider: "azureOpenAi", voice: DEFAULT_OPENAI_SPEECH_VOICE };
  if (engine === "azure")
    return { kind: "cloud", provider: "azure", voice: DEFAULT_AZURE_SPEECH_VOICE };
  return { kind: "device", voiceURI: "" };
}

function AzureVoicePicker({
  voices,
  value,
  onChange,
}: {
  voices: ReadonlyArray<CloudSpeechVoice>;
  value: string;
  onChange: (voice: string) => void;
}) {
  const gt = useGT();
  const { contains } = useComboboxFilter();
  return (
    <Combobox
      items={voices}
      itemToStringLabel={(voice: CloudSpeechVoice) => voice.name}
      itemToStringValue={(voice: CloudSpeechVoice) => voice.id}
      filter={(voice: CloudSpeechVoice, query) =>
        contains(voice.name, query) || contains(voice.id, query) || contains(voice.locale, query)
      }
      value={voices.find((voice) => voice.id === value) ?? null}
      onValueChange={(voice) => {
        if (voice) onChange(voice.id);
      }}
      autoHighlight
    >
      <ComboboxInput
        aria-label={gt`Azure voice`}
        placeholder={gt`Search voices by name or language`}
        size="sm"
      />
      <ComboboxPopup>
        <ComboboxEmpty>
          <T>No voice matches.</T>
        </ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-64">
          {(voice: CloudSpeechVoice) => (
            <ComboboxItem key={voice.id} value={voice}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{voice.name}</span>
                <span className="truncate text-xs text-muted-foreground">{voice.id}</span>
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function CloudReadAloudKeyDialog({
  environment,
  provider,
  saved,
  onSaved,
  close,
}: {
  environment: Pick<EnvironmentPresentation, "environmentId" | "label" | "serverConfig">;
  provider: CloudSpeechSynthesisProvider;
  saved: boolean;
  onSaved: () => void;
  close: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const keyId = useId();
  const regionId = useId();
  const endpointId = useId();
  const deploymentId = useId();
  const name = CLOUD_SPEECH_SYNTHESIS_NAMES[provider];
  const prepared = Option.getOrNull(usePreparedConnection(environment.environmentId));
  const settings = environment.serverConfig?.settings;
  const savedRegion = settings?.cloudSpeechAzureRegion ?? "";
  const savedEndpoint = settings?.cloudSpeechAzureOpenAiEndpoint ?? "";
  const savedDeployment = settings?.cloudSpeechAzureOpenAiDeployment ?? "";
  const savedLiveDeployment = settings?.cloudSpeechAzureOpenAiLiveDeployment ?? "";
  const [key, setKey] = useState("");
  const [region, setRegion] = useState(savedRegion);
  const [endpoint, setEndpoint] = useState(savedEndpoint);
  const [deployment, setDeployment] = useState(savedDeployment);
  const [liveDeployment, setLiveDeployment] = useState(savedLiveDeployment);
  const liveDeploymentId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const draftKey = key.trim();
  const draftRegion = region.trim().toLowerCase();
  const draftEndpoint = endpointHost(endpoint);
  const draftDeployment = deployment.trim();
  const draftLiveDeployment = liveDeployment.trim();
  const keyValid = draftKey === "" ? saved : isApiKey(draftKey);
  const regionValid = draftRegion !== "" && isRegion(draftRegion);
  const endpointValid = draftEndpoint !== "" && isEndpoint(draftEndpoint);
  // Either deployment can be left out: one reads replies aloud, the other holds conversations.
  const deploymentValid =
    isDeployment(draftDeployment) &&
    isDeployment(draftLiveDeployment) &&
    (draftDeployment !== "" || draftLiveDeployment !== "");
  const connection =
    provider === "azure"
      ? { region: draftRegion }
      : provider === "azureOpenAi"
        ? {
            endpoint: draftEndpoint,
            deployment: draftDeployment,
            liveDeployment: draftLiveDeployment,
          }
        : {};
  const connectionValid =
    provider === "openai" ||
    (provider === "azure" ? regionValid : endpointValid && deploymentValid);
  const connectionChanged =
    provider !== "openai" &&
    (provider === "azure"
      ? draftRegion !== savedRegion
      : draftEndpoint !== savedEndpoint ||
        draftDeployment !== savedDeployment ||
        draftLiveDeployment !== savedLiveDeployment);
  const canSubmit =
    prepared !== null &&
    keyValid &&
    connectionValid &&
    (draftKey !== "" || connectionChanged) &&
    !busy;

  const run = async (work: (connection: PreparedConnection) => Promise<unknown>) => {
    if (!prepared || busy) return;
    setError("");
    setBusy(true);
    try {
      await work(prepared);
      onSaved();
      close();
    } catch {
      setError(gt`Couldn’t save this change. Check your connection and try again.`);
    }
    setBusy(false);
  };
  const submit = () =>
    canSubmit &&
    void run(async (target) => {
      // The connection first: a key is only ever sent to the place saved beside it.
      if (connectionChanged)
        await runEnvironmentSpeech(setCloudSpeechConnection(target, connection));
      if (draftKey) await runEnvironmentSpeech(setCloudSpeechKey(target, provider, draftKey));
    });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{gt`${{ name }} voices`}</DialogTitle>
          <DialogDescription>
            {gt`Responses you read aloud are sent to ${{ name }} through ${{ environment: environment.label }}. Anyone who can use ${{ environment: environment.label }} can bill this key.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Label htmlFor={keyId}>{gt`API key`}</Label>
            <SecretInput
              id={keyId}
              name="key"
              autoFocus
              placeholder={gt`Enter API key`}
              value={key}
              configured={saved}
              disabled={busy}
              maxLength={4096}
              onChange={(event) => setKey(event.target.value)}
            />
            {provider === "azure" ? (
              <>
                <Label htmlFor={regionId}>{gt`Speech resource region`}</Label>
                <Input
                  id={regionId}
                  name="region"
                  placeholder="eastus"
                  value={region}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={40}
                  onChange={(event) => setRegion(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {draftRegion && !regionValid
                    ? gt`Enter the region name only, such as eastus.`
                    : gt`The region of your Azure Speech resource, as the Azure portal shows it.`}
                </p>
              </>
            ) : provider === "openai" ? (
              saved ? (
                <p className="text-sm text-muted-foreground">
                  <T>Dictation with OpenAI uses the same key.</T>
                </p>
              ) : null
            ) : (
              <>
                <Label htmlFor={endpointId}>{gt`Resource endpoint`}</Label>
                <Input
                  id={endpointId}
                  name="endpoint"
                  placeholder="my-resource.openai.azure.com"
                  value={endpoint}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={200}
                  onChange={(event) => setEndpoint(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {draftEndpoint && !endpointValid
                    ? gt`Enter your Azure OpenAI resource's endpoint, such as my-resource.openai.azure.com.`
                    : gt`The endpoint of your Azure OpenAI resource, as the Azure portal shows it.`}
                </p>
                <Label htmlFor={deploymentId}>{gt`Speech deployment name`}</Label>
                <Input
                  id={deploymentId}
                  name="deployment"
                  placeholder="gpt-4o-mini-tts"
                  value={deployment}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={64}
                  onChange={(event) => setDeployment(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {draftDeployment && !isDeployment(draftDeployment)
                    ? gt`Enter the deployment's name, using letters, numbers, dots, dashes or underscores.`
                    : gt`The name you gave a text-to-speech model deployment on that resource.`}
                </p>
                <Label htmlFor={liveDeploymentId}>{gt`Live deployment name`}</Label>
                <Input
                  id={liveDeploymentId}
                  name="liveDeployment"
                  placeholder="gpt-live-1"
                  value={liveDeployment}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={64}
                  onChange={(event) => setLiveDeployment(event.target.value)}
                />
                <p className="text-sm text-muted-foreground">
                  {draftLiveDeployment && !isDeployment(draftLiveDeployment)
                    ? gt`Enter the deployment's name, using letters, numbers, dots, dashes or underscores.`
                    : gt`The name you gave a gpt-live-1 deployment, for voice conversations. Leave empty if you have none.`}
                </p>
              </>
            )}
          </form>
        </DialogPanel>
        {error && (
          <p className="px-6 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          {saved && (
            <div className="sm:mr-auto">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy || prepared === null}
                onClick={() =>
                  void run((connection) =>
                    runEnvironmentSpeech(setCloudSpeechKey(connection, provider, null)),
                  )
                }
              >
                <T>Remove key</T>
              </Button>
            </div>
          )}
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} size="sm" disabled={!canSubmit}>
            {gt({ context: "verb" })`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ReadAloudSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const autoRead = useClientSettings((settings) => settings.readAloudAutoRead);
  const voice = useClientSettings((settings) => settings.readAloudVoice);
  const interruptByTalking = useClientSettings((settings) => settings.voiceConversationInterrupt);
  const approveByVoice = useClientSettings((settings) => settings.voiceConversationApprove);
  const deviceVoices = useDeviceVoices();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const cloudEnvironments = environments.filter(
    (candidate) => candidate.serverConfig?.cloudSpeechSynthesis === true,
  );
  const [chosenEnvironmentId, setChosenEnvironmentId] = useState<EnvironmentId | null>(null);
  const environment =
    cloudEnvironments.find((candidate) => candidate.environmentId === chosenEnvironmentId) ??
    cloudEnvironments.find((candidate) => candidate.environmentId === primaryEnvironmentId) ??
    cloudEnvironments[0] ??
    null;
  const environmentId = environment?.environmentId ?? null;
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canUse = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const engine: Engine = voice.kind === "cloud" ? voice.provider : DEVICE;
  const cloud = voice.kind === "cloud";
  const live = useClientSettings((settings) => settings.voiceConversationLive);
  const liveChoice = useClientSettings((settings) => settings.voiceConversationLiveVoice);
  const liveAvailable = environment?.serverConfig?.liveVoiceSessions === true;
  const [keys, refreshKeys] = useCloudRead(
    (cloud || live) && canUse ? prepared : null,
    getCloudSpeechKeys,
  );
  const liveHasKey = AsyncResult.isSuccess(keys)
    ? keys.value?.[liveChoice.provider] === true
    : undefined;
  const liveSettings = environment?.serverConfig?.settings;
  const liveConnected =
    liveChoice.provider === "openai" ||
    Boolean(
      liveSettings?.cloudSpeechAzureOpenAiEndpoint &&
      liveSettings.cloudSpeechAzureOpenAiLiveDeployment,
    );
  const liveProviderName = CLOUD_SPEECH_SYNTHESIS_NAMES[liveChoice.provider];
  const hasKey =
    voice.kind === "cloud" && AsyncResult.isSuccess(keys)
      ? keys.value?.[voice.provider] === true
      : undefined;
  const connected =
    voice.kind === "cloud" && connectionSaved(voice.provider, environment?.serverConfig?.settings);
  const azureReady = engine === "azure" && hasKey === true && connected;
  const [azureVoices, refreshAzureVoices] = useCloudRead(
    azureReady && canUse ? prepared : null,
    getCloudSpeechVoices,
  );
  const [managing, setManaging] = useState<CloudSpeechSynthesisProvider | null>(null);
  const previewing = useReadAloudStore(
    (state) => state.threadKey === PREVIEW_THREAD_KEY && state.status !== "idle",
  );
  const setVoice = (next: ReadAloudVoice) => {
    if (previewing) stopReadAloud();
    void updateClientSettings({ readAloudVoice: next });
  };
  const canPreview =
    voice.kind === "device" || (hasKey === true && environmentId !== null && connected);
  const preview = () => {
    if (previewing) return stopReadAloud();
    startReadAloud(
      {
        threadKey: PREVIEW_THREAD_KEY,
        messageId: "preview",
        markdown: gt`This is how your responses will sound when T3 Code reads them aloud.`,
      },
      {
        engine:
          voice.kind === "cloud"
            ? speakInCloud(voice, environmentId ?? undefined)
            : speakOnDevice(voice.voiceURI),
      },
    );
  };
  const engineLabels: Record<Engine, string> = {
    device: gt`This device`,
    ...CLOUD_SPEECH_SYNTHESIS_NAMES,
  };
  const engines: Engine[] = [
    DEVICE,
    ...(environment ? (["openai", "azureOpenAi", "azure"] as const) : []),
  ];
  const selectedDeviceVoice =
    voice.kind === "device"
      ? deviceVoices.find((candidate) => candidate.voiceURI === voice.voiceURI)
      : undefined;
  const providerName = voice.kind === "cloud" ? CLOUD_SPEECH_SYNTHESIS_NAMES[voice.provider] : "";

  return (
    <SettingsSection id="voice-read-aloud" title={gt`Read aloud`}>
      <SettingsRow
        {...setting("read-aloud-auto")}
        title={gt`Read responses automatically`}
        description={gt`Reads each response aloud when the agent finishes, in the thread you have open.`}
        control={
          <Switch
            aria-label={gt`Read responses automatically`}
            checked={autoRead}
            onCheckedChange={(checked) => void updateClientSettings({ readAloudAutoRead: checked })}
          />
        }
      />
      <SettingsRow
        {...setting("read-aloud-voice")}
        title={gt`Voice`}
        description={
          voice.kind === "cloud"
            ? gt`Each response you read aloud is sent to ${{ provider: providerName }} by the environment the thread runs on.`
            : gt`Uses a voice installed on this device. Nothing leaves it.`
        }
        control={
          <Select
            value={engine}
            onValueChange={(value) => {
              if (value && value !== engine) setVoice(defaultVoice(value as Engine));
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Read aloud voice source`}>
              <SelectValue>{engineLabels[engine]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {engines.map((value) => (
                <SelectItem key={value} value={value}>
                  {engineLabels[value]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      >
        <div className="mt-3 flex flex-wrap items-center gap-2 pb-2">
          {voice.kind === "device" ? (
            deviceVoices.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>No voices are installed on this device.</T>
              </p>
            ) : (
              <div className="w-72">
                <Select
                  value={selectedDeviceVoice ? voice.voiceURI : SYSTEM_VOICE}
                  onValueChange={(value) => {
                    if (value)
                      setVoice({ kind: "device", voiceURI: value === SYSTEM_VOICE ? "" : value });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Device voice`}>
                    <SelectValue>
                      {selectedDeviceVoice ? selectedDeviceVoice.name : gt`System default`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    <SelectItem value={SYSTEM_VOICE}>{gt`System default`}</SelectItem>
                    {deviceVoices.map((candidate) => (
                      <SelectItem key={candidate.voiceURI} value={candidate.voiceURI}>
                        <span className="flex flex-col">
                          {candidate.name}
                          <span className="text-xs text-muted-foreground">{candidate.lang}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            )
          ) : (
            <>
              {cloudEnvironments.length > 1 && environment ? (
                <Select
                  value={environment.environmentId}
                  onValueChange={(value) => {
                    if (value) setChosenEnvironmentId(value as EnvironmentId);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Environment to set up`}>
                    <SelectValue>{environment.label}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {cloudEnvironments.map((candidate) => (
                      <SelectItem key={candidate.environmentId} value={candidate.environmentId}>
                        {candidate.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
              {voice.provider === "openai" ? (
                <div className="w-56">
                  <Select
                    value={voice.model ?? DEFAULT_OPENAI_SPEECH_MODEL}
                    onValueChange={(model) => {
                      if (model) setVoice({ ...voice, model });
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`OpenAI speech model`}>
                      <SelectValue>{voice.model ?? DEFAULT_OPENAI_SPEECH_MODEL}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup alignItemWithTrigger={false}>
                      {OPENAI_SPEECH_MODELS.map((model) => (
                        <SelectItem key={model} value={model}>
                          {model}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              {voice.provider === "openai" || voice.provider === "azureOpenAi" ? (
                <div className="w-56">
                  <Select
                    value={voice.voice}
                    onValueChange={(next) => {
                      if (next) setVoice({ ...voice, voice: next });
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`${{ provider: providerName }} voice`}>
                      <SelectValue>{voice.voice}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup alignItemWithTrigger={false}>
                      {OPENAI_SPEECH_VOICES.map((name) => (
                        <SelectItem key={name} value={name}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : azureReady && AsyncResult.isSuccess(azureVoices) && azureVoices.value ? (
                <div className="w-72">
                  <AzureVoicePicker
                    voices={azureVoices.value.voices}
                    value={voice.voice}
                    onChange={(next) => setVoice({ ...voice, voice: next })}
                  />
                </div>
              ) : azureReady && AsyncResult.isFailure(azureVoices) ? (
                <>
                  <p className="w-full text-sm text-destructive" role="alert">
                    <T>Couldn’t load Azure voices. Check the key and region.</T>
                  </p>
                  <Button size="sm" variant="outline" onClick={refreshAzureVoices}>
                    <T>Retry</T>
                  </Button>
                </>
              ) : azureReady ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Loading voices…</T>
                </p>
              ) : null}
              {canManage ? (
                <Button size="sm" variant="outline" onClick={() => setManaging(voice.provider)}>
                  {hasKey === false || !connected
                    ? gt`Set up ${{ provider: providerName }}`
                    : gt`Manage ${{ provider: providerName }}`}
                </Button>
              ) : (hasKey === false || !connected) && environment ? (
                <p className="text-sm text-muted-foreground">
                  <T>
                    Ask an administrator on <Var>{environment.label}</Var> to set this up.
                  </T>
                </p>
              ) : null}
            </>
          )}
          <Button size="sm" variant="outline" disabled={!canPreview} onClick={preview}>
            {previewing ? <SquareIcon /> : <Volume2Icon />}
            {previewing ? gt`Stop preview` : gt`Preview voice`}
          </Button>
        </div>
      </SettingsRow>
      <SettingsRow
        {...setting("voice-conversation-interrupt")}
        title={gt`Interrupt by talking`}
        description={gt`In a voice conversation, speaking over a reply stops it and starts listening. Works best with headphones; through speakers the reply can interrupt itself.`}
        control={
          <Switch
            aria-label={gt`Interrupt by talking`}
            checked={interruptByTalking}
            onCheckedChange={(checked) =>
              void updateClientSettings({ voiceConversationInterrupt: checked })
            }
          />
        }
      />
      <SettingsRow
        {...setting("voice-conversation-approve")}
        title={gt`Approve by voice`}
        description={gt`In a voice conversation, saying “approve” or “decline” answers the agent's approval request. A misheard or overheard word can run a command, so this is off unless you turn it on.`}
        control={
          <Switch
            aria-label={gt`Approve by voice`}
            checked={approveByVoice}
            onCheckedChange={(checked) =>
              void updateClientSettings({ voiceConversationApprove: checked })
            }
          />
        }
      />
      <SettingsRow
        {...setting("voice-conversation-live")}
        title={gt`Use gpt-live-1 for voice conversation`}
        description={
          liveAvailable
            ? gt`Off, a voice conversation uses dictation and read aloud. On, a live voice model holds the conversation: it is more natural, but your microphone streams to the provider for as long as the conversation is on, billed by the minute, and it tells you the agent's replies in its own words.`
            : gt`Update the environment to hold voice conversations with a live voice model.`
        }
        control={
          <Switch
            aria-label={gt`Use gpt-live-1 for voice conversation`}
            checked={live}
            disabled={!liveAvailable && !live}
            onCheckedChange={(checked) =>
              void updateClientSettings({ voiceConversationLive: checked })
            }
          />
        }
      >
        {live ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 pb-2">
            <div className="w-44">
              <Select
                value={liveChoice.provider}
                onValueChange={(provider) => {
                  if (provider)
                    void updateClientSettings({
                      voiceConversationLiveVoice: { ...liveChoice, provider },
                    });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Live voice provider`}>
                  <SelectValue>{liveProviderName}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {LiveVoiceProvider.literals.map((provider) => (
                    <SelectItem key={provider} value={provider}>
                      {CLOUD_SPEECH_SYNTHESIS_NAMES[provider]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="w-44">
              <Select
                value={liveChoice.voice}
                onValueChange={(next) => {
                  if (next)
                    void updateClientSettings({
                      voiceConversationLiveVoice: { ...liveChoice, voice: next },
                    });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Live voice`}>
                  <SelectValue>{liveChoice.voice}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {LIVE_VOICES.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {canManage && environment ? (
              <Button size="sm" variant="outline" onClick={() => setManaging(liveChoice.provider)}>
                {liveHasKey === false || !liveConnected
                  ? gt`Set up ${{ provider: liveProviderName }}`
                  : gt`Manage ${{ provider: liveProviderName }}`}
              </Button>
            ) : (liveHasKey === false || !liveConnected) && environment ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  Ask an administrator on <Var>{environment.label}</Var> to set this up.
                </T>
              </p>
            ) : null}
          </div>
        ) : null}
      </SettingsRow>
      {managing && environment ? (
        <CloudReadAloudKeyDialog
          environment={environment}
          provider={managing}
          saved={AsyncResult.isSuccess(keys) && keys.value?.[managing] === true}
          onSaved={() => {
            refreshKeys();
            refreshAzureVoices();
          }}
          close={() => setManaging(null)}
        />
      ) : null}
    </SettingsSection>
  );
}
