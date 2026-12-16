'use strict';
// Google Gemini provider using @google/genai Interactions API.
const { GoogleGenAI } = require('@google/genai');
const log = require('../logger').create('GEMINI');

const clients = new Map();
const audioClients = new Map();

function client(apiKey) {
  if (!clients.has(apiKey)) {
    clients.set(apiKey, new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    }));
  }
  return clients.get(apiKey);
}

function audioClient(apiKey) {
  if (!audioClients.has(apiKey)) {
    audioClients.set(apiKey, new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    }));
  }
  return audioClients.get(apiKey);
}

function thinkingFor(model, preferredLevel) {
  if (/flash-lite/.test(model)) return 'minimal';
  if (/gemini-4|flash|pro/.test(model)) return preferredLevel || 'low';
  return undefined;
}

function statusOf(err) {
  const s = err?.status ?? err?.code;
  if (typeof s === 'number') return s;
  const m = String(err?.message || '').match(/"code":\s*(\d{3})|\b(4\d\d|5\d\d)\b/);
  return m ? Number(m[1] || m[2]) : 0;
}

function toContentBlocks(m) {
  const blocks = [];
  for (const a of m.attachments || []) {
    if (a.mime?.startsWith('image/')) {
      blocks.push({ type: 'image', mime_type: a.mime, data: a.data });
    } else if (a.mime === 'application/pdf') {
      blocks.push({ type: 'document', mime_type: a.mime, data: a.data });
    } else if (a.mime?.startsWith('audio/')) {
      blocks.push({ type: 'audio', mime_type: a.mime, data: a.data });
    }
  }
  if (m.text) blocks.push({ type: 'text', text: m.text });
  return blocks;
}

function toInput(messages) {
  if (messages.length === 1) {
    const blocks = toContentBlocks(messages[0]);
    if (blocks.length === 1 && blocks[0].type === 'text') return blocks[0].text;
    return blocks;
  }
  return messages.map((m) => ({
    type: m.role === 'assistant' ? 'model_output' : 'user_input',
    content: toContentBlocks(m),
  }));
}

async function streamOnce(ai, model, { system, messages, signal, onText, thinkingLevel }) {
  const params = {
    model,
    input: toInput(messages),
    stream: true,
    store: false,
  };
  if (system) params.system_instruction = system;
  if (thinkingLevel) params.generation_config = { thinking_level: thinkingLevel };

  const stream = await ai.interactions.create(params, signal ? { signal } : undefined);
  let text = '';
  for await (const event of stream) {
    if (signal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (event.event_type === 'step.delta' && event.delta?.type === 'text' && event.delta.text) {
      text += event.delta.text;
      onText?.(event.delta.text);
    }
  }
  return text;
}

async function stream({ apiKey, model, fallbacks = [], system, messages, signal, onText, thinkingLevel = 'low' }) {
  if (!apiKey) throw new Error('No Gemini API key. Add one in Settings → AI models or set GEMINI_API_KEY.');
  const ai = client(apiKey);
  const chain = [model, ...fallbacks.filter((m) => m && m !== model)];
  let lastErr;
  for (const m of chain) {
    let level = thinkingFor(m, thinkingLevel);
    for (let attempt = 0; attempt < 2; attempt++) {
      let emitted = false;
      try {
        const text = await streamOnce(ai, m, {
          system,
          messages,
          signal,
          thinkingLevel: level,
          onText: (t) => {
            emitted = true;
            onText?.(t);
          },
        });
        return { text, model: m };
      } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError') throw err;
        if (emitted) throw err;
        lastErr = err;
        const status = statusOf(err);
        const msg = String(err.message || '');
        if (status === 400 && level && /think/i.test(msg)) {
          log.warn(`${m}: thinking_level rejected, retrying without it`);
          level = undefined;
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
  if (status === 401 || status === 403 || /API key not valid|PERMISSION_DENIED/i.test(detail)) {
    return new Error('Gemini rejected the API key. Check your key in Settings → Secrets or AI models.');
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(detail)) {
    return new Error('Gemini rate limit or quota reached. Wait a moment or check your API key quota.');
  }
  if (status === 503) return new Error('Gemini models are overloaded right now. Try again in a moment.');
  return new Error(`Gemini: ${String(detail).slice(0, 300)}`);
}

async function transcribe({ apiKey, model, wav, language }) {
  if (!apiKey) throw new Error('No Gemini API key for transcription.');
  const hint = language && language !== 'auto' ? ` The audio is in language code "${language}".` : '';
  const targetModel = model || 'gemini-3.5-transcribe';
  const ai = audioClient(apiKey);
  try {
    const interaction = await ai.interactions.create({
      model: targetModel,
      input: [
        { type: 'audio', mime_type: 'audio/wav', data: wav.toString('base64') },
        {
          type: 'text',
          text: `Transcribe the speech in this audio verbatim.${hint} Output only the spoken words as plain text. Never describe sounds (no tags like <noise>, [music] or (inaudible)). If there is no intelligible speech, output an empty response.`,
        },
      ],
      store: false,
    });
    return (interaction.output_text || '').trim();
  } catch (err) {
    throw friendly(err, statusOf(err));
  }
}

module.exports = { stream, transcribe, thinkingFor };
