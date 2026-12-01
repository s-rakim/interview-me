'use strict';
// One conversation: transcript lines (Me / Them) plus AI exchanges.
// Saved as JSON + Markdown under <userData>/sessions when it ends.
const fs = require('fs');
const path = require('path');

const HALLUCINATIONS = new Set([
  'thank you', 'thank you.', 'thanks for watching', 'thanks for watching!', 'thank you for watching',
  'you', 'bye', 'bye.', '.', 'okay.', 'subtitles by the amara.org community', 'please subscribe',
]);

// Speech models sometimes describe sounds instead of words: "<noise>",
// "[Music]", "(inaudible)". Strip those; drop the line if nothing is left.
const NON_SPEECH = /[<\[(]\s*(?:noise|silence|music|inaudible|unintelligible|laugh(?:s|ter|ing)?|applause|static|breathing|cough(?:s|ing)?|typing|sigh(?:s)?|crosstalk|no speech|blank[_ ]audio|background[^\])>]*|keyboard[^\])>]*)\s*[>\])]/gi;
function cleanSpeech(s) {
  const t = String(s || '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return '';
  // Noise on the mic also comes back as timestamps ("00:00") or one word
  // repeated ("three three three three"). Nobody says those in a call.
  if (/^[\d\s:.,\-–]+$/.test(t)) return '';
  const words = t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean);
  if (words.length >= 4 && new Set(words).size === 1) return '';
  return t;
}

function normalize(s) {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function similarity(a, b) {
  const A = new Set(normalize(a).split(' ').filter(Boolean));
  const B = new Set(normalize(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common / Math.min(A.size, B.size);
}

class Session {
  constructor(dir) {
    this.dir = dir;
    this.reset();
  }

  reset() {
    this.id = new Date().toISOString().replace(/[:.]/g, '-');
    this.startedAt = Date.now();
    this.lines = [];
    this.exchanges = [];
    this.notes = '';
  }

  // Returns the stored line, or null when it was dropped as noise/echo.
  addLine(speaker, rawText) {
    const text = cleanSpeech(rawText);
    if (!text) return null;
    if (HALLUCINATIONS.has(text.toLowerCase())) return null;
    const now = Date.now();
    // Laptop speakers: the mic re-hears what "Them" just said. Drop near-duplicates.
    if (speaker === 'me') {
      const echo = this.lines.slice(-6).find((l) => l.speaker === 'them' && now - l.t < 8000 && similarity(l.text, text) > 0.75);
      if (echo) return null;
    }
    const line = { speaker, text, t: now };
    this.lines.push(line);
    return line;
  }

  transcriptText(maxChars = 12000) {
    const out = [];
    let used = 0;
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i];
      const row = `${l.speaker === 'me' ? 'Me' : 'Them'}: ${l.text}`;
      if (used + row.length > maxChars) break;
      out.unshift(row);
      used += row.length + 1;
    }
    return out.join('\n');
  }

  addExchange(action, prompt, answer, model) {
    this.exchanges.push({ action, prompt, answer, model, t: Date.now() });
  }

  hasContent() {
    return this.lines.length > 0 || this.exchanges.length > 0;
  }

  toMarkdown() {
    const start = new Date(this.startedAt);
    const md = [`# Session ${start.toLocaleString()}`, ''];
    if (this.notes) md.push(this.notes.trim(), '');
    if (this.lines.length) {
      md.push('## Transcript', '');
      for (const l of this.lines) md.push(`**${l.speaker === 'me' ? 'Me' : 'Them'}** (${new Date(l.t).toLocaleTimeString()}): ${l.text}`, '');
    }
    if (this.exchanges.length) {
      md.push('## AI answers', '');
      for (const e of this.exchanges) md.push(`### ${e.action} — ${new Date(e.t).toLocaleTimeString()}`, '', e.answer.trim(), '');
    }
    return md.join('\n');
  }

  save() {
    if (!this.hasContent()) return null;
    fs.mkdirSync(this.dir, { recursive: true });
    const base = path.join(this.dir, this.id);
    fs.writeFileSync(`${base}.json`, JSON.stringify({ id: this.id, startedAt: this.startedAt, endedAt: Date.now(), notes: this.notes, lines: this.lines, exchanges: this.exchanges }, null, 2));
    fs.writeFileSync(`${base}.md`, this.toMarkdown());
    return `${base}.md`;
  }

  static list(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          const summary = (j.notes.match(/## Summary\s+([\s\S]*?)(\n## |$)/) || [])[1] || '';
          return { id: j.id, startedAt: j.startedAt, endedAt: j.endedAt, lines: j.lines.length, answers: j.exchanges.length, summary: summary.trim().slice(0, 280), md: path.join(dir, f.replace(/\.json$/, '.md')) };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.startedAt - a.startedAt);
  }
}

module.exports = { Session, similarity };
