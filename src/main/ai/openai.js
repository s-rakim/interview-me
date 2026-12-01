'use strict';
// OpenAI and any OpenAI-compatible server (Groq, OpenRouter, Ollama,
// LM Studio, vLLM...). Uses Chat Completions because every compatible server
// implements it. Also provides Whisper-style /audio/transcriptions.
const OpenAIModule = require('openai');

const OpenAI = OpenAIModule.default || OpenAIModule.OpenAI || OpenAIModule;
const { toFile } = OpenAIModule;

const clients = new Map();
function client(apiKey, baseURL) {
  const k = `${baseURL || ''}|${apiKey}`;
  if (!clients.has(k)) clients.set(k, new OpenAI({ apiKey: apiKey || 'not-needed', baseURL: baseURL || undefined, maxRetries: 2 }));
  return clients.get(k);
}

function toPart(a) {
  const url = `data:${a.mime};base64,${a.data}`;
  if (a.mime.startsWith('image/')) return { type: 'image_url', image_url: { url } };
  if (a.mime === 'application/pdf') return { type: 'file', file: { filename: a.name || 'document.pdf', file_data: url } };
  return null;
}

function toMessages(system, messages) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    const parts = m.role === 'assistant' ? [] : (m.attachments || []).map(toPart).filter(Boolean);
    if (parts.length) {
      out.push({ role: 'user', content: [{ type: 'text', text: m.text }, ...parts] });
    } else {
      out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text });
    }
  }
  return out;
}

async function stream({ apiKey, baseURL, model, system, messages, signal, onText, label = 'OpenAI' }) {
  if (!apiKey && !baseURL) throw new Error(`No ${label} API key. Add one in Settings → AI.`);
  const c = client(apiKey, baseURL);
  let s;
  try {
    s = await c.chat.completions.create({ model, stream: true, messages: toMessages(system, messages) }, { signal });
  } catch (err) {
    throw friendly(err, label);
  }
  let text = '';
  try {
    for await (const chunk of s) {
      const d = chunk.choices?.[0]?.delta?.content;
      if (d) {
        text += d;
        onText?.(d);
      }
    }
  } catch (err) {
    throw friendly(err, label);
  }
  return { text, model };
}

async function transcribe({ apiKey, baseURL, model, wav, language, label = 'OpenAI' }) {
  const c = client(apiKey, baseURL);
  try {
    const file = await toFile(wav, 'speech.wav', { type: 'audio/wav' });
    const res = await c.audio.transcriptions.create({
      file,
      model,
      ...(language && language !== 'auto' ? { language } : {}),
      response_format: 'json',
      temperature: 0,
    });
    return String(res.text || '').trim();
  } catch (err) {
    throw friendly(err, label);
  }
}

function friendly(err, label) {
  const status = err?.status;
  if (status === 401) return new Error(`${label} rejected the API key. Check it in Settings.`);
  if (status === 404) return new Error(`${label}: model not found. Check the model name in Settings.`);
  if (status === 429) return new Error(`${label} rate limit or quota reached.`);
  if (err?.code === 'ECONNREFUSED' || /ECONNREFUSED|fetch failed|Connection error/i.test(err?.message || '')) {
    return new Error(`${label}: could not connect. Is the server running and the base URL right?`);
  }
  return new Error(`${label}: ${err?.message || err}`);
}

module.exports = { stream, transcribe };
