'use strict';
// Context files (resume, job description, notes...). Text files are read
// as-is. PDFs and images are converted to text once by the configured AI
// model, so later requests only carry cheap text.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EXTRACT_PROMPT } = require('./ai/prompts');

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|rtf|log|py|js|ts|jsx|tsx|java|c|cc|cpp|h|cs|go|rb|rs|php|swift|kt|sql|sh|ps1)$/i;
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_CHARS = 60000;

function isText(name, mime) {
  return TEXT_EXT.test(name) || /^text\//.test(mime) || mime === 'application/json';
}

function supported(name, mime) {
  return isText(name, mime) || mime === 'application/pdf' || /^image\/(png|jpe?g|webp|gif)$/.test(mime);
}

class FileStore {
  constructor(dir, config, ai) {
    this.dir = dir;
    this.config = config;
    this.ai = ai;
  }

  list() {
    return this.config.get().profile.files || [];
  }

  async add({ name, mime, data }) {
    const buf = Buffer.from(data, 'base64');
    if (buf.length > MAX_BYTES) throw new Error(`${name} is larger than 15 MB.`);
    if (!supported(name, mime)) throw new Error(`${name}: only text, Markdown, PDF and image files are supported. Save Word documents as PDF first.`);
    let text;
    if (isText(name, mime)) {
      text = buf.toString('utf8');
    } else {
      if (!this.ai.providerReady(this.config)) throw new Error('Add an AI key first — PDFs and images are converted to text by your AI model.');
      const res = await this.ai.complete(this.config, {
        system: 'You convert documents to faithful plain text.',
        messages: [{ role: 'user', text: EXTRACT_PROMPT, attachments: [{ mime, data, name }] }],
        maxTokens: 16000,
      });
      text = res.text;
    }
    text = text.replace(/\u0000/g, '').trim();
    if (!text) throw new Error(`No text could be read from ${name}.`);
    fs.mkdirSync(this.dir, { recursive: true });
    const id = crypto.randomBytes(6).toString('hex');
    fs.writeFileSync(path.join(this.dir, `${id}.txt`), text);
    const entry = { id, name, chars: text.length, addedAt: Date.now() };
    this.config.save({ profile: { files: [...this.list(), entry] } });
    return entry;
  }

  remove(id) {
    const safe = String(id).replace(/[^0-9a-f]/g, '');
    const f = path.join(this.dir, `${safe}.txt`);
    if (fs.existsSync(f)) fs.rmSync(f);
    this.config.save({ profile: { files: this.list().filter((x) => x.id !== safe) } });
  }

  // All file text for the system prompt, capped so prompts stay fast.
  text() {
    const parts = [];
    let used = 0;
    for (const f of this.list()) {
      const p = path.join(this.dir, `${f.id}.txt`);
      if (!fs.existsSync(p)) continue;
      const body = fs.readFileSync(p, 'utf8');
      const room = MAX_TOTAL_CHARS - used;
      if (room <= 200) break;
      const chunk = body.slice(0, room);
      parts.push(`--- ${f.name} ---\n${chunk}`);
      used += chunk.length;
    }
    return parts.join('\n\n');
  }
}

module.exports = { FileStore, supported, isText };
