import DOMPurify from '/vendor/purify.mjs';
import { hydrateIcons, icon, prettyKey } from '/icons.js';
import { AudioCapture } from '/audio.js';

const api = window.api;
const $ = (id) => document.getElementById(id);
const el = {
  app: $('app'), pill: $('pill'), listenBtn: $('listenBtn'), timer: $('timer'), meterMe: $('meterMe'), meterThem: $('meterThem'),
  askBtn: $('askBtn'), hideBtn: $('hideBtn'), menuBtn: $('menuBtn'), menu: $('menu'), menuModes: $('menuModes'), stealthLabel: $('stealthLabel'),
  card: $('card'), chips: $('chips'), tabs: $('tabs'), lineCount: $('lineCount'), insightsTab: $('insightsTab'),
  pager: $('pager'), pagerText: $('pagerText'), prevBtn: $('prevBtn'), nextBtn: $('nextBtn'), copyBtn: $('copyBtn'), closeBtn: $('closeBtn'),
  body: $('body'), promptLine: $('promptLine'), thinking: $('thinking'), thinkingText: $('thinkingText'), answer: $('answer'), errorBox: $('errorBox'), emptyResponse: $('emptyResponse'),
  transcript: $('transcript'), emptyTranscript: $('emptyTranscript'), insights: $('insights'),
  attachments: $('attachments'), composer: $('composer'), input: $('input'), attachBtn: $('attachBtn'), screenBtn: $('screenBtn'), regionBtn: $('regionBtn'),
  smartBtn: $('smartBtn'), sendBtn: $('sendBtn'), fileInput: $('fileInput'), dropHint: $('dropHint'), toast: $('toast'),
};

hydrateIcons();
const availH = (window.api?.isWeb && window.parent && window.parent !== window ? window.parent.innerHeight : screen.availHeight) || 700;
document.documentElement.style.setProperty('--body-max', `${Math.max(200, Math.round(availH * 0.72 - 220))}px`);

const S = {
  cfg: null, modes: {}, stealth: true,
  listening: false, starting: false, startedAt: 0, capture: null,
  view: 'response', cardOpen: false, menuOpen: false,
  answers: [], index: -1,
  attachments: [], useScreen: true, smart: false,
  lines: [], partial: { me: '', them: '' },
  insights: null, insightsAt: 0, insightsUnseen: false,
};

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|log|py|js|ts|jsx|tsx|java|c|cc|cpp|h|cs|go|rb|rs|php|swift|kt|sql|sh|ps1)$/i;
const sanitize = (html) => DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ------------------------------------------------------------ window fitting
function fit() {
  let h = el.app.getBoundingClientRect().height;
  if (S.menuOpen) h = Math.max(h, el.menu.getBoundingClientRect().bottom + 12);
  let w = S.cfg?.ui?.width || 780;
  if (!S.cardOpen && !S.menuOpen && el.toast.hidden) {
    const pr = el.pill.getBoundingClientRect();
    w = Math.ceil(pr.width + 28);
    h = Math.max(h, pr.bottom + 14);
  }
  api.send('overlay:fit', { height: Math.ceil(h), width: Math.ceil(w) });
}
new ResizeObserver(fit).observe(el.app);

// Transparent pixels pass clicks through to the app underneath.
let interactive = false;
const setInteractive = (on) => {
  if (on !== interactive) {
    interactive = on;
    api.send('overlay:mouse', on);
  }
};
document.addEventListener('mousemove', (e) => setInteractive(!!e.target.closest('.hit')));
document.addEventListener('mouseleave', () => setInteractive(false));

// ------------------------------------------------------------------ toasts
let toastTimer;
function toast(message, ms = 2600) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  fit();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
    fit();
  }, ms);
}

// --------------------------------------------------------------------- card
function openCard(view) {
  S.cardOpen = true;
  el.card.hidden = false;
  if (view) setView(view);
  renderChips();
  fit();
}
function closeCard() {
  S.cardOpen = false;
  el.card.hidden = true;
  closeMenu();
  fit();
}
function setView(view) {
  S.view = view;
  el.tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  el.body.querySelectorAll('.view').forEach((v) => (v.hidden = v.dataset.view !== view));
  if (view === 'insights') S.insightsUnseen = false;
  if (view === 'transcript') scrollTranscript(true);
  el.pager.hidden = view !== 'response' || S.answers.length < 2;
  el.copyBtn.hidden = view !== 'response';
  renderInsightsTab();
}

