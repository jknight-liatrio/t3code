# Voice input

Dictate into the composer, citation comments, diff/file annotations, PR comments, and desktop browser annotations. Transcripts land in your draft for review—nothing is sent to an agent until you submit.

## Choose where audio goes

- **Web and desktop**: Nothing is recorded or sent until you choose a destination in **Settings → Voice → Transcribe with**:
  - **On this Mac (Apple Speech)** (macOS 26+ desktop): Transcribes locally on your Mac (silence filtering and filler removal unavailable; dictionary applies only with cleanup enabled).
  - **A connected environment**: Sends audio over your authenticated connection to transcribe locally on that host and discards the audio. Never silently fails over to another host.
  - **Cloud providers (OpenAI, Grok Voice Transcribe, OpenRouter)**: Configure an API key (or [secret reference](./secrets.md)) on an environment to forward recordings to that provider. OpenRouter lets each user pick a model from its live STT catalog and requests zero data retention.
- **Mobile (iOS and Android)**: Transcribes on-device by default (iOS 26+ or Android 12+ with compatible Google speech services; first use may download a speech model, then works offline). To transcribe on a paired environment or cloud provider instead, configure **Settings → Voice → Transcribe on**. Keep T3 Code open while dictating on Android.

## Set up a local transcription model

In **Settings → Voice → Transcription**, filter by language, download a model, and select **Use model** (reuses matching files from Handy or the Hugging Face cache, or link an existing file via **Use existing**—Core ML/ONNX/MLX builds aren't supported).

- **Advanced**: Configure GPU/CPU (**Auto** falls back to CPU once on GPU error), idle unload timeout, and **Streaming transcription** (disable if live preview lags).

## Dictate and shortcuts

- Press the microphone button or `mod+shift+d` to start/stop (`Esc` discards; max recording length: **5 minutes**).
- Configure tap vs. hold behavior in **Settings → Voice → Dictation shortcut** (**Auto**, **Hold**, or **Toggle**), or remap the chord in [Keybindings](./keybindings.md).
- Pressing **Send** (or Save/Comment/Submit) while recording finishes transcription and submits automatically.

## Improve recognition and cleanup

- **Language & translation**: Pick a language or **Auto** (plus **Translate to English** where supported).
- **Personal & project dictionaries**: Add custom terms and common misspelling aliases in **Settings → Voice** (device-level) or scoped to a project/environment (up to 100 combined entries; project entries take priority).
- **Silence filtering & filler removal**: Skip silence (on by default) and strip hesitation words.
- **Transcript cleanup** (off by default): Sends the finished transcript and surrounding draft text (never audio) to your [text generation model](./text-generation.md) (or a dedicated **Cleanup model**) to fix punctuation, numbers, and spoken self-corrections (optionally using a custom **Correction cue** like "scratch that"). Press **Skip** during cleanup to insert raw text.

## Read responses aloud

Web and desktop can read an agent's response to you. Hover a finished response and choose **Read aloud**, or press `mod+alt+r` to read the latest response in the open thread; the same control or shortcut stops it. Code blocks are announced, not read out. Reading stops when you leave the thread.

Set it up in **Settings → Voice → Read aloud**:

- **Read responses automatically**: Reads each response when the agent finishes, in the thread you have open. A thread you open after it finished stays silent.
- **Voice**: **This device** uses a voice installed on your computer and sends nothing anywhere. On Linux, install system voices (speech-dispatcher) if none are listed.
- **OpenAI**, **Azure OpenAI** and **Azure Speech** voices sound more natural, but each response you read aloud is sent to that provider by the environment the thread runs on. Set the provider up on that environment: OpenAI needs an API key (the one saved for dictation is reused); Azure OpenAI needs your resource's endpoint, the name of a text-to-speech deployment and an API key; Azure Speech needs an API key and your Speech resource's region. Each environment needs its own setup.

## Voice conversation

Web and desktop can hold a spoken conversation with an agent. Turn it on with the waveform button beside the microphone, or `mod+alt+v`. It listens, sends what you said once you stop talking, reads the reply aloud, then listens again. `Esc`, the button or the shortcut ends it, as does leaving the thread.

- Choose where audio goes first (**Settings → Voice → Transcribe with**); voice conversation uses that destination and the read-aloud voice.
- It does not listen while the agent is working. When the agent needs an approval or an answer, it says so.
- **Interrupt by talking** (on by default): speaking over a reply stops it and starts listening. Use headphones; through speakers the reply can interrupt itself. Turn it off to always hear replies in full.
- **Approve by voice** (off by default): after "Needs approval", saying only "approve" or "decline" answers the request. Anything else is ignored, and "always allow" stays on screen. Leave this off anywhere other people's voices could be heard.
- Background speech can be sent to the agent as a message, so end the conversation when you step away.

### Use gpt-live-1

**Settings → Voice → Use gpt-live-1 for voice conversation** switches the conversation to a live voice model, through OpenAI or Azure OpenAI. It is off by default, and turning it off returns to the behaviour above.

- It is more natural: it handles pauses and interruptions itself, and you can talk to it while the agent works.
- When you ask for work, your own words are sent to the agent. The agent's reply is told to you in the model's words, shortened when long; the full reply is always in the thread.
- Your microphone streams to the provider for as long as the conversation is on, and the provider bills by the minute. Dictation settings and the read-aloud voice are not used.
- Set the provider up on the thread's environment: OpenAI needs an API key; Azure OpenAI needs its endpoint, an API key and the name of a gpt-live-1 deployment.
- **Approve by voice** works the same way: with it on, saying only "approve" or "decline" answers an approval.

## Microphones and testing

- **Microphone priority**: Rank built-in, wired, Bluetooth, and CarPlay (iOS) devices in **Settings → Voice**—T3 Code uses the first connected device in the list.
- **Test**: Use **Test microphone** (local 10-second loopback, no transcription) to verify input, and **Test model** to preview raw transcription without cleanup.
- Browser recording requires **HTTPS** or `localhost`—for plain-HTTP remote servers, use the desktop app.
