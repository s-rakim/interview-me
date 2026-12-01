'use strict';
// Settings live in <userData>/config.json. API keys live separately in
// <userData>/secrets.json, encrypted with the OS keychain (DPAPI on Windows,
// Keychain on macOS) through Electron's safeStorage. Keys are never sent to
// the renderer — it only learns which ones are set.
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');
const log = require('./logger').create('CONFIG');

const SECRET_NAMES = ['gemini', 'openai', 'anthropic', 'deepgram', 'groq', 'compatible'];

const ENV_NAMES = {
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  deepgram: ['DEEPGRAM_API_KEY'],
  groq: ['GROQ_API_KEY'],
  compatible: ['COMPATIBLE_API_KEY'],
};

const DEFAULTS = {
  ai: {
    provider: 'gemini', // gemini | anthropic | openai | compatible
    models: {
      gemini: 'gemini-3.5-flash-lite',
      anthropic: 'claude-opus-5-5',
      openai: 'gpt-6.1-terra',
      compatible: 'llama3.2-vision',
    },
    // "Smart" toggle in the overlay switches to these for harder questions.
    smartModels: {
      gemini: 'gemini-3.8-flash',
      anthropic: 'claude-opus-5-5',
      openai: 'gpt-6.2-sol',
      compatible: '',
    },
    geminiFallbacks: ['gemini-3.1-flash-lite', 'gemini-3.8-flash'],
    anthropicEffort: 'low', // low keeps live answers fast; raise for hard coding problems
    compatibleBaseUrl: 'http://localhost:11434/v1',
    historyTurns: 4,
  },
  stt: {
    provider: 'auto', // auto | deepgram | groq | openai | gemini | compatible | off
    language: 'en',
    deepgramModel: 'nova-3',
    groqModel: 'whisper-large-v3-turbo',
    openaiModel: 'gpt-transcribe',
    geminiModel: 'gemini-3.5-flash-lite',
    compatibleModel: 'whisper-1',
    captureMic: true,
    captureSystem: true,
    micDeviceId: 'default',
  },
  profile: {
    mode: 'interview', // general | interview | coding | sales | meeting
    context: '',
    customInstructions: '',
    files: [], // [{ id, name, chars, addedAt }] — text lives in <userData>/files/<id>.txt
  },
  ui: {
    stealth: true, // exclude overlay from screen share / recordings
    opacity: 0.97,
    width: 780,
    autoSuggest: true,
    autoNotes: true,
    liveInsights: true,
    launchAtLogin: false,
  },
  hotkeys: {
    assist: 'CommandOrControl+Enter',
    toggle: 'CommandOrControl+\\',
    listen: 'CommandOrControl+Shift+L',
    say: 'CommandOrControl+Shift+Enter',
    reset: 'CommandOrControl+Alt+R',
    region: 'CommandOrControl+Alt+S',
    scrollUp: 'CommandOrControl+Shift+Up',
    scrollDown: 'CommandOrControl+Shift+Down',
    moveUp: 'CommandOrControl+Alt+Up',
    moveDown: 'CommandOrControl+Alt+Down',
    moveLeft: 'CommandOrControl+Alt+Left',
    moveRight: 'CommandOrControl+Alt+Right',
  },
  window: { x: null, y: null },
};

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (isPlainObject(v) && isPlainObject(base?.[k])) out[k] = deepMerge(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

// Minimal .env reader (KEY=VALUE, optional quotes, # comments).
function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[m[1]] = value;
  }
  return out;
}

const PLACEHOLDER = /^(your_|<|xxx|changeme)/i;

class Config {
  constructor() {
    this.dir = app.getPath('userData');
    this.file = path.join(this.dir, 'config.json');
    this.secretsFile = path.join(this.dir, 'secrets.json');
    this.data = DEFAULTS;
    this.secrets = {}; // on-disk form (encrypted)
    this.plain = {}; // decrypted cache, main process only
    this.env = {};
  }

  async load() {
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      if (fs.existsSync(this.file)) this.data = deepMerge(DEFAULTS, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (e) {
      log.warn('config.json unreadable, using defaults', e.message);
    }
    try {
      if (fs.existsSync(this.secretsFile)) this.secrets = JSON.parse(fs.readFileSync(this.secretsFile, 'utf8'));
    } catch (e) {
      log.warn('secrets.json unreadable', e.message);
    }
    // A .env next to package.json (dev) or in userData works as a fallback source of keys.
    this.env = { ...parseEnvFile(path.join(app.getAppPath(), '.env')), ...parseEnvFile(path.join(this.dir, '.env')), ...process.env };
    this.canEncrypt = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
    for (const [name, stored] of Object.entries(this.secrets)) {
      try {
        if (stored.enc && this.canEncrypt) this.plain[name] = (await safeStorage.decryptStringAsync(Buffer.from(stored.value, 'base64'))).result;
        else if (!stored.enc) this.plain[name] = Buffer.from(stored.value, 'base64').toString('utf8');
      } catch (e) {
        log.warn(`could not decrypt ${name} key`, e.message);
      }
    }
    return this;
  }

  get() {
    return this.data;
  }

  save(patch) {
    this.data = deepMerge(this.data, patch || {});
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    return this.data;
  }

  getSecret(name) {
    if (this.plain[name]) return this.plain[name];
    for (const envName of ENV_NAMES[name] || []) {
      const v = this.env[envName];
      if (v && !PLACEHOLDER.test(v)) return v.trim();
    }
    return '';
  }

  async setSecret(name, value) {
    if (!SECRET_NAMES.includes(name)) return;
    const v = (value || '').trim();
    if (!v) {
      delete this.secrets[name];
      delete this.plain[name];
    } else if (this.canEncrypt) {
      this.secrets[name] = { enc: true, value: (await safeStorage.encryptStringAsync(v)).toString('base64') };
      this.plain[name] = v;
    } else {
      // Linux without a keyring: fall back to obfuscated storage and say so.
      log.warn('OS encryption unavailable; storing key base64-encoded only');
      this.secrets[name] = { enc: false, value: Buffer.from(v, 'utf8').toString('base64') };
      this.plain[name] = v;
    }
    fs.writeFileSync(this.secretsFile, JSON.stringify(this.secrets, null, 2));
  }

  keyStatus() {
    return Object.fromEntries(SECRET_NAMES.map((n) => [n, !!this.getSecret(n)]));
  }

  // Pull keys from an existing OpenCluely install's .env so users don't paste them twice.
  async importOpenCluely() {
    const file = path.join(app.getPath('appData'), 'opencluely', '.env');
    const env = parseEnvFile(file);
    const imported = [];
    const take = async (envName, secret) => {
      const v = env[envName];
      if (v && !PLACEHOLDER.test(v) && !this.getSecret(secret)) {
        await this.setSecret(secret, v);
        imported.push(secret);
      }
    };
    await take('GEMINI_API_KEY', 'gemini');
    const whisperBase = env.WHISPER_API_BASE_URL || '';
    if (env.WHISPER_API_KEY) {
      if (/groq\.com/.test(whisperBase)) await take('WHISPER_API_KEY', 'groq');
      else if (!whisperBase || /openai\.com/.test(whisperBase)) await take('WHISPER_API_KEY', 'openai');
    }
    return { found: fs.existsSync(file), file, imported };
  }
}

module.exports = { Config, DEFAULTS, SECRET_NAMES, parseEnvFile };
