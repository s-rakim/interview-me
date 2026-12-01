# Which AI models to use

InterviewMe uses two kinds of model:

1. **An answer model.** It reads your screen and the conversation and writes the answer.
2. **A transcription model.** It turns the call audio into text, labelled "Me" and "Them".

You can mix providers, for example Gemini for answers and Deepgram for transcription.
Prices below are per 1 million tokens (input / output) or per minute or hour of audio, taken from each provider's pricing page on 2026-11-29. Prices change, so check the provider before you rely on them.

## TL;DR: recommended setups

| Setup | Answers | Smart toggle | Transcription | Keys needed |
|---|---|---|---|---|
| **Start here (cheapest, one key)** | `gemini-3.5-flash-lite` | `gemini-3.8-flash` | Gemini (same key) | Gemini |
| **Best live experience** | `gemini-3.5-flash-lite` | `gemini-3.8-flash` | Deepgram `nova-3` (streaming) | Gemini + Deepgram |
| **Best for coding interviews** | `claude-sonnet-5-5` | `claude-opus-5-5` | Deepgram `nova-3` or Groq Whisper | Anthropic + Deepgram/Groq |
| **Lowest cost overall** | `gemini-3.5-flash-lite` | — | Groq `whisper-large-v3-turbo` | Gemini + Groq |
| **Fully offline** | Local vision model in Ollama / LM Studio | — | Local Whisper server | none |

## Answer models

### Google Gemini (default)

| Model | Price (in / out) | Notes |
|---|---|---|
| `gemini-3.5-flash-lite` | $0.30 / $2.50 | **Default.** Measured on this machine: ~0.55 s to first token on short prompts, ~1.8–2.7 s for a full answer about a screenshot. Reads images and audio. |
| `gemini-3.1-flash-lite` | $0.25 / $1.50 | Automatic fallback. Stable and cheap. |
| `gemini-3.8-flash` | $0.75 / $3.75 until Dec 31 2026, then $1.50 / $7.50 | Smarter. Used by the Smart toggle. Returned 503 "high demand" during testing, so the app falls back automatically. |
| `gemini-3.1-pro-preview` | $2 / $12 | Preview. Deeper reasoning, slower. |

Get a key: https://aistudio.google.com/app/apikey

> Why OpenCluely kept failing on `gemini-3.5-flash-lite`: it sends `thinkingConfig.thinkingBudget: 0`, which this model rejects with `400 INVALID_ARGUMENT`. Every request silently fell back to an older model. InterviewMe sends `thinkingLevel: "MINIMAL"` for Flash-Lite and `"LOW"` for Flash models; both were verified against the live API.

### Anthropic Claude

| Model | Price (in / out) | Notes |
|---|---|---|
| `claude-haiku-5-5` | $0.10 / $0.50 (prompts up to 100K tokens) | Fast and very cheap, reads images. Good for live "what should I say". |
| `claude-sonnet-5-5` | $2 / $10 | Strong coding and reasoning at a moderate price. |
| `claude-opus-5-5` | $4 / $20 | Most capable Opus. Best for hard algorithm or system-design questions. The app runs it at `effort: low` for speed (Smart mode uses `medium`). |
| `claude-fable-5-2` | $8 / $40 | Anthropic's most capable model. Overkill for live calls. |

Opus 5.5, Sonnet 5.5 and Fable requests opt into Anthropic's server-side refusal fallback (`fallbacks: "default"`), so a false-positive decline is retried on a fallback model inside the same call.
Get a key: https://platform.claude.com/settings/keys

### OpenAI

| Model | Price (in / out) | Notes |
|---|---|---|
| `gpt-6-luna` | $0.10 / $0.50 | Most efficient. |
| `gpt-6.1-terra` | $1 / $5 | Balanced default for OpenAI. |
| `gpt-6.2-sol` | $2 / $10 | Smart toggle default. |
| `gpt-6.2-astra` | $8 / $40 | Flagship. |

Not tested end-to-end here (no OpenAI key on this machine). The integration uses the standard Chat Completions API.

### Local / other (OpenAI-compatible)

Point **AI models → Local / other** at any OpenAI-compatible server:

- Ollama: `http://localhost:11434/v1` with a vision model, e.g. `llama3.2-vision` or `qwen2.5vl`.
- LM Studio: `http://localhost:1234/v1`
- OpenRouter: `https://openrouter.ai/api/v1` with an OpenRouter key, for access to many models with one key.

Screen questions need a model that accepts images.

## Transcription

| Provider | Model | Price | How it feels |
|---|---|---|---|
| **Deepgram** | `nova-3` | about $0.0077/min streaming (third-party listing; check deepgram.com/pricing) | Words appear while people talk. Best for live calls. |
| **Groq** | `whisper-large-v3-turbo` | $0.04 per hour | Each sentence appears ~1 s after the speaker pauses. Cheapest good option. |
| **OpenAI** | `gpt-transcribe` | $0.0045/min | Per sentence, high accuracy. |
| **Gemini** | `gemini-3.5-flash-lite` | token-based, very low | Uses your Gemini key, so no extra signup. Per sentence. 1.5 s for a 6 s clip in testing. |
| **Local** | any Whisper-compatible server | free | Private. Speed depends on your GPU. |

"Automatic" (the default) picks the first one you have a key for, in this order: Deepgram → Groq → OpenAI → Gemini.

## Cost of a typical 45-minute interview

Rough estimate with the "start here" setup: ~60 transcription segments plus ~15 answers with screenshots. That comes to a few cents with Gemini Flash-Lite, and around $0.35 with Deepgram streaming added. Claude Opus for every answer would be about 10–20× the Gemini cost; use the Smart toggle so only hard questions use it.
