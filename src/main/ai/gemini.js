'use strict';
// Google Gemini provider.
//
// Measured against the live API (2026-11-29) while building this:
// - gemini-3.5-flash-lite rejects thinkingConfig.thinkingBudget = 0 with
//   400 INVALID_ARGUMENT. That is what broke OpenCluely's primary model and
//   forced it onto a fallback every time. thinkingLevel MINIMAL works (~0.5 s
//   to first token).
// - gemini-3.8-flash rejects thinkingLevel MINIMAL ("not supported for this
//   model") and accepts LOW.
// - Flash models return 503 "high demand" at peak; fall through to the next
//   model in the list instead of failing the request.
const { GoogleGenAI } = require('@google/genai');
const log = require('../logger').create('GEMINI');

const clients = new Map();
function client(apiKey) {
  if (!clients.has(apiKey)) clients.set(apiKey, new GoogleGenAI({ apiKey }));
  return clients.get(apiKey);
}

function thinkingFor(model) {
  if (/flash-lite/.test(model)) return { thinkingLevel: 'MINIMAL' };
  if (/flash|pro|gemini-4/.test(model)) return { thinkingLevel: 'LOW' };
  return undefined;
}

function statusOf(err) {
  const s = err?.status ?? err?.code;
  if (typeof s === 'number') return s;
  const m = String(err?.message || '').match(/"code":\s*(\d{3})|\b(4\d\d|5\d\d)\b/);
  return m ? Number(m[1] || m[2]) : 0;
}

function toContents(messages) {
  return messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      ...(m.attachments || []).map((a) => ({ inlineData: { mimeType: a.mime, data: a.data } })),
      { text: m.text },
    ],
  }));
}

async function streamOnce(ai, model, { system, messages, signal, onText, maxOutputTokens, thinking }) {
  const config = { maxOutputTokens: maxOutputTokens || 8192, abortSignal: signal };
  if (system) config.systemInstruction = system;
  if (thinking) config.thinkingConfig = thinking;
  const stream = await ai.models.generateContentStream({ model, contents: toContents(messages), config });
  let text = '';
  for await (const chunk of stream) {
    const t = chunk.text;
    if (t) {
      text += t;
      onText?.(t);
    }
  }
  return text;
}

async function stream({ apiKey, model, fallbacks = [], system, messages, signal, onText, maxOutputTokens }) {
  if (!apiKey) throw new Error('No Gemini API key. Add one in Settings → AI.');
  const ai = client(apiKey);
  const chain = [model, ...fallbacks.filter((m) => m && m !== model)];
  let lastErr;
  for (const m of chain) {
    let thinking = thinkingFor(m);
    for (let attempt = 0; attempt < 2; attempt++) {
      let emitted = false;
      try {
        const text = await streamOnce(ai, m, {
          system,
          messages,
          signal,
          maxOutputTokens,
          thinking,
          onText: (t) => {
            emitted = true;
            onText?.(t);
          },
        });
        return { text, model: m };
      } catch (err) {
        if (signal?.aborted) throw err;
        if (emitted) throw err; // never splice two models' output together
        lastErr = err;
        const status = statusOf(err);
        const msg = String(err.message || '');
        if (status === 400 && thinking && /think/i.test(msg)) {
          log.warn(`${m}: thinking config rejected, retrying without it`);
          thinking = undefined;
          continue;
        }
        if (status === 401 || status === 403 || (status === 400 && /API key/i.test(msg))) throw friendly(err, status);
        if ([404, 429, 500, 502, 503, 504].includes(status) || /fetch failed|ECONNRESET|ETIMEDOUT/i.test(msg)) {
          log.warn(`${m} unavailable (${status || msg.slice(0, 60)}), trying next model`);
          break;
        }
        throw friendly(err, status);
      }
    }
  }
  throw friendly(lastErr, statusOf(lastErr));
}

function friendly(err, status) {
  if (!err) return new Error('Gemini request failed.');
  const raw = String(err.message || err);
  let detail = raw;
  try {
    const parsed = JSON.parse(raw);
    const inner = parsed?.error?.message;
    detail = (typeof inner === 'string' && inner.trim().startsWith('{') ? JSON.parse(inner)?.error?.message : inner) || raw;
  } catch {
    /* keep raw */
  }
  if (status === 401 || status === 403 || /API key not valid/i.test(detail)) return new Error('Gemini rejected the API key. Check it in Settings → AI.');
  if (status === 429) return new Error('Gemini rate limit or quota reached. Wait a moment or switch model.');
  if (status === 503) return new Error('Gemini models are overloaded right now. Try again or switch provider.');
  return new Error(`Gemini: ${String(detail).slice(0, 300)}`);
}

async function transcribe({ apiKey, model, wav, language }) {
  const hint = language && language !== 'auto' ? ` The audio is in language code "${language}".` : '';
  const { text } = await stream({
    apiKey,
    model,
    fallbacks: ['gemini-3.1-flash-lite'],
    maxOutputTokens: 1024,
    messages: [
      {
        role: 'user',
        attachments: [{ mime: 'audio/wav', data: wav.toString('base64') }],
        text: `Transcribe the speech in this audio verbatim.${hint} Output only the spoken words as plain text. Never describe sounds (no tags like <noise>, [music] or (inaudible)). If there is no intelligible speech, output an empty response.`,
      },
    ],
  });
  return text.trim();
}

module.exports = { stream, transcribe, thinkingFor };