function current() {
  return S.answers[S.index] || null;
}

function renderChips() {
  const a = current();
  const chips = [];
  if (S.listening) chips.push(`<span class="chip live">${icon('mic', 12)}Live</span>`);
  if (a && S.view === 'response') {
    if (a.region) chips.push(`<span class="chip accent">${icon('crop', 12)}Viewed region</span>`);
    else if (a.usedScreen) chips.push(`<span class="chip accent">${icon('eye', 12)}Viewed screen</span>`);
    if (a.attachments?.length) chips.push(`<span class="chip">${icon('clip', 12)}${a.attachments.length} file${a.attachments.length > 1 ? 's' : ''}</span>`);
    if (a.smart) chips.push(`<span class="chip">${icon('zap', 12)}Smart</span>`);
    if (a.model) chips.push(`<span class="chip" title="${esc(a.provider || '')}">${esc(a.model)}</span>`);
  } else if (S.cfg) {
    chips.push(`<span class="chip">${esc(S.modes[S.cfg.profile.mode] || 'General')}</span>`);
  }
  el.chips.innerHTML = chips.join('');
}

function renderAnswer() {
  const a = current();
  el.emptyResponse.hidden = !!a;
  el.promptLine.hidden = !a;
  el.pager.hidden = S.view !== 'response' || S.answers.length < 2;
  el.pagerText.textContent = `${S.index + 1}/${S.answers.length}`;
  el.prevBtn.disabled = S.index <= 0;
  el.nextBtn.disabled = S.index >= S.answers.length - 1;
  if (!a) {
    el.answer.innerHTML = '';
    el.thinking.hidden = true;
    el.errorBox.hidden = true;
    renderChips();
    return;
  }
  el.promptLine.innerHTML = `<b>${a.source === 'auto' ? 'Auto' : 'You'}</b><span>${esc(a.label)}</span>`;
  el.thinking.hidden = !!(a.done || a.html || a.error);
  el.thinkingText.textContent = a.usedScreen && !a.html ? 'Looking at your screen' : 'Thinking';
  el.answer.innerHTML = a.html ? sanitize(a.html) : '';
  el.answer.classList.toggle('streaming', !a.done && !!a.html && !a.error);
  el.errorBox.hidden = !a.error;
  el.errorBox.textContent = a.error || '';
  el.sendBtn.classList.toggle('busy', !a.done && !a.error);
  el.sendBtn.innerHTML = !a.done && !a.error ? icon('stop', 15) : icon('send', 17);
  el.sendBtn.title = !a.done && !a.error ? 'Stop' : 'Send';
  renderChips();
}

function showStandaloneError(message) {
  S.answers.push({ id: 0, label: 'Error', error: message, done: true });
  S.index = S.answers.length - 1;
  openCard('response');
  renderAnswer();
}

// --------------------------------------------------------------- AI actions
function busy() {
  const a = current();
  return a && !a.done && !a.error;
}

async function runAction(action, { question = '' } = {}) {
  const withScreen = action === 'assist' || action === 'ask';
  const payload = {
    action,
    question,
    useScreen: withScreen ? S.useScreen : false,
    smart: S.smart,
    attachments: withScreen ? takeAttachments() : [],
  };
  openCard('response');
  const res = await api.invoke('ai:run', payload);
  if (res && res.error) showStandaloneError(res.error);
}

function submit() {
  if (busy() && !el.input.value.trim()) {
    api.invoke('ai:cancel');
    return;
  }
  const text = el.input.value.trim();
  el.input.value = '';
  autosize();
  if (!text && !S.attachments.length) return runAction('assist');
  runAction('ask', { question: text || 'Help me with the attached file(s).' });
}

