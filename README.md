# InterviewMe

A real-time AI copilot overlay in the style of Cluely. It reads your screen, listens to both sides of a call, and suggests what to say. It was rebuilt from scratch, using OpenCluely's architecture as a reference and fixing its bugs along the way.

## Setup (Windows)

Requires Node 22.12+.

```powershell
git clone https://github.com/s-rakim/interview-me.git
cd interview-me
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -ImportOpenCluely
```

The script installs dependencies, downloads Electron, runs the self-test and starts the app. `-ImportOpenCluely` copies the Gemini key from an existing OpenCluely install into this app's encrypted store. You can also paste keys later in **Home → AI models**.

To do it by hand instead:

```powershell
npm install
node node_modules/electron/install.js
npm start
```

- `npm run selftest` checks screen capture, AI answers and transcription, then prints PASS or FAIL for each.
- `npm run dist:win` builds an installer into `dist/`.

## Features

- **Pill bar:** Listen (with timer and level meters), Ask, Show/Hide, and a ⋯ menu (mode, region capture, undetectable, new session).
- **Response card:** Assist, What should I say?, Follow-up questions and Recap. Answers stream in as Markdown with code highlighting, with history and copy.
- **Chat input:** attach images, PDFs or text files (paperclip, drag and drop, or paste). Also a screenshot toggle, region capture and a Smart toggle.
- **While listening:** a live transcript labelled Me / Them, auto-suggested answers when someone asks you a question, and live insights.
- **Home:** sessions (notes, transcript, and asking AI across meetings), Personalize (mode, background, files), models, audio, shortcuts and general settings.
- **Undetectable mode:** hides the windows from screen sharing and recordings.

## Audio

- **Me** is your microphone.
- **Them** is everything your computer plays: the other people on Zoom, Meet, Teams and so on. On Windows it is captured automatically through system-audio loopback.
- Wear headphones if you can. On laptop speakers the mic re-hears the call; InterviewMe drops those echoes, but headphones give the cleanest transcript.
- On macOS, route call audio to a virtual device such as BlackHole and select it as the mic.

## Shortcuts (configurable)

| Shortcut | Action |
|---|---|
| Ctrl+Enter | Assist / send what you typed |
| Ctrl+Shift+Enter | What should I say? |
| Ctrl+\ | Show / hide |
| Ctrl+Shift+L | Start / stop listening |
| Ctrl+Alt+S | Ask about a screen region |
| Ctrl+Alt+R | New session |
| Ctrl+Alt+Arrows | Move overlay |

These are global: they work even when another app is focused. If one clashes with an app you use (Ctrl+Enter often sends messages), change it in **Home → Shortcuts**.

## Models

See [docs/MODELS.md](docs/MODELS.md). In short: `gemini-3.5-flash-lite` for answers, Deepgram `nova-3` for live transcription, and Claude Sonnet/Opus 5.5 as the Smart model for coding interviews.

## Working with git

Run git commands inside this `interview-me` folder, not in a parent folder like `~/.OpenCluely`, which holds OpenCluely's logs. Never `rm -rf` the project to fix a git warning: `rm -rf` skips the Recycle Bin.

Use it only where AI assistance is allowed.
