import DOMPurify from '/vendor/purify.mjs';
import { hydrateIcons, icon, prettyKey } from '/icons.js';

const api = window.api;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sanitize = (html) => DOMPurify.sanitize(html);
if (api.platform === 'darwin') document.body.classList.add('mac');

let ST = null; // latest public state from main
let sessions = [];
let selectedSession = null;

// ---------------------------------------------------------------- catalogs
const PROVIDERS = {
  gemini: { name: 'Gemini', blurb: 'Fastest + recommended.', key: 'gemini', keyUrl: 'https://aistudio.google.com/app/apikey', models: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] },
  anthropic: { name: 'Claude', blurb: 'Best for coding and reasoning.', key: 'anthropic', keyUrl: 'https://platform.claude.com/settings/keys', models: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'] },
  openai: { name: 'OpenAI', blurb: 'GPT models.', key: 'openai', keyUrl: 'https://platform.openai.com/api-keys', models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'] },
  compatible: { name: 'Local / other', blurb: 'Ollama, LM Studio, OpenRouter, Groq…', key: 'compatible', models: ['llama3.2-vision', 'qwen2.5vl', 'gemma3', 'llava'] },
};
const STT = {
  auto: { name: 'Automatic', blurb: 'Best one you have a key for' },
  deepgram: { name: 'Deepgram', blurb: 'Real-time words as people talk. Best live.', key: 'deepgram', keyUrl: 'https://console.deepgram.com/', modelKey: 'deepgramModel', models: ['nova-3', 'nova-3-general', 'nova-2'] },
  groq: { name: 'Groq Whisper', blurb: 'Very cheap, ~1 s after each sentence.', key: 'groq', keyUrl: 'https://console.groq.com/keys', modelKey: 'groqModel', models: ['whisper-large-v3-turbo', 'whisper-large-v3'] },
  openai: { name: 'OpenAI', blurb: 'gpt-transcribe, per sentence.', key: 'openai', keyUrl: 'https://platform.openai.com/api-keys', modelKey: 'openaiModel', models: ['gpt-transcribe'] },
  gemini: { name: 'Gemini', blurb: 'Uses your Gemini key. No extra signup.', key: 'gemini', modelKey: 'geminiModel', models: ['gemini-3.5-transcribe', 'gemini-4-hydrogen'] },
  compatible: { name: 'Local Whisper', blurb: 'Any OpenAI-compatible server.', modelKey: 'compatibleModel', models: ['whisper-1', 'Systran/faster-whisper-large-v3'] },
  off: { name: 'Off', blurb: 'No transcription' },
};
const MODE_BLURBS = {
  general: 'Anything on screen',
  interview: 'Behavioral & HR rounds',
  coding: 'LeetCode, system design',
  sales: 'Objections, discovery',
  meeting: 'Follow along, notes',
};
const HOTKEYS = [
  ['assist', 'Assist / send', 'Answer what is on screen, or send what you typed'],
  ['say', 'What should I say?', 'Suggest your reply to the last question'],
  ['toggle', 'Show / hide overlay', ''],
  ['listen', 'Start / stop listening', ''],
  ['region', 'Ask about a screen region', 'Drag a box around what you want help with'],
  ['reset', 'New session', 'Save the current session and start fresh'],
  ['scrollUp', 'Scroll answer up', 'Page back through a long answer'],
  ['scrollDown', 'Scroll answer down', 'Page forward through a long answer'],
  ['moveUp', 'Move overlay up', ''],
  ['moveDown', 'Move overlay down', ''],
  ['moveLeft', 'Move overlay left', ''],
  ['moveRight', 'Move overlay right', ''],
];

// ------------------------------------------------------------------ utils
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
async function save(patch, secrets) {
  const res = await api.invoke('config:set', { patch, secrets });
  if (res?.error) toast(res.error, 4000);
  else applyState(res);
  return res;
}
const debouncers = {};
function saveLater(key, patchFn, ms = 600) {
  clearTimeout(debouncers[key]);
  debouncers[key] = setTimeout(() => save(patchFn()), ms);
}
function fmtDate(t) {
  const d = new Date(t);
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function fmtDuration(a, b) {
  const m = Math.max(1, Math.round((b - a) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const pk = (a) => prettyKey(a, api.platform);

// --------------------------------------------------------------- navigation
function showTab(tab) {
  document.querySelectorAll('.nav[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach((s) => (s.hidden = s.dataset.tab !== tab));
  if (tab === 'sessions' || tab === 'home') loadSessions();
  if (tab === 'audio') loadMics();
  document.querySelector('.main').scrollTop = 0;
}
document.querySelectorAll('.nav[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) showTab(g.dataset.goto);
});
api.on('home:tab', ({ tab }) => showTab(tab === 'home' ? 'home' : tab));
$('quitBtn').addEventListener('click', () => api.invoke('app:quit'));

// --------------------------------------------------------------------- home
const stealthOn = () => (ST.stealthOverride === false ? false : !!ST.config.ui.stealth);
function renderHome() {
  const c = ST.config;
  $('setupBanner').hidden = ST.aiReady;
  $('hotkeyBanner').hidden = !ST.hotkeyErrors.length;
  $('hotkeyBanner').innerHTML = `${icon('keyboard')}<div><b>Some shortcuts could not be registered:</b> ${esc(ST.hotkeyErrors.join('; '))}</div><button class="btn small" data-goto="shortcuts">Change</button>`;
  const start = $('startBtn');
  start.classList.toggle('recording', ST.listening);
  start.innerHTML = ST.listening ? `${icon('stop', 18)}<span>Stop listening</span>` : `${icon('mic', 18)}<span>Start listening</span>`;
  $('heroTitle').textContent = ST.listening ? 'Listening…' : 'Ready when you are';
  $('tbStatus').innerHTML = ST.listening ? '<span class="dot"></span>Listening' : '';

  const p = c.ai.provider;
  const stt = ST.stt;
  $('statusGrid').innerHTML = [
    stat('models', 'cpu', 'AI', ST.aiReady ? c.ai.models[p] : 'Not set up', ST.aiReady ? `${PROVIDERS[p].name} · Smart: ${c.ai.smartModels[p] || '—'}` : 'Add an API key', ST.aiReady),
    stat('audio', 'wave', 'Transcription', stt.provider ? `${STT[stt.provider]?.name || stt.provider}` : 'Not set up', stt.provider ? `${stt.model || ''} · ${stt.mode === 'stream' ? 'live' : 'per sentence'}` : 'Add a key', !!stt.provider),
    stat('general', 'shield', 'Undetectable', stealthOn() ? 'On' : 'Off', stealthOn() ? 'Hidden from screen share' : ST.stealthOverride === false ? 'Off for this run (--no-stealth)' : 'Visible in screen share', stealthOn()),
    stat('personalize', 'user', 'Mode', ST.modes[c.profile.mode], `${c.profile.files.length} file${c.profile.files.length === 1 ? '' : 's'} · ${c.profile.context ? 'background set' : 'no background yet'}`, true),
  ].join('');

  $('cheatSheet').innerHTML = HOTKEYS.slice(0, 6)
    .map(([k, label]) => `<span>${esc(label)}</span><kbd>${esc(pk(c.hotkeys[k]))}</kbd>`)
    .join('');

  const side = $('sideUndetect');
  side.className = `undetect ${stealthOn() ? 'on' : ''}`;
  side.innerHTML = `${icon('shield', 14)}${stealthOn() ? 'Undetectable on' : 'Undetectable off'}`;
}
function stat(goto, ic, k, v, s, ok) {
  return `<div class="stat" data-goto="${goto}"><div class="k">${icon(ic, 13)}${esc(k)}</div><div class="v ${ok ? '' : 'bad'}">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;
}
$('startBtn').addEventListener('click', () => api.invoke('listen:toggle'));
$('assistNowBtn').addEventListener('click', () => api.invoke('ai:run', { action: 'assist' }));
$('showOverlayBtn').addEventListener('click', () => api.invoke('overlay:show'));
api.on('listening', ({ listening }) => {
  ST.listening = listening;
  renderHome();
});

// ----------------------------------------------------------------- sessions
async function loadSessions() {
  sessions = (await api.invoke('session:list')) || [];
  if (sessions.error) sessions = [];
  $('recentList').innerHTML = sessions.length
    ? sessions
        .slice(0, 4)
        .map((s) => `<button class="recent-item" data-open="${s.id}"><b>${esc(fmtDate(s.startedAt))}</b><span>${esc(s.summary || `${s.lines} transcript lines · ${s.answers} answers`)}</span></button>`)
        .join('')
    : '<p class="hint">No sessions yet. Start listening on your next call and your notes will show up here.</p>';
  $('sessionList').innerHTML = sessions.length
    ? sessions
        .map(
          (s) => `<button class="s-item ${selectedSession === s.id ? 'active' : ''}" data-open="${s.id}">
            <b>${esc(fmtDate(s.startedAt))}</b>
            <span class="meta">${fmtDuration(s.startedAt, s.endedAt)} · ${s.lines} lines · ${s.answers} answers</span>
            ${s.summary ? `<span class="sum">${esc(s.summary)}</span>` : ''}
          </button>`,
        )
        .join('')
    : '<p class="hint">No sessions yet.</p>';
}
api.on('sessions:changed', loadSessions);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-open]');
  if (b) openSession(b.dataset.open);
});

async function openSession(id) {
  showTab('sessions');
  selectedSession = id;
  loadSessions();
  const d = await api.invoke('session:read', id);
  if (!d || d.error) return toast(d?.error || 'Could not open session');
  const detail = $('sessionDetail');
  detail.innerHTML = `
    <div class="d-head">
      <div><h3>${esc(fmtDate(d.startedAt))}</h3><span class="hint">${fmtDuration(d.startedAt, d.endedAt)} · ${d.lines.length} lines · ${d.exchanges.length} answers</span></div>
      <div class="row"><button class="btn small" id="dOpen">${icon('external', 14)}Open file</button><button class="btn small danger" id="dDelete">${icon('trash', 14)}Delete</button></div>
    </div>
    <div class="d-tabs"><button data-d="notes" class="active">Notes</button><button data-d="transcript">Transcript</button><button data-d="answers">AI answers</button></div>
    <div class="d-body" id="dBody"></div>
    <form class="ask-bar d-ask" id="dAsk">${icon('sparkles')}<input placeholder="Ask about this session…" id="dAskInput" /><button class="btn primary small">Ask</button></form>
    <div class="ask-answer md" id="dAnswer" hidden></div>`;
  const body = $('dBody');
  const views = {
    notes: () => (d.notesHtml ? `<div class="md">${sanitize(d.notesHtml)}</div>` : '<p class="hint">No notes were written for this session (it was short, or notes are turned off).</p>'),
    transcript: () =>
      d.lines.length
        ? d.lines.map((l) => `<div class="t-line ${l.speaker}"><span class="tm">${new Date(l.t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</span><span class="who">${l.speaker === 'me' ? 'Me' : 'Them'}</span><span>${esc(l.text)}</span></div>`).join('')
        : '<p class="hint">No transcript.</p>',
    answers: () =>
      d.exchanges.length
        ? d.exchanges.map((x) => `<div class="qa"><div class="q">${esc(x.prompt)} · ${esc(x.model || '')}</div><div class="md">${x.html ? sanitize(x.html) : esc(x.answer)}</div></div>`).join('')
        : '<p class="hint">No AI answers in this session.</p>',
  };
  const setD = (k) => {
    detail.querySelectorAll('.d-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.d === k));
    body.innerHTML = views[k]();
  };
  setD('notes');
  detail.querySelector('.d-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-d]');
    if (b) setD(b.dataset.d);
  });
  $('dOpen').addEventListener('click', () => api.invoke('session:open-folder', id));
  $('dDelete').addEventListener('click', async () => {
    if (!confirm('Delete this session permanently? Its notes and transcript cannot be recovered.')) return;
    await api.invoke('session:delete', id);
    selectedSession = null;
    detail.innerHTML = `<div class="empty-state">${icon('history', 28)}<p>Session deleted.</p></div>`;
    loadSessions();
  });
  $('dAsk').addEventListener('submit', (e) => {
    e.preventDefault();
    askSessions(id, $('dAskInput').value, $('dAnswer'));
  });
}

async function askSessions(id, question, out) {
  if (!question.trim()) return;
  out.hidden = false;
  out.innerHTML = '<span class="spinner"></span> Thinking…';
  const res = await api.invoke('session:ask', { id, question });
  out.innerHTML = res?.error ? `<p class="bad">${esc(res.error)}</p>` : sanitize(res.html);
}
$('askAllForm').addEventListener('submit', (e) => {
  e.preventDefault();
  askSessions('all', $('askAllInput').value, $('askAllAnswer'));
});
$('openSessionsFolder').addEventListener('click', () => api.invoke('session:open-folder'));

// -------------------------------------------------------------- personalize
function renderPersonalize() {
  const c = ST.config;
  $('modeGrid').innerHTML = Object.entries(ST.modes)
    .map(([k, v]) => `<button class="mode ${k === c.profile.mode ? 'active' : ''}" data-mode="${k}"><b>${esc(v)}</b><span>${esc(MODE_BLURBS[k] || '')}</span></button>`)
    .join('');
  if (document.activeElement !== $('contextInput')) $('contextInput').value = c.profile.context || '';
  if (document.activeElement !== $('instructionsInput')) $('instructionsInput').value = c.profile.customInstructions || '';
  renderFiles();
}
$('modeGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (b) save({ profile: { mode: b.dataset.mode } });
});
$('contextInput').addEventListener('input', () => saveLater('ctx', () => ({ profile: { context: $('contextInput').value } })));
$('instructionsInput').addEventListener('input', () => saveLater('ins', () => ({ profile: { customInstructions: $('instructionsInput').value } })));

let uploading = [];
function renderFiles() {
  const files = ST.config.profile.files || [];
  const total = files.reduce((n, f) => n + f.chars, 0);
  $('filesHint').textContent = files.length ? `${files.length} file${files.length > 1 ? 's' : ''} · ${(total / 1000).toFixed(1)}k characters${total > 60000 ? ' (first 60k used)' : ''}` : '';
  $('fileList').innerHTML =
    uploading.map((n) => `<div class="file busy"><span class="spinner"></span><span class="name">${esc(n)}</span><span class="meta">Reading…</span></div>`).join('') +
    files
      .map((f) => `<div class="file">${icon('file')}<span class="name">${esc(f.name)}</span><span class="meta">${(f.chars / 1000).toFixed(1)}k chars · ${new Date(f.addedAt).toLocaleDateString()}</span><button class="btn small ghost" data-remove="${f.id}">${icon('trash', 14)}</button></div>`)
      .join('');
}
$('fileList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-remove]');
  if (!b) return;
  await api.invoke('files:remove', b.dataset.remove);
});
function fileToPayload(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    r.onload = () => {
      const url = String(r.result);
      resolve({ name: file.name, mime: file.type || 'text/plain', data: url.slice(url.indexOf(',') + 1) });
    };
    r.readAsDataURL(file);
  });
}
async function uploadFiles(list) {
  for (const f of [...list]) {
    if (f.size > 15 * 1024 * 1024) {
      toast(`${f.name} is over 15 MB`);
      continue;
    }
    uploading.push(f.name);
    renderFiles();
    try {
      const res = await api.invoke('files:add', await fileToPayload(f));
      if (res?.error) toast(res.error, 5000);
      else toast(`Added ${f.name}`);
    } catch (e) {
      toast(`Could not read ${f.name}`);
    } finally {
      uploading = uploading.filter((n) => n !== f.name);
      renderFiles();
    }
  }
}
const dz = $('dropzone');
$('ctxFileInput').addEventListener('change', (e) => {
  uploadFiles(e.target.files);
  e.target.value = '';
});
dz.addEventListener('dragover', (e) => {
  e.preventDefault();
  dz.classList.add('over');
});
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', (e) => {
  e.preventDefault();
  dz.classList.remove('over');
  uploadFiles(e.dataTransfer.files);
});

// ------------------------------------------------------------------ models
let viewProvider = null;
function keyField(name, label, url) {
  const set = ST.keys[name];
  const link = url
    ? api.isWeb
      ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Get a key ${icon('external', 12)}</a>`
      : `<button class="link" type="button" data-url="${esc(url)}">Get a key ${icon('external', 12)}</button>`
    : '';
  return `<div class="field">
    <label>${esc(label)} ${link}</label>
    <div class="inline">
      <input type="password" data-key="${name}" placeholder="${set ? '•••••••••••• saved (paste a new key to replace)' : 'Paste your API key'}" autocomplete="off" spellcheck="false" />
      <button class="btn" type="button" data-savekey="${name}">Save</button>
      ${set ? `<button class="btn ghost" type="button" data-clearkey="${name}">Remove</button>` : ''}
    </div>
    ${set ? `<span class="key-state">${icon('check', 12)} Key saved and encrypted</span>` : ''}
  </div>`;
}
function modelField(id, label, value, options, hint = '') {
  return `<div class="field"><label>${esc(label)}</label>
    <input list="dl-${id}" data-model="${id}" value="${esc(value || '')}" spellcheck="false" />
    <datalist id="dl-${id}">${options.map((o) => `<option value="${esc(o)}"></option>`).join('')}</datalist>
    ${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
}
function renderModels() {
  const c = ST.config;
  const active = c.ai.provider;
  viewProvider = viewProvider || active;
  $('providerGrid').innerHTML = Object.entries(PROVIDERS)
    .map(([k, p]) => `<button class="prov ${k === viewProvider ? 'active' : ''}" data-prov="${k}"><b>${esc(p.name)}</b><span>${esc(p.blurb)}</span>${k === active ? '<span class="keyed">● In use</span>' : ST.keys[p.key] ? '<span class="keyed">key saved</span>' : ''}</button>`)
    .join('');
  const p = PROVIDERS[viewProvider];
  let html = `<div class="panel-head"><h3>${esc(p.name)}</h3>${viewProvider === active ? '<span class="key-state">Answering with this provider</span>' : `<button class="btn primary small" id="useProv">Use ${esc(p.name)}</button>`}</div>`;
  if (viewProvider === 'compatible') {
    html += `<div class="field"><label>Base URL</label><input data-cfg="compatibleBaseUrl" value="${esc(c.ai.compatibleBaseUrl)}" spellcheck="false" /><span class="hint">Ollama: http://localhost:11434/v1 · LM Studio: http://localhost:1234/v1 · OpenRouter: https://openrouter.ai/api/v1</span></div>`;
    html += keyField('compatible', 'API key (optional for local servers)');
  } else {
    html += keyField(p.key, 'API key', p.keyUrl);
  }
  html += modelField(viewProvider, 'Model', c.ai.models[viewProvider], p.models, 'Used for every answer. Pick from the list or type any model ID.');
  html += modelField(`smart-${viewProvider}`, 'Smart model', c.ai.smartModels[viewProvider], p.models, 'Used when the Smart toggle in the overlay is on.');
  if (viewProvider === 'anthropic') {
    html += `<div class="field"><label>Effort (speed vs. depth)</label><select data-cfg="anthropicEffort">${['low', 'medium', 'high'].map((e) => `<option ${c.ai.anthropicEffort === e ? 'selected' : ''}>${e}</option>`).join('')}</select><span class="hint">Low is best for live answers. Smart mode uses medium.</span></div>`;
  }
  $('providerPanel').innerHTML = html;
}
$('providerGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-prov]');
  if (!b) return;
  viewProvider = b.dataset.prov;
  renderModels();
});
document.addEventListener('click', async (e) => {
  const use = e.target.closest('#useProv');
  if (use) return save({ ai: { provider: viewProvider } });
  const sk = e.target.closest('[data-savekey]');
  if (sk) {
    const name = sk.dataset.savekey;
    const input = document.querySelector(`input[data-key="${name}"]`);
    if (!input.value.trim()) return toast('Paste a key first');
    await save(null, { [name]: input.value.trim() });
    toast('Key saved');
    return;
  }
  const ck = e.target.closest('[data-clearkey]');
  if (ck) {
    await save(null, { [ck.dataset.clearkey]: '' });
    toast('Key removed');
    return;
  }
  const u = e.target.closest('[data-url]');
  if (u) api.invoke('shell:open', u.dataset.url);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input[data-key]')) document.querySelector(`[data-savekey="${e.target.dataset.key}"]`)?.click();
});
document.addEventListener('change', (e) => {
  const m = e.target.closest('[data-model]');
  if (m) {
    const id = m.dataset.model;
    const value = m.value.trim();
    if (id.startsWith('smart-')) save({ ai: { smartModels: { [id.slice(6)]: value } } });
    else if (id.startsWith('stt-')) save({ stt: { [id.slice(4)]: value } });
    else save({ ai: { models: { [id]: value } } });
    return;
  }
  const c = e.target.closest('[data-cfg]');
  if (c) save({ ai: { [c.dataset.cfg]: c.value.trim() } });
});
$('testBtn').addEventListener('click', async () => {
  const out = $('testResult');
  out.innerHTML = '<span class="spinner"></span> Testing…';
  const r = await api.invoke('ai:test');
  out.innerHTML = r?.error ? `<span class="bad">${esc(r.error)}</span>` : `<span class="ok">${icon('check', 12)} ${esc(r.model)} replied “${esc(r.reply)}” · first token ${r.firstTokenMs} ms</span>`;
});
$('importBtn').addEventListener('click', async () => {
  const r = await api.invoke('config:import-opencluely');
  if (r?.error) return toast(r.error);
  if (!r.found) return toast('No OpenCluely settings found on this computer');
  toast(r.imported.length ? `Imported: ${r.imported.join(', ')}` : 'Nothing new to import (keys already set)', 3500);
});

// ------------------------------------------------------------------- audio
function renderAudio() {
  const c = ST.config.stt;
  const resolved = ST.stt.provider;
  $('sttGrid').innerHTML = Object.entries(STT)
    .map(([k, p]) => `<button class="prov ${k === c.provider ? 'active' : ''}" data-stt="${k}"><b>${esc(p.name)}</b><span>${esc(p.blurb)}</span>${k !== 'auto' && k === resolved ? '<span class="keyed">● In use</span>' : p.key && ST.keys[p.key] ? '<span class="keyed">key saved</span>' : ''}</button>`)
    .join('');
  const show = c.provider === 'auto' ? resolved : c.provider;
  let html = '';
  if (c.provider === 'auto') html += `<p class="hint">Automatic picks Deepgram, then Groq, then OpenAI, then Gemini, depending on which keys you have. Currently: <b>${esc(resolved ? STT[resolved].name : 'none')}</b>.</p>`;
  const meta = STT[show];
  if (meta?.key && meta.key !== 'gemini' && meta.key !== 'openai') html += keyField(meta.key, `${meta.name} API key`, meta.keyUrl);
  if (meta?.key === 'gemini' || meta?.key === 'openai') html += `<p class="hint">Uses the ${meta.name} key from AI models${ST.keys[meta.key] ? ' (saved)' : ' (not set yet)'}.</p>`;
  if (!resolved && c.provider === 'auto') html += keyField('deepgram', 'Deepgram API key (recommended for live transcripts)', STT.deepgram.keyUrl) + keyField('groq', 'or Groq API key (cheapest)', STT.groq.keyUrl);
  if (meta?.modelKey) html += modelField(`stt-${meta.modelKey}`, 'Model', c[meta.modelKey], meta.models);
  if (show === 'compatible') html += `<p class="hint">Uses the base URL from AI models → Local / other (${esc(ST.config.ai.compatibleBaseUrl)}).</p>`;
  html += `<div class="field"><label>Language</label><select id="langSelect">${[['en', 'English'], ['auto', 'Auto-detect / multilingual'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['ar', 'Arabic'], ['ru', 'Russian'], ['it', 'Italian'], ['nl', 'Dutch']]
    .map(([v, l]) => `<option value="${v}" ${c.language === v ? 'selected' : ''}>${l}</option>`)
    .join('')}</select></div>`;
  $('sttFields').innerHTML = html;
  $('langSelect').addEventListener('change', (e) => save({ stt: { language: e.target.value } }));
  $('micToggle').checked = c.captureMic;
  $('sysToggle').checked = c.captureSystem;
  $('autoSuggestToggle').checked = ST.config.ui.autoSuggest;
  $('insightsToggle').checked = ST.config.ui.liveInsights;
  $('notesToggle').checked = ST.config.ui.autoNotes;
}
$('sttGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-stt]');
  if (b) save({ stt: { provider: b.dataset.stt } });
});
$('micToggle').addEventListener('change', (e) => save({ stt: { captureMic: e.target.checked } }));
$('sysToggle').addEventListener('change', (e) => save({ stt: { captureSystem: e.target.checked } }));
$('autoSuggestToggle').addEventListener('change', (e) => save({ ui: { autoSuggest: e.target.checked } }));
$('insightsToggle').addEventListener('change', (e) => save({ ui: { liveInsights: e.target.checked } }));
$('notesToggle').addEventListener('change', (e) => save({ ui: { autoNotes: e.target.checked } }));

async function loadMics() {
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    const cur = ST?.config.stt.micDeviceId || 'default';
    $('micSelect').innerHTML = [`<option value="default">System default microphone</option>`]
      .concat(devices.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === cur ? 'selected' : ''}>${esc(d.label || `Microphone ${i + 1}`)}</option>`))
      .join('');
  } catch {
    /* ignore */
  }
}
$('micSelect').addEventListener('change', (e) => save({ stt: { micDeviceId: e.target.value } }));
let micTest = null;
$('micTestBtn').addEventListener('click', async () => {
  if (micTest) {
    micTest.stop();
    micTest = null;
    $('micTestBtn').innerHTML = `${icon('mic')}Test mic`;
    $('micLevel').style.width = '0';
    return;
  }
  try {
    const id = $('micSelect').value;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: id && id !== 'default' ? { deviceId: { exact: id } } : true });
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let raf;
    const loop = () => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (const v of buf) s += v * v;
      $('micLevel').style.width = `${Math.min(100, Math.sqrt(s / buf.length) * 400)}%`;
      raf = requestAnimationFrame(loop);
    };
    loop();
    micTest = { stop: () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ctx.close(); } };
    $('micTestBtn').innerHTML = `${icon('stop')}Stop test`;
    loadMics(); // labels become visible after permission
  } catch (err) {
    toast(`Microphone error: ${err.message}`, 4000);
  }
});

// --------------------------------------------------------------- shortcuts
let recordingKey = null;
const DEFAULT_KEYS = {
  assist: 'CommandOrControl+Enter', toggle: 'CommandOrControl+\\', listen: 'CommandOrControl+Shift+L', say: 'CommandOrControl+Shift+Enter',
  reset: 'CommandOrControl+Alt+R', region: 'CommandOrControl+Alt+S',
  scrollUp: 'CommandOrControl+Shift+Up', scrollDown: 'CommandOrControl+Shift+Down', moveUp: 'CommandOrControl+Alt+Up', moveDown: 'CommandOrControl+Alt+Down',
  moveLeft: 'CommandOrControl+Alt+Left', moveRight: 'CommandOrControl+Alt+Right',
};
function renderShortcuts() {
  const hk = ST.config.hotkeys;
  const failed = ST.hotkeyErrors.join(' ');
  $('shortcutList').innerHTML = HOTKEYS.map(
    ([k, label, sub]) => `<div class="sc-row"><div class="what"><b>${esc(label)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>
      <button class="sc-key ${recordingKey === k ? 'recording' : ''} ${failed.includes(`(${k})`) ? 'error' : ''}" data-hk="${k}">${recordingKey === k ? 'Press keys… (Esc to cancel)' : esc(pk(hk[k]) || 'Not set')}</button></div>`,
  ).join('');
}
$('shortcutList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-hk]');
  if (!b) return;
  recordingKey = b.dataset.hk;
  renderShortcuts();
});
const KEYMAP = { ' ': 'Space', Enter: 'Enter', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', '\\': '\\', '/': '/', ',': ',', '.': '.', ';': ';', "'": "'", '[': '[', ']': ']', '-': '-', '=': '=', '`': '`', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };
document.addEventListener('keydown', (e) => {
  if (!recordingKey) return;
  e.preventDefault();
  if (e.key === 'Escape') {
    recordingKey = null;
    return renderShortcuts();
  }
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
  let key = KEYMAP[e.key] || (/^F\d{1,2}$/.test(e.key) ? e.key : e.key.length === 1 ? e.key.toUpperCase() : null);
  if (!key) return;
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('CommandOrControl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (!mods.length && !/^F\d/.test(key)) return toast('Use at least one modifier (Ctrl, Alt or Shift)');
  const accel = [...mods, key].join('+');
  const name = recordingKey;
  recordingKey = null;
  save({ hotkeys: { [name]: accel } }).then(() => toast(`${pk(accel)} saved`));
});
$('resetKeysBtn').addEventListener('click', () => save({ hotkeys: DEFAULT_KEYS }).then(() => toast('Shortcuts reset')));

// ----------------------------------------------------------------- general
function renderGeneral() {
  const ui = ST.config.ui;
  $('stealthToggle').checked = ui.stealth;
  $('loginToggle').checked = !!ui.launchAtLogin;
  $('loginToggle').disabled = !ST.packaged;
  if (!ST.packaged) $('loginHint').textContent = 'Available in the installed app (Start menu), not when running from a terminal with npm start.';
  $('opacityRange').value = ui.opacity;
  $('opacityVal').textContent = `${Math.round(ui.opacity * 100)}%`;
  $('widthRange').value = ui.width;
  $('widthVal').textContent = `${ui.width}px`;
  $('dataPath').textContent = ST.paths.userData;
  $('versionText').textContent = `v${ST.version}`;
}
$('stealthToggle').addEventListener('change', (e) => save({ ui: { stealth: e.target.checked } }));
$('loginToggle').addEventListener('change', (e) => save({ ui: { launchAtLogin: e.target.checked } }));
$('opacityRange').addEventListener('input', (e) => {
  $('opacityVal').textContent = `${Math.round(e.target.value * 100)}%`;
  saveLater('op', () => ({ ui: { opacity: Number(e.target.value) } }), 150);
});
$('widthRange').addEventListener('input', (e) => {
  $('widthVal').textContent = `${e.target.value}px`;
  saveLater('w', () => ({ ui: { width: Number(e.target.value) } }), 200);
});
$('openDataBtn').addEventListener('click', () => api.invoke('session:open-folder'));
$('resetOverlayPosBtn').addEventListener('click', async () => {
  await api.invoke('overlay:reset-position');
  toast('Overlay centered at the top of your screen');
});

// ------------------------------------------------------------------- state
function applyState(st) {
  if (!st || st.error) return;
  ST = st;
  renderHome();
  renderPersonalize();
  renderModels();
  renderAudio();
  renderShortcuts();
  renderGeneral();
}
api.on('config:changed', applyState);

(async function init() {
  hydrateIcons();
  applyState(await api.invoke('state:get'));
  loadSessions();
})();