api.on('ai:start', (p) => {
  S.answers.push({ ...p, html: '', text: '', done: false });
  if (S.answers.length > 30) S.answers.shift();
  S.index = S.answers.length - 1;
  if (S.view !== 'response') setView('response');
  openCard();
  renderAnswer();
});
api.on('ai:delta', ({ id, html }) => {
  const a = S.answers.find((x) => x.id === id);
  if (!a) return;
  a.html = html;
  if (a === current()) {
    const stick = el.body.scrollHeight - el.body.scrollTop - el.body.clientHeight < 40;
    renderAnswer();
    if (stick) el.body.scrollTop = el.body.scrollHeight;
  }
});
api.on('ai:done', ({ id, html, text, model }) => {
  const a = S.answers.find((x) => x.id === id);
  if (!a) return;
  Object.assign(a, { html, text, model: model || a.model, done: true });
  if (a === current()) renderAnswer();
});
api.on('ai:error', ({ id, message }) => {
  const a = id ? S.answers.find((x) => x.id === id) : null;
  if (!a) return showStandaloneError(message);
  a.error = message;
  a.done = true;
  if (a === current()) renderAnswer();
});
api.on('ai:cancelled', ({ id }) => {
  const i = S.answers.findIndex((x) => x.id === id);
  if (i < 0) return;
  if (!S.answers[i].html) {
    S.answers.splice(i, 1);
    S.index = Math.min(S.index, S.answers.length - 1);
  } else {
    S.answers[i].done = true;
  }
  renderAnswer();
});

el.answer.addEventListener('click', (e) => {
  const btn = e.target.closest('.code-copy');
  if (!btn) return;
  const code = btn.parentElement.querySelector('pre')?.innerText || '';
  api.invoke('clipboard:write', code);
  btn.textContent = 'Copied';
  setTimeout(() => (btn.textContent = 'Copy'), 1200);
});
el.copyBtn.addEventListener('click', () => {
  const a = current();
  if (!a?.text) return;
  api.invoke('clipboard:write', a.text);
  el.copyBtn.innerHTML = icon('check');
  setTimeout(() => (el.copyBtn.innerHTML = icon('copy')), 1200);
});
el.prevBtn.addEventListener('click', () => {
  if (S.index > 0) S.index--;
  renderAnswer();
});
el.nextBtn.addEventListener('click', () => {
  if (S.index < S.answers.length - 1) S.index++;
  renderAnswer();
});

// ------------------------------------------------------------- transcript
function scrollTranscript(force) {
  const b = el.body;
  if (force || b.scrollHeight - b.scrollTop - b.clientHeight < 60) b.scrollTop = b.scrollHeight;
}
function renderTranscript() {
  el.emptyTranscript.hidden = S.lines.length > 0 || !!(S.partial.me || S.partial.them);
  el.transcript.querySelectorAll('.line').forEach((n) => n.remove());
  const frag = document.createDocumentFragment();
  const rows = S.lines.slice(-200).map((l) => ({ ...l, partial: false }));
  for (const sp of ['them', 'me']) if (S.partial[sp]) rows.push({ speaker: sp, text: S.partial[sp], partial: true });
  for (const r of rows) {
    const d = document.createElement('div');
    d.className = `line ${r.speaker}${r.partial ? ' partial' : ''}`;
    d.innerHTML = `<span class="who">${r.speaker === 'me' ? 'Me' : 'Them'}</span><span class="text">${esc(r.text)}</span>`;
    frag.appendChild(d);
  }
  el.transcript.appendChild(frag);
  el.lineCount.hidden = !S.lines.length;
  el.lineCount.textContent = S.lines.length;
  if (S.view === 'transcript') scrollTranscript();
}
api.on('transcript:partial', ({ speaker, text }) => {
  S.partial[speaker] = text;
  renderTranscript();
});
api.on('transcript:final', (line) => {
  S.partial[line.speaker] = '';
  S.lines.push(line);
  renderTranscript();
});
api.on('stt:error', ({ message }) => toast(message, 4500));

