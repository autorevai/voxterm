# AutoRev Voice-to-Text

A native macOS dictation app. Press **⌥Space** (Option-Space) anywhere, talk, press **⌥Space** again — your words type into whatever app you're in (Notes, browser, email, Slack, any text field). Powered by Groq Whisper, which is dramatically more accurate than the Mac's built-in dictation.

It lives quietly in your menu bar (🎙️ → 🔴 while recording) and works system-wide.

Free, from the team at [AutoRev](https://autorev.ai).

## Getting started (about 2 minutes)

1. **Open the app.** Because it's a small independent app, the first time you'll **right-click it → Open** (instead of double-clicking) to get past macOS's "unidentified developer" prompt. After that, it opens normally.
2. **Grant two permissions** when macOS asks (or in System Settings → Privacy & Security):
   - **Accessibility** — lets it catch the ⌥Space hotkey and type for you.
   - **Microphone** — lets it hear you.
3. **Add a free Groq key.** The app walks you through this on first launch:
   - Click **Get a Free Key** → sign in with Google at console.groq.com/keys → **Create API Key** → copy it.
   - Paste it back into the app and click **Save**. (Groq's free tier is plenty for everyday dictation.)

Then just press **⌥Space** anywhere, talk, and press **⌥Space** again. Done.

## Build from source (for developers)

Requires macOS + Xcode command-line tools (`xcode-select --install`). No other dependencies — recording is native (AVFoundation), so **no ffmpeg or Homebrew needed.**

```bash
./build.sh
```

That produces `AutoRev Voice-to-Text.app`. Move it to `/Applications` and open it.

## How it works

`main.m` is the whole app (native Objective-C, ~300 lines):

1. A `CGEventTap` captures the global ⌥Space hotkey.
2. macOS `AVAudioRecorder` records the mic to a 16kHz WAV — no external tools.
3. The clip is sent to Groq Whisper (`whisper-large-v3-turbo`) for transcription.
4. The transcript is pasted into the focused app via the clipboard + ⌘V.

Your Groq key is stored locally at `~/Library/Application Support/AutoRev Voice-to-Text/config.json`. Nothing else leaves your machine; audio goes only to Groq for transcription.

## Distribution notes

- The build script **ad-hoc signs** the app — fine for your own Mac. On your Mac, sign it with a locally-trusted certificate so the permission grant sticks.
- To hand it to **other** people so it "just works" (no security warnings, permissions grant cleanly on first try), sign it with an **Apple Developer ID** certificate and **notarize** it (requires an Apple Developer account, $99/yr).

## License

MIT © Chris DiYanni
