import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getCloudSpeechKeys,
  getCloudSpeechVoices,
  setAzureSpeechRegion,
  setCloudSpeechKey,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CLOUD_SPEECH_SYNTHESIS_NAMES,
  CloudSpeechApiKey,
  CloudSpeechAzureRegion,
  DEFAULT_AZURE_SPEECH_VOICE,
  DEFAULT_OPENAI_SPEECH_MODEL,
  DEFAULT_OPENAI_SPEECH_VOICE,
  OPENAI_SPEECH_MODELS,
  OPENAI_SPEECH_VOICES,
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

const AZURE_SPEECH = "Azure Speech";
const PREVIEW_THREAD_KEY = "settings:read-aloud-preview";
const DEVICE = "device";
const SYSTEM_VOICE = "system";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isRegion = Schema.is(CloudSpeechAzureRegion);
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
  const name = CLOUD_SPEECH_SYNTHESIS_NAMES[provider];
  const prepared = Option.getOrNull(usePreparedConnection(environment.environmentId));
  const savedRegion = environment.serverConfig?.settings.cloudSpeechAzureRegion ?? "";
  const [key, setKey] = useState("");
  const [region, setRegion] = useState(savedRegion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const draftKey = key.trim();
  const draftRegion = region.trim().toLowerCase();
  const keyValid = draftKey === "" ? saved : isApiKey(draftKey);
  const regionValid = provider !== "azure" || (draftRegion !== "" && isRegion(draftRegion));
  const changed = draftKey !== "" || (provider === "azure" && draftRegion !== savedRegion);
  const canSubmit = prepared !== null && keyValid && regionValid && changed && !busy;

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
    void run(async (connection) => {
      if (draftKey) await runEnvironmentSpeech(setCloudSpeechKey(connection, provider, draftKey));
      if (provider === "azure" && draftRegion !== savedRegion)
        await runEnvironmentSpeech(setAzureSpeechRegion(connection, draftRegion));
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
            ) : provider === "openai" && saved ? (
              <p className="text-sm text-muted-foreground">
                <T>Dictation with OpenAI uses the same key.</T>
              </p>
            ) : null}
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
  const [keys, refreshKeys] = useCloudRead(cloud && canUse ? prepared : null, getCloudSpeechKeys);
  const hasKey =
    voice.kind === "cloud" && AsyncResult.isSuccess(keys)
      ? keys.value?.[voice.provider] === true
      : undefined;
  const region = environment?.serverConfig?.settings.cloudSpeechAzureRegion ?? "";
  const azureReady = engine === "azure" && hasKey === true && region !== "";
  const [azureVoices, refreshAzureVoices] = useCloudRead(
    azureReady && canUse ? prepared : null,
    getCloudSpeechVoices,
  );
  const [managing, setManaging] = useState(false);
  const previewing = useReadAloudStore(
    (state) => state.threadKey === PREVIEW_THREAD_KEY && state.status !== "idle",
  );
  const setVoice = (next: ReadAloudVoice) => {
    if (previewing) stopReadAloud();
    void updateClientSettings({ readAloudVoice: next });
  };
  const canPreview =
    voice.kind === "device" ||
    (hasKey === true && environmentId !== null && (voice.provider !== "azure" || region !== ""));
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
    openai: CLOUD_SPEECH_SYNTHESIS_NAMES.openai,
    azure: AZURE_SPEECH,
  };
  const engines: Engine[] = [DEVICE, ...(environment ? (["openai", "azure"] as const) : [])];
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
                <>
                  <div className="w-56">
                    <Select
                      value={voice.model}
                      onValueChange={(model) => {
                        if (model) setVoice({ ...voice, model });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`OpenAI speech model`}>
                        <SelectValue>{voice.model}</SelectValue>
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
                  <div className="w-56">
                    <Select
                      value={voice.voice}
                      onValueChange={(next) => {
                        if (next) setVoice({ ...voice, voice: next });
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`OpenAI voice`}>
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
                </>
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
                <Button size="sm" variant="outline" onClick={() => setManaging(true)}>
                  {hasKey === false || (voice.provider === "azure" && !region)
                    ? voice.provider === "azure"
                      ? gt`Add key and region`
                      : gt`Add API key`
                    : voice.provider === "azure"
                      ? gt`Manage key and region`
                      : gt`Manage key`}
                </Button>
              ) : hasKey === false && environment ? (
                <p className="text-sm text-muted-foreground">
                  <T>
                    Ask an administrator on <Var>{environment.label}</Var> to add an API key.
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
      {managing && environment && voice.kind === "cloud" ? (
        <CloudReadAloudKeyDialog
          environment={environment}
          provider={voice.provider}
          saved={hasKey === true}
          onSaved={() => {
            refreshKeys();
            refreshAzureVoices();
          }}
          close={() => setManaging(false)}
        />
      ) : null}
    </SettingsSection>
  );
}
