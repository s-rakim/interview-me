'use strict';
// Routes a request to the configured provider and builds the prompt from
// the session (transcript + recent exchanges), the screenshot, the user's
// attachments and their uploaded context files.
const gemini = require('./gemini');
const anthropic = require('./anthropic');
const openai = require('./openai');
const { buildSystem, buildUserMessage } = require('./prompts');

const PROVIDER_LABELS = { gemini: 'Gemini', anthropic: 'Claude', openai: 'OpenAI', compatible: 'Local' };

function providerReady(config) {
  const cfg = config.get();
  const p = cfg.ai.provider;
  if (p === 'compatible') return !!cfg.ai.compatibleBaseUrl;
  return !!config.getSecret(p);
}

function pickModel(cfg, smart) {
  const p = cfg.ai.provider;
  return (smart && cfg.ai.smartModels?.[p]) || cfg.ai.models[p];
}

// Low-level call: system + messages → streamed text.
async function complete(config, { system, messages, smart = false, signal, onText, maxTokens }) {
  const cfg = config.get();
  const provider = cfg.ai.provider;
  const model = pickModel(cfg, smart);
  const common = { model, system, messages, signal, onText };
  switch (provider) {
    case 'gemini':
      return gemini.stream({ ...common, apiKey: config.getSecret('gemini'), fallbacks: smart ? [cfg.ai.models.gemini, ...cfg.ai.geminiFallbacks] : cfg.ai.geminiFallbacks, thinkingLevel: smart ? 'medium' : 'low', maxOutputTokens: maxTokens });
    case 'anthropic':
      return anthropic.stream({ ...common, apiKey: config.getSecret('anthropic'), effort: smart ? 'medium' : cfg.ai.anthropicEffort, maxTokens });
    case 'openai':
      return openai.stream({ ...common, apiKey: config.getSecret('openai'), label: 'OpenAI' });
    case 'compatible':
      return openai.stream({ ...common, apiKey: config.getSecret('compatible'), baseURL: cfg.ai.compatibleBaseUrl, label: 'Local server' });
    default:
      throw new Error(`Unknown AI provider "${provider}"`);
  }
}

// Overlay request: action + question + transcript + screen + attachments.
async function run(config, { action, question, transcript, history = [], screenshot, attachments = [], filesText = '', smart, signal, onText }) {
  const cfg = config.get();
  const system = buildSystem(cfg.profile, filesText);
  const binary = attachments.filter((a) => a.data && !a.text);
  const inlineFiles = attachments
    .filter((a) => a.text)
    .map((a) => `--- ${a.name} ---\n${a.text.slice(0, 60000)}`)
    .join('\n\n');

  const messages = [];
  for (const h of history.slice(-cfg.ai.historyTurns)) {
    messages.push({ role: 'user', text: h.prompt });
    messages.push({ role: 'assistant', text: h.answer });
  }
  messages.push({
    role: 'user',
    text: buildUserMessage({ action, question, transcript, hasImage: !!screenshot, attachmentNames: attachments.map((a) => a.name), inlineFiles }),
    attachments: [...(screenshot ? [screenshot] : []), ...binary],
  });
  return complete(config, { system, messages, smart, signal, onText });
}

async function test(config) {
  const started = Date.now();
  let firstToken = 0;
  const res = await complete(config, {
    system: 'You are a connectivity check.',
    messages: [{ role: 'user', text: 'Reply with the single word: ready' }],
    onText: () => {
      if (!firstToken) firstToken = Date.now() - started;
    },
  });
  return { ok: true, model: res.model, reply: res.text.trim().slice(0, 80), firstTokenMs: firstToken, totalMs: Date.now() - started };
}

module.exports = { run, complete, test, providerReady, pickModel, PROVIDER_LABELS };
