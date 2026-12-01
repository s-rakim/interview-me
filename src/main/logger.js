'use strict';
// Tiny file logger. Every line passes through redact() so API keys never land
// on disk — OpenCluely logged the raw Gemini key on every settings save.
const fs = require('fs');
const path = require('path');

let logFile = null;

const SECRET_PATTERNS = [
  /\bAIza[0-9A-Za-z_-]{20,}\b/g, // Google API keys
  /\bAQ\.[0-9A-Za-z_-]{20,}\b/g, // Google "AQ." keys
  /\bsk-[0-9A-Za-z_-]{16,}\b/g, // OpenAI / Anthropic style keys
  /\bgsk_[0-9A-Za-z]{16,}\b/g, // Groq
  /\b[0-9a-f]{40}\b/g, // Deepgram (40 hex)
];

function redact(value) {
  let text = typeof value === 'string' ? value : safeStringify(value);
  for (const re of SECRET_PATTERNS) text = text.replace(re, '[redacted]');
  return text;
}

function safeStringify(value) {
  try {
    return JSON.stringify(value, (k, v) => (/key|token|secret|password/i.test(k) && typeof v === 'string' ? '[redacted]' : v));
  } catch {
    return String(value);
  }
}

function init(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, 'app.log');
    // Keep the log small: rotate once it passes 2 MB.
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) {
      fs.renameSync(logFile, path.join(dir, 'app.old.log'));
    }
  } catch {
    logFile = null;
  }
}

function write(level, scope, message, extra) {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} [${scope}] ${redact(message)}${extra === undefined ? '' : ' ' + redact(extra)}`;
  if (level === 'ERROR') console.error(line);
  else console.log(line);
  if (logFile) {
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch {
      /* ignore */
    }
  }
}

function create(scope) {
  return {
    info: (m, e) => write('INFO', scope, m, e),
    warn: (m, e) => write('WARN', scope, m, e),
    error: (m, e) => write('ERROR', scope, m, e),
    debug: (m, e) => {
      if (process.env.IM_DEBUG) write('DEBUG', scope, m, e);
    },
  };
}

module.exports = { init, create, redact };