// --------------------------------------------------------------- insights
function renderInsightsTab() {
  el.insightsTab.innerHTML = `Insights${S.insightsUnseen && S.view !== 'insights' ? ' <span class="badge">new</span>' : ''}`;
}
function renderInsights() {
  const i = S.insights;
  if (!i) {
    el.insights.innerHTML = `<div class="empty small">${S.listening ? 'Listening… insights appear after a little conversation.' : 'Live insights appear here while you are listening.'}</div>`;
    return;
  }
  const ago = Math.max(0, Math.round((Date.now() - S.insightsAt) / 1000));
  el.insights.innerHTML = `
    <h3>${esc(i.title || 'Conversation')}</h3>
    ${i.summary.length ? `<ul>${i.summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
    ${i.actions.length ? `<div class="insight-actions">${i.actions.map((a) => `<button data-q="${esc(a)}">${icon('sparkles', 14)}<span>${esc(a)}</span></button>`).join('')}</div>` : ''}
    <div class="meta"><span>Updated ${ago < 5 ? 'just now' : `${ago}s ago`}</span><button id="refreshInsights">Refresh</button></div>`;
}
el.insights.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'refreshInsights') {
    b.textContent = 'Refreshing…';
    api.invoke('insights:refresh');
  } else if (b.dataset.q) runAction('ask', { question: b.dataset.q });
});
api.on('insights', (data) => {
  S.insights = data;
  S.insightsAt = Date.now();
  S.insightsUnseen = S.view !== 'insights';
  renderInsights();
  renderInsightsTab();
});

// -------------------------------------------------------------- listening
let timerHandle;
function renderPill() {
  el.listenBtn.classList.toggle('on', S.listening);
  el.listenBtn.classList.toggle('starting', S.starting);
  el.listenBtn.querySelector('.listen-label').textContent = S.starting ? 'Starting…' : S.listening ? 'Stop' : 'Listen';
  el.listenBtn.title = S.listening ? 'Stop listening' : `Start listening (${prettyKey(S.cfg?.hotkeys.listen, api.platform)})`;
}
function tick() {
  const s = Math.floor((Date.now() - S.startedAt) / 1000);
  el.timer.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  if (S.insights && S.view === 'insights' && s % 5 === 0) renderInsights();
}
function setMeter(speaker, level) {
  const h = 3 + Math.min(11, Math.round(Math.sqrt(level) * 40));
  (speaker === 'me' ? el.meterMe : el.meterThem).style.height = `${h}px`;
}

async function startListening() {
  S.starting = true;
  renderPill();
  const info = await api.invoke('stt:start');
  if (!info || info.error) {
    S.starting = false;
    renderPill();
    showStandaloneError(info?.error || 'Could not start transcription.');
    return;
  }
  const cap = new AudioCapture({
    mode: info.mode,
    mic: info.captureMic,
    system: info.captureSystem,
    micDeviceId: S.cfg?.stt.micDeviceId,
    onFrame: (sp, frame) => api.send('audio:frame', sp, new Uint8Array(frame.buffer)),
    onSegment: (sp, wav) => api.send('audio:segment', sp, new Uint8Array(wav)),
    onLevel: setMeter,
    onWarning: (m) => toast(m, 5000),
  });
  try {
    const sources = await cap.start();
    S.capture = cap;
    S.listening = true;
    S.startedAt = Date.now();
    timerHandle = setInterval(tick, 1000);
    tick();
    const which = [sources.me && 'mic', sources.them && 'system audio'].filter(Boolean).join(' + ');
    toast(`Listening (${which}) · ${info.provider}${info.model ? ` ${info.model}` : ''}`);
    if (!current()) openCard('transcript');
    else openCard();
  } catch (e) {
    await api.invoke('stt:stop', `capture failed: ${e.message}`);
    showStandaloneError(e.message);
  } finally {
    S.starting = false;
    renderPill();
    renderChips();
    renderInsights();
  }
}

async function stopListening() {
  S.capture?.stop();
  S.capture = null;
  S.listening = false;
  clearInterval(timerHandle);
  setMeter('me', 0);
  setMeter('them', 0);
  renderPill();
  renderChips();
  toast('Stopped. Writing session notes…');
  await api.invoke('stt:stop', 'user');
}

function toggleListening() {
  if (S.starting) return;
  if (S.listening) stopListening();
  else startListening();
}

api.on('session:reset', ({ reason }) => {
  S.lines = [];
  S.partial = { me: '', them: '' };
  S.insights = null;
  renderTranscript();
  renderInsights();
  if (reason !== 'stopped') {
    S.answers = [];
    S.index = -1;
    renderAnswer();
  }
});

// ------------------------------------------------------------ attachments
function takeAttachments() {
  const list = S.attachments.map(({ name, mime, data, text }) => (text !== undefined ? { name, mime, text } : { name, mime, data }));
  S.attachments = [];
  renderAttachments();
  return list;
}
function renderAttachments() {
  el.attachments.hidden = !S.attachments.length;
  el.attachments.innerHTML = S.attachments
    .map((a, i) => `<span class="att">${a.preview ? `<img src="${a.preview}" alt="">` : icon(a.text !== undefined ? 'file' : 'file', 14)}<span class="name" title="${esc(a.name)}">${esc(a.name)}</span><button data-i="${i}" title="Remove">${icon('x', 12)}</button></span>`)
    .join('');
}
el.attachments.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  S.attachments.splice(Number(b.dataset.i), 1);
  renderAttachments();
});

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    const isText = TEXT_EXT.test(file.name) || file.type.startsWith('text/');
    r.onerror = () => reject(r.error);
    r.onload = () => {
      if (isText) resolve({ name: file.name, mime: file.type || 'text/plain', text: String(r.result) });
      else {
        const url = String(r.result);
        resolve({ name: file.name, mime: file.type || 'application/octet-stream', data: url.slice(url.indexOf(',') + 1), preview: file.type.startsWith('image/') ? url : '' });
      }
    };
    if (isText) r.readAsText(file);
    else r.readAsDataURL(file);
  });
}
async function addFiles(fileList) {
  for (const f of [...fileList]) {
    if (S.attachments.length >= 10) {
      toast('Up to 10 attachments per question');
      break;
    }
    const okType = f.type.startsWith('image/') || f.type === 'application/pdf' || TEXT_EXT.test(f.name) || f.type.startsWith('text/');
    if (!okType) {
      toast(`${f.name}: use images, PDFs or text files`);
      continue;
    }
    if (f.size > 15 * 1024 * 1024) {
      toast(`${f.name} is over 15 MB`);
      continue;
    }
    try {
      S.attachments.push(await readFile(f));
    } catch (e) {
      toast(`Could not read ${f.name}`);
    }
  }
  renderAttachments();
  openCard();
  el.input.focus();
}
el.attachBtn.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  addFiles(el.fileInput.files);
  el.fileInput.value = '';
});
el.input.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});
let dragDepth = 0;
el.card.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  el.dropHint.hidden = false;
});
el.card.addEventListener('dragover', (e) => e.preventDefault());
el.card.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    el.dropHint.hidden = true;
  }
});
el.card.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  el.dropHint.hidden = true;
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

// ---------------------------------------------------------------- composer
function autosize() {
  el.input.style.height = 'auto';
  el.input.style.height = `${Math.min(120, el.input.scrollHeight)}px`;
}
el.input.addEventListener('input', autosize);
el.input.addEventListener('pointerdown', async () => {
  await api.invoke('overlay:focus');
  el.input.focus({ preventScroll: true });
});
api.on('overlay:focus-input', () => el.input.focus({ preventScroll: true }));
el.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    submit();
  } else if (e.key === 'Escape') {
    el.input.blur();
    closeCard();
  }
});
el.composer.addEventListener('submit', (e) => {
  e.preventDefault();
  submit();
});
el.screenBtn.addEventListener('click', () => {
  S.useScreen = !S.useScreen;
  el.screenBtn.classList.toggle('on', S.useScreen);
  el.screenBtn.title = S.useScreen ? 'Screenshot included with questions (click to turn off)' : 'Screenshot off (click to include your screen)';
});
el.smartBtn.addEventListener('click', () => {
  S.smart = !S.smart;
  el.smartBtn.classList.toggle('on', S.smart);
  const p = S.cfg?.ai.provider;
  toast(S.smart ? `Smart on: ${S.cfg?.ai.smartModels?.[p] || 'stronger model'}` : `Smart off: ${S.cfg?.ai.models?.[p] || ''}`);
});
el.regionBtn.addEventListener('click', () => {
  const question = el.input.value.trim();
  el.input.value = '';
  autosize();
  api.invoke('capture:region', { question, smart: S.smart, attachments: takeAttachments() });
});

el.tabs.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-view]');
  if (b) setView(b.dataset.view);
});
document.querySelector('.actions').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-action]');
  if (!b) return;
  const action = b.dataset.action;
  if (action === 'assist') return submit();
  runAction(action);
});
el.closeBtn.addEventListener('click', closeCard);

// ------------------------------------------------------------------ pill
el.listenBtn.addEventListener('click', toggleListening);
el.askBtn.addEventListener('click', async () => {
  if (S.cardOpen && document.activeElement === el.input) return closeCard();
  openCard('response');
  await api.invoke('overlay:focus');
  el.input.focus();
});
el.hideBtn.addEventListener('click', () => api.invoke('overlay:hide'));

function closeMenu() {
  S.menuOpen = false;
  el.menu.hidden = true;
  fit();
}
el.menuBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  S.menuOpen = !S.menuOpen;
  el.menu.hidden = !S.menuOpen;
  if (S.menuOpen) {
    const pr = el.pill.getBoundingClientRect();
    el.menu.style.right = `${Math.max(8, window.innerWidth - pr.right)}px`;
  }
  fit();
});
document.addEventListener('click', (e) => {
  if (S.menuOpen && !e.target.closest('#menu') && !e.target.closest('#menuBtn')) closeMenu();
});
el.menu.addEventListener('click', async (e) => {
  const mode = e.target.closest('button[data-mode]');
  if (mode) {
    await api.invoke('config:set', { patch: { profile: { mode: mode.dataset.mode } } });
    toast(`Mode: ${S.modes[mode.dataset.mode]}`);
    return;
  }
  const b = e.target.closest('button[data-menu]');
  if (!b) return;
  closeMenu();
  switch (b.dataset.menu) {
    case 'home':
      return api.invoke('home:open', 'home');
    case 'personalize':
      return api.invoke('home:open', 'personalize');
    case 'region':
      return api.invoke('capture:region', {});
    case 'transcript':
      return openCard('transcript');
    case 'stealth': {
      const next = !S.cfg.ui.stealth;
      await api.invoke('config:set', { patch: { ui: { stealth: next } } });
      return toast(next ? 'Undetectable on: hidden from screen share and recordings' : 'Undetectable off: overlay is visible in screen share', 3500);
    }
    case 'reset':
      return api.invoke('session:reset');
    case 'quit':
      return api.invoke('app:quit');
  }
});

// --------------------------------------------------------------- hotkeys
// Page through the open card (answer, transcript or insights). The first press
// opens a closed card instead of scrolling it.
function scrollCard(dir) {
  if (!S.cardOpen) {
    if (current()) openCard('response');
    return;
  }
  const b = el.body;
  const step = Math.max(80, Math.round(b.clientHeight * 0.6)); // keep some lines in view for context
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  b.scrollBy({ top: dir * step, behavior: smooth ? 'smooth' : 'auto' });
}

// Dragging the pill in browser mode
const dragHandle = el.pill.querySelector('.pill-drag');
if (dragHandle && window.api?.isWeb && window.parent !== window) {
  let dragging = null;
  dragHandle.addEventListener('pointerdown', (e) => {
    dragging = { x: e.screenX, y: e.screenY };
    dragHandle.setPointerCapture(e.pointerId);
  });
  dragHandle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.screenX - dragging.x;
    const dy = e.screenY - dragging.y;
    dragging = { x: e.screenX, y: e.screenY };
    window.parent.postMessage({ type: 'overlay:drag', dx, dy }, '*');
  });
  dragHandle.addEventListener('pointerup', () => (dragging = null));
}

api.on('hotkey', ({ name }) => {
  if (name === 'assist') submit();
  else if (name === 'listen') toggleListening();
  else if (name === 'scrollUp') scrollCard(-1);
  else if (name === 'scrollDown') scrollCard(1);
});
api.on('toast', ({ message }) => toast(message));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.activeElement !== el.input) closeCard();
  if (window.api?.isWeb) {
    if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
      e.preventDefault();
      api.invoke('overlay:hide');
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      toggleListening();
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && document.activeElement !== el.input) {
      e.preventDefault();
      submit();
    }
  }
});

// ---------------------------------------------------------------- config
function applyState(st) {
  S.cfg = st.config;
  S.modes = st.modes;
  const hk = st.config.hotkeys;
  const pk = (a) => prettyKey(a, api.platform);
  $('kAssist').textContent = pk(hk.assist);
  $('kAssist2').textContent = pk(hk.assist);
  $('kToggle').textContent = pk(hk.toggle);
  $('kRegion').textContent = pk(hk.region);
  $('kReset').textContent = pk(hk.reset);
  el.input.placeholder = `Ask about your screen or conversation, or ${pk(hk.assist)} for Assist`;
  el.stealthLabel.textContent = `Undetectable: ${st.config.ui.stealth ? 'on' : 'off'}`;
  el.menuModes.innerHTML = Object.entries(st.modes)
    .map(([k, v]) => `<button data-mode="${k}" class="${k === st.config.profile.mode ? 'active' : ''}">${esc(v)}</button>`)
    .join('');
  renderPill();
  renderChips();
}
api.on('config:changed', applyState);

(async function init() {
  const st = await api.invoke('state:get');
  applyState(st);
  const cur = await api.invoke('session:current');
  if (cur?.lines?.length) {
    S.lines = cur.lines;
    renderTranscript();
  }
  renderAnswer();
  renderInsights();
  renderInsightsTab();
  fit();
})();
