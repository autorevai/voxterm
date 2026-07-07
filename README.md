# AutoRev Voice-to-Text

A native macOS dictation app. Press **⌥Space** anywhere, talk, press **⌥Space** again — your words type into whatever app you're in (Notes, browser, email, Slack, any text field). Powered by Groq Whisper.

It lives in your menu bar (🎙️ → 🔴 while recording) and works system-wide via a global hotkey.

## Build it

Requires macOS, the Xcode command-line tools (`xcode-select --install`), and [ffmpeg](https://ffmpeg.org) (`brew install ffmpeg`).

```bash
./build.sh
```

That produces `AutoRev Voice-to-Text.app`. Move it to `/Applications`, double-click it, then grant it **Accessibility** and **Microphone** permission when macOS asks (Privacy & Security → Accessibility / Microphone).

## Set your Groq API key

Get a free key at https://console.groq.com/keys, then save it to `~/.voxterm/config.json`:

```json
{ "groqApiKey": "gsk_your_key_here" }
```

## How it works

`main.m` is the whole app (~250 lines of Objective-C):

1. A `CGEventTap` captures the global ⌥Space hotkey.
2. `ffmpeg` records the mic to a temp WAV.
3. The WAV is sent to Groq Whisper (`whisper-large-v3-turbo`) for transcription.
4. The transcript is pasted into the focused app via the clipboard + ⌘V.

## Distribution notes

- The build script **ad-hoc signs** the app — that's fine for running on your own Mac.
- To share it so it "just works" on **other** Macs (no security warnings, permissions grant cleanly), sign it with an **Apple Developer ID** certificate and notarize it (requires an Apple Developer account, $99/yr).

## License

MIT © Chris DiYanni
