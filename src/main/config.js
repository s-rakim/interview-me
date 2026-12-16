'use strict';
// Settings live in <userData>/config.json. API keys live separately in
// <userData>/secrets.json, encrypted with the OS keychain (DPAPI on Windows,
// Keychain on macOS) through Electron's safeStorage. Keys are never sent to
// the renderer — it only learns which ones are set.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const log = require('./logger').create('CONFIG');

let electronApp = null;
let electronSafeStorage = null;
if (process.versions.electron) {
  try {
    const electron = require('electron');
    electronApp = electron.app;
    electronSafeStorage = electron.safeStorage;
  } catch {
    /* fallback to Node.js storage */
  }
}

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const DATA_DIR = electronApp
  ? electronApp.getPath('userData')
  : (process.env.INTERVIEWME_DATA_DIR || path.join(ROOT_DIR, '.data'));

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
      gemini: 'gemini-4-hydrogen',
      anthropic: 'claude-opus-5-5',
      openai: 'gpt-6.1-terra',
      compatible: 'llama3.2-vision',
    },
    // "Smart" toggle in the overlay switches to deeper reasoning.
    smartModels: {
      gemini: 'gemini-4-hydrogen',
      anthropic: 'claude-opus-5-5',
      openai: 'gpt-6.2-sol',
      compatible: '',
    },
    geminiFallbacks: ['gemini-3.5-flash-lite'],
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
    geminiModel: 'gemini-3.5-transcribe',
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
  constructor(dir = DATA_DIR) {
    this.dir = dir;
    this.file = path.join(this.dir, 'config.json');
    this.secretsFile = path.join(this.dir, 'secrets.json');
    this.keyFile = path.join(this.dir, '.key');
    this.data = DEFAULTS;
    this.secrets = {}; // on-disk form (encrypted)
    this.plain = {}; // decrypted cache, server process only
    this.env = {};
    this.localKey = null;
  }

  _ensureLocalKey() {
    if (this.localKey) return this.localKey;
    try {
      if (fs.existsSync(this.keyFile)) {
        this.localKey = Buffer.from(fs.readFileSync(this.keyFile, 'utf8').trim(), 'hex');
      } else {
        this.localKey = crypto.randomBytes(32);
        fs.writeFileSync(this.keyFile, this.localKey.toString('hex'), { mode: 0o600 });
      }
      return this.localKey.length === 32 ? this.localKey : null;
    } catch {
      return null;
    }
  }

  async load() {
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      if (fs.existsSync(this.file)) {
        this.data = deepMerge(DEFAULTS, JSON.parse(fs.readFileSync(this.file, 'utf8')));
        const OLD_GEMINI = new Set(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.1-pro-preview']);
        let migrated = false;
        if (OLD_GEMINI.has(this.data.ai?.models?.gemini)) {
          this.data.ai.models.gemini = DEFAULTS.ai.models.gemini;
          migrated = true;
        }
        if (OLD_GEMINI.has(this.data.ai?.smartModels?.gemini)) {
          this.data.ai.smartModels.gemini = DEFAULTS.ai.smartModels.gemini;
          migrated = true;
        }
        if (OLD_GEMINI.has(this.data.stt?.geminiModel)) {
          this.data.stt.geminiModel = DEFAULTS.stt.geminiModel;
          migrated = true;
        }
        if (migrated) fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
      }
    } catch (e) {
      log.warn('config.json unreadable, using defaults', e.message);
    }
    try {
      if (fs.existsSync(this.secretsFile)) this.secrets = JSON.parse(fs.readFileSync(this.secretsFile, 'utf8'));
    } catch (e) {
      log.warn('secrets.json unreadable', e.message);
    }
    // A .env at repo root or in userData works as a fallback source of keys.
    const appBase = electronApp ? electronApp.getAppPath() : ROOT_DIR;
    this.env = { ...parseEnvFile(path.join(appBase, '.env')), ...parseEnvFile(path.join(this.dir, '.env')), ...process.env };
    if (electronSafeStorage) {
      this.canEncrypt = await electronSafeStorage.isAsyncEncryptionAvailable().catch(() => false);
      for (const [name, stored] of Object.entries(this.secrets)) {
        try {
          if (stored.enc && this.canEncrypt) {
            this.plain[name] = (await electronSafeStorage.decryptStringAsync(Buffer.from(stored.value, 'base64'))).result;
          } else if (!stored.enc && stored.value) {
            this.plain[name] = Buffer.from(stored.value, 'base64').toString('utf8');
          }
        } catch (e) {
          log.warn(`could not decrypt ${name} key`, e.message);
        }
      }
    } else {
      this.canEncrypt = !!this._ensureLocalKey();
      for (const [name, stored] of Object.entries(this.secrets)) {
        try {
          if (stored.enc && stored.iv && stored.tag && this.localKey) {
            const decipher = crypto.createDecipheriv('aes-256-gcm', this.localKey, Buffer.from(stored.iv, 'base64'));
            decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
            this.plain[name] = Buffer.concat([decipher.update(Buffer.from(stored.value, 'base64')), decipher.final()]).toString('utf8');
          } else if (!stored.enc && stored.value) {
            this.plain[name] = Buffer.from(stored.value, 'base64').toString('utf8');
          }
        } catch (e) {
          log.warn(`could not decrypt ${name} key`, e.message);
        }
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
    } else if (electronSafeStorage && this.canEncrypt) {
      this.secrets[name] = { enc: true, value: (await electronSafeStorage.encryptStringAsync(v)).toString('base64') };
      this.plain[name] = v;
    } else if (!electronSafeStorage && this.canEncrypt && this.localKey) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.localKey, iv);
      const enc = Buffer.concat([cipher.update(v, 'utf8'), cipher.final()]);
      this.secrets[name] = { enc: true, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), value: enc.toString('base64') };
      this.plain[name] = v;
    } else {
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
    const candidates = [
      ...(electronApp ? [path.join(electronApp.getPath('appData'), 'opencluely', '.env')] : []),
      path.join(os.homedir(), '.config', 'opencluely', '.env'),
      path.join(os.homedir(), '.opencluely', '.env'),
    ];
    const file = candidates.find((p) => fs.existsSync(p)) || candidates[0];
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

module.exports = { Config, DEFAULTS, SECRET_NAMES, parseEnvFile, DATA_DIR };
