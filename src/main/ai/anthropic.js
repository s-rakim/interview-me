'use strict';
// Anthropic Claude provider (official @anthropic-ai/sdk).
// - Thinking is adaptive by default on the current models; `effort` is the
//   speed/quality dial (low is right for live answers).
// - Opus 5.5 / Sonnet 5.5 / Fable requests opt into server-side refusal
//   fallbacks so a false-positive decline is retried on a fallback model
//   inside the same call. Haiku 5.5 has no server-side fallback.
const Anthropic = require('@anthropic-ai/sdk');

const AnthropicClient = Anthropic.default || Anthropic;
const clients = new Map();
function client(apiKey) {
  if (!clients.has(apiKey)) clients.set(apiKey, new AnthropicClient({ apiKey, maxRetries: 2 }));
  return clients.get(apiKey);
}

const FALLBACK_MODELS = /^claude-(opus-5|sonnet-5-5|fable-5)/;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
function toBlock(a) {
  if (IMAGE_TYPES.has(a.mime)) return { type: 'image', source: { type: 'base64', media_type: a.mime, data: a.data } };
  if (a.mime === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, ...(a.name ? { title: a.name } : {}) };
  return null; // audio and other types are not accepted by the Messages API
}

function toMessages(messages) {
  return messages.map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: [
      ...(m.attachments || []).map(toBlock).filter(Boolean),
      { type: 'text', text: m.text },
    ],
  }));
}

async function stream({ apiKey, model, effort = 'low', system, messages, signal, onText, maxTokens = 16000 }) {
  if (!apiKey) throw new Error('No Anthropic API key. Add one in Settings → AI.');
  const c = client(apiKey);
  const params = {
    model,
    max_tokens: maxTokens,
    system,
    messages: toMessages(messages),
    output_config: { effort },
  };
  const useFallback = FALLBACK_MODELS.test(model);
  const s = useFallback
    ? c.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
    : c.messages.stream(params, { signal });

  s.on('text', (delta) => onText?.(delta));
  let final;
  try {
    final = await s.finalMessage();
  } catch (err) {
    throw friendly(err);
  }
  const text = final.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (final.stop_reason === 'refusal') {
    return { text: text + (text ? '\n\n' : '') + '_The model declined to answer this one. Try rephrasing or switch model._', model: final.model };
  }
  return { text, model: final.model || model };
}

function friendly(err) {
  if (err instanceof AnthropicClient.AuthenticationError) return new Error('Anthropic rejected the API key. Check it in Settings → AI.');
  if (err instanceof AnthropicClient.PermissionDeniedError) return new Error('This Anthropic key cannot use that model.');
  if (err instanceof AnthropicClient.NotFoundError) return new Error('Anthropic model not found. Check the model name in Settings → AI.');
  if (err instanceof AnthropicClient.RateLimitError) return new Error('Anthropic rate limit reached. Wait a moment and retry.');
  if (err instanceof AnthropicClient.BadRequestError) return new Error(`Anthropic: ${err.message}`);
  if (err instanceof AnthropicClient.APIError) return new Error(`Anthropic error ${err.status ?? ''}: ${err.message}`);
  return err;
}

module.exports = { stream };
