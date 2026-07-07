# VoxTerm

Speech-to-text for VS Code. Press a key, talk, the transcript types into the focused terminal or editor. Pairs perfectly with Claude Code, Codex CLI, Aider, or any CLI that takes typed input.

## Install

### Quick install (recommended)

1. Download `voxterm.vsix` from the [latest release](https://github.com/autorevai/voxterm/releases/latest).
2. In VS Code: open the Extensions panel → click the `...` menu → **Install from VSIX…** → pick the file.
   (Or from a terminal: `code --install-extension voxterm.vsix`.)
3. Reload the VS Code window.

### Build from source

```bash
git clone https://github.com/autorevai/voxterm.git
cd voxterm
npm install
npm run package
code --install-extension voxterm.vsix --force
```

Then reload the VS Code window.

## Use

1. Put focus on the terminal running your CLI agent, or any editor.
2. Press `⌘⇧;` (mac) / `Ctrl+Shift+;` (win/linux), or `⌘K ⌘M` chord, or click the mic icon in the status bar.
3. Status bar flips red. Talk.
4. Press the same key again. Spinner shows, then the transcript gets typed into the target.

First use triggers the macOS microphone permission prompt. Click Allow once and you're set.

## Providers

| Provider | How it works | Accuracy | Pros / cons |
| --- | --- | --- | --- |
| `native` (default) | Shells to `ffmpeg` for mic capture, then Groq `whisper-large-v3-turbo` | Excellent | Needs `ffmpeg` + Groq key. Reliable on macOS even when webviews can't access mic. |
| `web` | Browser `webkitSpeechRecognition` in a webview | Okay | Free, streams live. Often blocked by VS Code webview sandbox on macOS. |
| `groq` | Webview `MediaRecorder` → Groq Whisper | Excellent | Needs webview mic access (see `web` caveat). |

Switch with the command palette → `VoxTerm: Choose Provider`.

## Settings

| Key | Default | Purpose |
| --- | --- | --- |
| `voxterm.target` | `auto` | Where text goes: `auto` / `terminal` / `editor` |
| `voxterm.provider` | `native` | `native` / `web` / `groq` |
| `voxterm.language` | `en-US` | BCP-47 tag for Web Speech |
| `voxterm.groqApiKey` | — | Required for `native` and `groq` |
| `voxterm.groqModel` | `whisper-large-v3-turbo` | Any Groq audio model |
| `voxterm.autoSubmit` | `false` | Press Enter after each utterance in the terminal |
| `voxterm.streamInterim` | `true` | Live interim results in editor mode |
| `voxterm.trailingSpace` | `true` | Append a space after each utterance |

## Requirements

- Native provider: `ffmpeg` (mac: `brew install ffmpeg`, linux: `apt install ffmpeg`, win: download or `winget install ffmpeg`).
- Groq API key: https://console.groq.com/keys (free tier is generous for dictation).

## Troubleshooting

- **Nothing happens on toggle** → run `VoxTerm: Show Logs`, check the Output panel.
- **"ffmpeg not found"** → `brew install ffmpeg`, then reload the window.
- **macOS no mic prompt** → System Settings → Privacy & Security → Microphone → add Visual Studio Code. Then reload.
- **Groq 401** → key is missing or wrong. `VoxTerm: Set Groq API Key`.
- **Transcript cut short on first-ever recording** → macOS TCC dialog blocked ffmpeg for a second. Start a fresh session; it's instant after the first grant.

## Privacy

Audio only leaves your machine when provider is `native` or `groq` (sent to `api.groq.com`). In `web` mode audio goes to Google's Web Speech servers via Chromium. No telemetry.

## License

MIT.
