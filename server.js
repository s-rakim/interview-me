'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const WebSocket = require('ws');

const logger = require('./src/main/logger');
const { Config, DATA_DIR } = require('./src/main/config');
const { Session } = require('./src/main/session');
const { SpeechManager } = require('./src/main/stt');
const ai = require('./src/main/ai');
const { ACTION_LABELS, MODES, SESSION_QA } = require('./src/main/ai/prompts');
const { FileStore } = require('./src/main/files');
const markdown = require('./src/main/markdown');
const pkg = require('./package.json');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const RENDERER = path.join(ROOT, 'src', 'renderer');
const ASSETS = path.join(ROOT, 'assets');
const KATEX = path.join(ROOT, 'node_modules', 'katex', 'dist');
const VENDOR = {
  'purify.mjs': path.join(ROOT, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs'),
  'hljs.css': path.join(ROOT, 'node_modules', 'highlight.js', 'styles', 'github-dark-dimmed.css'),
};

logger.init(path.join(DATA_DIR, 'logs'));
const log = logger.create('SERVER');

async function main() {
  const config = new Config(DATA_DIR);
  await config.load();

  const sessionsDir = path.join(DATA_DIR, 'sessions');
  const files = new FileStore(path.join(DATA_DIR, 'files'), config, ai);
  let session = new Session(sessionsDir);
  let stt = new SpeechManager(config);
  let listening = false;
  let seq = 0;
  let current = null;
  const clients = new Set();

  function broadcast(channel, payload) {
    const msg = JSON.stringify({ type: 'event', channel, payload });
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    }
  }

  function publicState() {
    return {
      config: config.get(),
      keys: config.keyStatus(),
      files: files.list(),
      stt: stt.describe(),
      aiReady: ai.providerReady(config),
      hotkeyErrors: [],
      modes: Object.fromEntries(Object.entries(MODES).map(([k, v]) => [k, v.label])),
      listening,
      stealthOverride: null,
      platform: process.platform,
      version: pkg.version || '1.0.0',
      paths: { userData: DATA_DIR, sessions: sessionsDir },
      packaged: false,
      webMode: true,
    };
  }

  // -------------------------------------------------------------- insights
  let insightsTimer = null;
  let insightsLineCount = 0;
  let insightsBusy = false;

  function startInsights() {
    stopInsights();
    insightsLineCount = 0;
    insightsTimer = setInterval(() => updateInsights(false), 30000);
  }

  function stopInsights() {
    clearInterval(insightsTimer);
    insightsTimer = null;
  }

  async function updateInsights(force = false) {
    const cfg = config.get();
    if ((!cfg.ui.liveInsights && !force) || insightsBusy || !ai.providerReady(config)) return;
    if (!force && session.lines.length - insightsLineCount < 2) return;
    insightsBusy = true;
    insightsLineCount = session.lines.length;
    try {
      const res = await ai.run(config, { action: 'insights', transcript: session.transcriptText(16000) });
      const m = res.text.match(/\{[\s\S]*\}/);
      if (!m) return;
      const data = JSON.parse(m[0]);
      broadcast('insights', {
        title: String(data.title || '').slice(0, 80),
        summary: (Array.isArray(data.summary) ? data.summary : []).map(String).slice(0, 5),
        actions: (Array.isArray(data.actions) ? data.actions : []).map(String).slice(0, 3),
      });
    } catch (e) {
      log.warn('insights failed', e.message);
    } finally {
      insightsBusy = false;
    }
  }

  // -------------------------------------------------------------------- AI
  async function runAI({ action = 'assist', question = '', useScreen, source = 'user', attachments = [], smart = false, screenshot = null }) {
    if (!ai.providerReady(config)) {
      broadcast('overlay:visibility', { visible: true });
      broadcast('ai:error', { id: 0, message: 'Add an AI API key first: Home → AI models (or set GEMINI_API_KEY in .env).' });
      broadcast('home:tab', { tab: 'models' });
      return 0;
    }
    if (current) current.controller.abort();
    const id = ++seq;
    const controller = new AbortController();
    current = { id, controller, source };
    const cfg = config.get();
    const provider = cfg.ai.provider;
    const image = screenshot && screenshot.data ? screenshot : undefined;
    const wantScreen = !!image || (useScreen ?? (action === 'assist' || action === 'ask'));
    const label = question ? question : ACTION_LABELS[action] || 'Assist';
    attachments = (attachments || []).slice(0, 10);

    broadcast('overlay:visibility', { visible: true });
    broadcast('ai:start', {
      id,
      action,
      label,
      source,
      smart,
      provider: ai.PROVIDER_LABELS[provider],
      model: ai.pickModel(cfg, smart),
      usedScreen: !!image,
      region: !!(image && image.name === 'screen-region.jpg'),
      attachments: attachments.map((a) => a.name),
    });

    let text = '';
    let timer = null;
    let flushedFirst = false;
    const flush = () => {
      timer = null;
      if (current?.id === id) broadcast('ai:delta', { id, html: markdown.render(text) });
    };

    try {
      const history = action === 'ask' ? session.exchanges.map((e) => ({ prompt: e.prompt, answer: e.answer })) : [];
      const started = Date.now();
      const res = await ai.run(config, {
        action,
        question,
        transcript: session.transcriptText(),
        history,
        screenshot: image,
        attachments,
        filesText: files.text(),
        smart,
        signal: controller.signal,
        onText: (d) => {
          text += d;
          if (!flushedFirst) {
            flushedFirst = true;
            flush();
          } else if (!timer) {
            timer = setTimeout(flush, 16);
          }
        },
      });
      clearTimeout(timer);
      text = res.text || text;
      session.addExchange(action, label, text, res.model);
      log.info(`${action} answered`, { model: res.model, ms: Date.now() - started, chars: text.length, screen: !!image });
      if (current?.id === id) {
        broadcast('ai:done', { id, html: markdown.render(text), text, model: res.model, usedScreen: !!image });
        current = null;
      }
    } catch (err) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        broadcast('ai:cancelled', { id });
      } else {
        log.error(`${action} failed`, err.message);
        broadcast('ai:error', { id, message: err.message });
      }
      if (current?.id === id) current = null;
    }
    return id;
  }

  // ------------------------------------------------------------- listening
  const QUESTION_START = /^(what|why|how|when|where|who|which|whose|can you|could you|would you|will you|tell me|walk me|describe|explain|do you|did you|have you|are you|is there|is it|give me|talk (me )?(about|through)|share|so,? (what|how|why))/i;
  function looksLikeQuestion(text) {
    const t = text.trim();
    return t.endsWith('?') || QUESTION_START.test(t) || /\btell me about\b|\bwalk me through\b/i.test(t);
  }
  let suggestTimer = null;
  function maybeAutoSuggest(line) {
    const cfg = config.get();
    if (!cfg.ui.autoSuggest || line.speaker !== 'them') return;
    clearTimeout(suggestTimer);
    if (!looksLikeQuestion(line.text)) return;
    suggestTimer = setTimeout(() => {
      if (current && current.source === 'user') return;
      runAI({ action: 'say', useScreen: cfg.profile.mode === 'coding', source: 'auto' });
    }, 700);
  }

  stt.on('partial', ({ speaker, text }) => broadcast('transcript:partial', { speaker, text }));
  stt.on('final', ({ speaker, text }) => {
    const line = session.addLine(speaker, text);
    if (!line) return;
    broadcast('transcript:final', line);
    maybeAutoSuggest(line);
  });
  let lastSttErr = 0;
  stt.on('error', (err) => {
    if (Date.now() - lastSttErr < 4000) return;
    lastSttErr = Date.now();
    broadcast('stt:error', { message: err.message });
  });

  async function endSession({ notes = true, reason = 'reset' } = {}) {
    const snapshot = session;
    session = new Session(sessionsDir);
    broadcast('session:reset', { reason });
    if (!snapshot.hasContent()) return null;
    const cfg = config.get();
    if (notes && cfg.ui.autoNotes && snapshot.lines.length >= 3 && ai.providerReady(config)) {
      try {
        const res = await ai.run(config, { action: 'notes', transcript: snapshot.transcriptText(60000) });
        snapshot.notes = res.text;
      } catch (e) {
        log.warn('notes generation failed', e.message);
      }
    }
    const file = snapshot.save();
    log.info('session saved', file);
    broadcast('sessions:changed', {});
    if (notes) broadcast('toast', { message: 'Session saved to Home → Sessions' });
    return file;
  }

  // ----------------------------------------------------------- IPC handlers
  const handlers = {
    'state:get': () => publicState(),
    'config:set': async ({ patch, secrets } = {}) => {
      if (patch) config.save(patch);
      if (secrets) {
        for (const [k, v] of Object.entries(secrets)) await config.setSecret(k, v);
      }
      const state = publicState();
      broadcast('config:changed', state);
      return state;
    },
    'config:import-opencluely': async () => {
      const res = await config.importOpenCluely();
      broadcast('config:changed', publicState());
      return res;
    },
    'ai:run': (opts) => runAI(opts || {}),
    'ai:cancel': () => {
      if (current) current.controller.abort();
      return true;
    },
    'ai:test': () => ai.test(config),
    'capture:region': (opts) => {
      broadcast('overlay:visibility', { visible: true });
      broadcast('overlay:region-capture', opts || {});
      return true;
    },
    'insights:refresh': () => updateInsights(true),
    'files:add': async (file) => {
      const entry = await files.add(file);
      broadcast('config:changed', publicState());
      return entry;
    },
    'files:remove': (id) => {
      files.remove(id);
      broadcast('config:changed', publicState());
      return true;
    },
    'session:current': () => ({ lines: session.lines, exchanges: session.exchanges, listening }),
    'session:list': () => Session.list(sessionsDir),
    'session:read': (id) => {
      const safe = String(id).replace(/[^0-9A-Za-z-]/g, '');
      const file = path.join(sessionsDir, `${safe}.json`);
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        ...data,
        notesHtml: data.notes ? markdown.render(data.notes) : '',
        exchanges: data.exchanges.map((e) => ({ ...e, html: markdown.render(e.answer) })),
      };
    },
    'session:delete': (id) => {
      const safe = String(id).replace(/[^0-9A-Za-z-]/g, '');
      for (const ext of ['.json', '.md']) {
        const f = path.join(sessionsDir, safe + ext);
        if (fs.existsSync(f)) fs.rmSync(f);
      }
      broadcast('sessions:changed', {});
      return true;
    },
    'session:open-folder': (id) => {
      fs.mkdirSync(sessionsDir, { recursive: true });
      broadcast('toast', { message: id ? `Saved in ${sessionsDir}/${String(id).replace(/[^0-9A-Za-z-]/g, '')}.md` : `Sessions stored in ${sessionsDir}` });
      return { path: sessionsDir };
    },
    'session:reset': () => endSession({ notes: true }),
    'session:ask': async ({ id, question }) => {
      const all = id === 'all';
      const list = all ? Session.list(sessionsDir).slice(0, 15) : [{ id }];
      let material = '';
      for (const s of list) {
        const safe = String(s.id).replace(/[^0-9A-Za-z-]/g, '');
        const f = path.join(sessionsDir, `${safe}.json`);
        if (!fs.existsSync(f)) continue;
        const d = JSON.parse(fs.readFileSync(f, 'utf8'));
        const transcript = d.lines.map((l) => `${l.speaker === 'me' ? 'Me' : 'Them'}: ${l.text}`).join('\n');
        const answers = d.exchanges.map((e) => `Q: ${e.prompt}\nA: ${e.answer}`).join('\n\n');
        const room = all ? 6000 : 80000;
        material += `\n\n=== Session ${new Date(d.startedAt).toLocaleString()} ===\n${d.notes || ''}\n\nTranscript:\n${transcript.slice(-room)}\n\nAI answers during the session:\n${answers.slice(-room / 2)}`;
      }
      if (!material.trim()) throw new Error('No saved session content to search yet.');
      const res = await ai.complete(config, {
        system: SESSION_QA,
        messages: [{ role: 'user', text: `<sessions>${material}\n</sessions>\n\nQuestion: ${question}` }],
      });
      return { html: markdown.render(res.text), text: res.text, model: res.model };
    },
    'stt:start': () => {
      const info = stt.start();
      listening = true;
      startInsights();
      broadcast('listening', { listening, info });
      return { ...info, captureMic: config.get().stt.captureMic, captureSystem: config.get().stt.captureSystem };
    },
    'stt:stop': async (why) => {
      log.info('listening stopped', { why: why || 'user' });
      stt.stop();
      stopInsights();
      const was = listening;
      listening = false;
      broadcast('listening', { listening });
      if (was) await endSession({ notes: true, reason: 'stopped' });
      return true;
    },
    'listening:set': (on) => {
      listening = !!on;
      broadcast('listening', { listening });
      return true;
    },
    'listen:toggle': () => {
      broadcast('overlay:visibility', { visible: true });
      broadcast('hotkey', { name: 'listen' });
      return true;
    },
    'overlay:hide': () => {
      broadcast('overlay:visibility', { visible: false });
      return true;
    },
    'overlay:show': () => {
      broadcast('overlay:visibility', { visible: true });
      return true;
    },
    'overlay:reset-position': () => {
      broadcast('overlay:reset-position', {});
      broadcast('overlay:visibility', { visible: true });
      return true;
    },
    'overlay:focus': () => {
      broadcast('overlay:visibility', { visible: true });
      broadcast('overlay:focus-input', {});
      return true;
    },
    'home:open': (tab) => {
      broadcast('home:tab', { tab });
      return true;
    },
    'clipboard:write': () => true,
    'shell:open': () => true,
    'app:quit': () => {
      broadcast('toast', { message: 'Running in web mode — close the browser tab when finished.' });
      return true;
    },
  };

  // --------------------------------------------------------------- Express
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.use('/vendor/katex', (req, res) => {
    const rel = (req.path || '').replace(/^\/+/, '');
    const candidate = path.resolve(KATEX, rel);
    if ((rel === 'katex.min.css' || rel.startsWith('fonts/')) && candidate.startsWith(KATEX + path.sep) && fs.existsSync(candidate)) {
      return res.sendFile(candidate);
    }
    return res.status(404).send('Not found');
  });

  app.get('/vendor/:name', (req, res) => {
    const file = VENDOR[req.params.name];
    if (file && fs.existsSync(file)) return res.sendFile(file);
    return res.status(404).send('Not found');
  });

  app.use('/assets', express.static(ASSETS));
  app.use(express.static(RENDERER));

  app.get('/', (_req, res) => res.sendFile(path.join(RENDERER, 'home.html')));

  app.post('/api/ipc', async (req, res) => {
    const { channel, args = [] } = req.body || {};
    const fn = handlers[channel];
    if (!fn) return res.status(404).json({ error: `Unknown channel: ${channel}` });
    try {
      const result = await fn(...args);
      return res.json({ result });
    } catch (err) {
      log.error(`${channel} failed`, err.message);
      return res.json({ result: { error: err.message } });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocket.Server({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.from(data);
        if (buf.length < 2) return;
        const kind = buf[0];
        const speaker = buf[1] === 0 ? 'me' : 'them';
        const payload = buf.subarray(2);
        if (kind === 1) stt.frame(speaker, payload);
        else if (kind === 2) stt.segment(speaker, payload);
        return;
      }
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'send') {
          if (msg.channel === 'audio:frame') stt.frame(msg.args[0], Buffer.from(msg.args[1]));
          else if (msg.channel === 'audio:segment') stt.segment(msg.args[0], Buffer.from(msg.args[1]));
        }
      } catch {
        /* ignore malformed ws frame */
      }
    });
    ws.on('close', () => clients.delete(ws));
  });

  server.listen(PORT, HOST, () => {
    log.info(`InterviewMe web server listening on http://${HOST}:${PORT}`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
