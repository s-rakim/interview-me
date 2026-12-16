'use strict';
const path = require('path');
const fs = require('fs');
const {
  app, BrowserWindow, ipcMain, globalShortcut, Tray, Menu, nativeImage, session: electronSession,
  desktopCapturer, shell, clipboard, systemPreferences, screen,
} = require('electron');

const logger = require('./logger');
const protocolSetup = require('./protocol');

const ARGS = new Set(process.argv.slice(1));
const DEV = ARGS.has('--dev');
const SELFTEST = ARGS.has('--selftest');
const BACKGROUND = ARGS.has('--background'); // started at login: overlay + tray only

if (process.platform === 'win32') app.setAppUserModelId('dev.interviewme.app');
protocolSetup.registerScheme();

if (!SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start() {
  logger.init(path.join(app.getPath('userData'), 'logs'));
  const log = logger.create('MAIN');

  const { Config } = require('./config');
  const { Session } = require('./session');
  const { SpeechManager } = require('./stt');
  const ai = require('./ai');
  const { ACTION_LABELS, MODES, SESSION_QA } = require('./ai/prompts');
  const { captureScreen, selectRegion } = require('./capture');
  const { FileStore } = require('./files');
  const markdown = require('./markdown');
  const windows = require('./windows');
  const captureProtection = require('./capture-protection');

  const config = new Config();
  const sessionsDir = path.join(app.getPath('userData'), 'sessions');
  const files = new FileStore(path.join(app.getPath('userData'), 'files'), config, ai);
  let session;
  let stt;
  let overlay = null;
  let home = null;
  let tray = null;
  let quitting = false;
  let listening = false;
  let hotkeyErrors = [];
  let stealthOverride = ARGS.has('--no-stealth') ? false : null;
  let refreshTray = null;

  const stealthOn = () => (stealthOverride === null ? !!config.get().ui.stealth : stealthOverride);
  const alive = (w) => w && !w.isDestroyed();
  const toOverlay = (ch, payload) => alive(overlay) && overlay.webContents.send(ch, payload);
  const toHome = (ch, payload) => alive(home) && home.webContents.send(ch, payload);
  const toAll = (ch, payload) => {
    toOverlay(ch, payload);
    toHome(ch, payload);
  };

  // ---------------------------------------------------------------- overlay
  function showOverlay({ recenter = false } = {}) {
    if (!alive(overlay)) return;
    const moved = windows.ensureOverlayVisible(overlay, { recenter });
    if (moved) saveWindowPos(moved);
    overlay.setOpacity(config.get().ui.opacity || 1);
    if (!overlay.isVisible()) overlay.showInactive(); // never steal focus from the call
    overlay.moveTop();
    overlay.setAlwaysOnTop(true, 'screen-saver', 1);
    if (stealthOn()) {
      captureProtection.addToolWindow(overlay);
      windows.applyStealth(overlay, true);
    } else {
      windows.applyStealth(overlay, false);
    }
  }
  function toggleOverlay() {
    if (!alive(overlay)) return;
    const onScreen = windows.isOnDisplay(overlay.getBounds());
    if (overlay.isVisible() && onScreen) overlay.hide();
    else showOverlay({ recenter: !onScreen });
  }

  async function captureWithStealth() {
    // With content protection on, the overlay is already invisible to capture.
    if (stealthOn() || !alive(overlay) || !overlay.isVisible()) return captureScreen();
    const op = overlay.getOpacity() || config.get().ui.opacity || 1;
    overlay.setOpacity(0);
    await new Promise((r) => setTimeout(r, 120));
    try {
      return await captureScreen();
    } finally {
      overlay.setOpacity(op);
    }
  }

  // --------------------------------------------------------------------- AI
  let seq = 0;
  let current = null;

  async function runAI({ action = 'assist', question = '', useScreen, source = 'user', attachments = [], smart = false, screenshot = null }) {
    if (!ai.providerReady(config)) {
      toOverlay('ai:error', { id: 0, message: 'Add an AI API key first: Home → AI models.' });
      showOverlay();
      openHome('models');
      return 0;
    }
    if (current) current.controller.abort();
    const id = ++seq;
    const controller = new AbortController();
    current = { id, controller, source };
    const cfg = config.get();
    const provider = cfg.ai.provider;
    const wantScreen = !!screenshot || (useScreen ?? (action === 'assist' || action === 'ask'));
    const label = question ? question : ACTION_LABELS[action] || 'Assist';
    attachments = (attachments || []).slice(0, 10);

    showOverlay();
    toOverlay('ai:start', {
      id, action, label, source, smart,
      provider: ai.PROVIDER_LABELS[provider],
      model: ai.pickModel(cfg, smart),
      usedScreen: wantScreen,
      region: !!screenshot,
      attachments: attachments.map((a) => a.name),
    });

    let text = '';
    let timer = null;
    const flush = () => {
      timer = null;
      if (current?.id === id) toOverlay('ai:delta', { id, html: markdown.render(text) });
    };
    try {
      let image = screenshot || undefined;
      if (wantScreen && !image) {
        try {
          image = await captureWithStealth();
        } catch (e) {
          log.warn('screen capture failed', e.message);
          toOverlay('toast', { message: `Screen not captured: ${e.message}` });
        }
      }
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
          if (!timer) timer = setTimeout(flush, 50);
        },
      });
      clearTimeout(timer);
      text = res.text || text;
      session.addExchange(action, label, text, res.model);
      log.info(`${action} answered`, { model: res.model, ms: Date.now() - started, chars: text.length, screen: !!image });
      if (current?.id === id) {
        toOverlay('ai:done', { id, html: markdown.render(text), text, model: res.model, usedScreen: !!image });
        current = null;
      }
    } catch (err) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        toOverlay('ai:cancelled', { id });
      } else {
        log.error(`${action} failed`, err.message);
        toOverlay('ai:error', { id, message: err.message });
      }
      if (current?.id === id) current = null;
    }
    return id;
  }

  let selecting = false;
  async function regionAssist(opts = {}) {
    if (selecting) return;
    selecting = true;
    try {
      const wasVisible = alive(overlay) && overlay.isVisible();
      if (!stealthOn() && wasVisible) overlay.hide();
      const pick = await selectRegion(stealthOn());
      if (!stealthOn() && wasVisible) showOverlay();
      if (!pick) return;
      const shot = await captureScreen(pick);
      await runAI({ action: opts.question ? 'ask' : 'assist', question: opts.question || '', smart: !!opts.smart, attachments: opts.attachments || [], screenshot: shot });
    } catch (e) {
      log.error('region capture failed', e.message);
      toOverlay('ai:error', { id: 0, message: `Region capture failed: ${e.message}` });
    } finally {
      selecting = false;
    }
  }

  // Live insights: a rolling title/summary/suggested-actions card while listening.
  let insightsTimer = null;
  let insightsLineCount = 0;
  let insightsBusy = false;
  function startInsights() {
    stopInsights();
    insightsLineCount = 0;
    insightsTimer = setInterval(updateInsights, 30000);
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
      toOverlay('insights', {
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
      if (current && current.source === 'user') return; // don't clobber something the user asked for
      runAI({ action: 'say', useScreen: cfg.profile.mode === 'coding', source: 'auto' });
    }, 1300);
  }

  function wireSpeech() {
    stt = new SpeechManager(config);
    stt.on('partial', ({ speaker, text }) => toOverlay('transcript:partial', { speaker, text }));
    stt.on('final', ({ speaker, text }) => {
      const line = session.addLine(speaker, text);
      if (!line) return;
      toOverlay('transcript:final', line);
      maybeAutoSuggest(line);
    });
    let lastErr = 0;
    stt.on('error', (err) => {
      if (Date.now() - lastErr < 4000) return; // don't spam the UI
      lastErr = Date.now();
      toOverlay('stt:error', { message: err.message });
    });
  }

  async function endSession({ notes = true, reason = 'reset' } = {}) {
    const snapshot = session;
    session = new Session(sessionsDir);
    toOverlay('session:reset', { reason });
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
    toHome('sessions:changed', {});
    if (notes) toOverlay('toast', { message: 'Session saved to Home → Sessions' });
    return file;
  }

  // ---------------------------------------------------------------- hotkeys
  function registerHotkeys() {
    globalShortcut.unregisterAll();
    hotkeyErrors = [];
    const hk = config.get().hotkeys;
    const step = 80;
    const actions = {
      assist: () => {
        showOverlay();
        toOverlay('hotkey', { name: 'assist' });
      },
      say: () => runAI({ action: 'say', useScreen: false }),
      region: () => regionAssist({}),
      toggle: toggleOverlay,
      listen: () => {
        showOverlay();
        toOverlay('hotkey', { name: 'listen' });
      },
      reset: () => {
        if (current) current.controller.abort();
        endSession({ notes: true });
      },
      scrollUp: () => {
        showOverlay();
        toOverlay('hotkey', { name: 'scrollUp' });
      },
      scrollDown: () => {
        showOverlay();
        toOverlay('hotkey', { name: 'scrollDown' });
      },
      moveUp: () => {
        showOverlay();
        saveWindowPos(windows.moveOverlay(overlay, 0, -step));
      },
      moveDown: () => {
        showOverlay();
        saveWindowPos(windows.moveOverlay(overlay, 0, step));
      },
      moveLeft: () => {
        showOverlay();
        saveWindowPos(windows.moveOverlay(overlay, -step, 0));
      },
      moveRight: () => {
        showOverlay();
        saveWindowPos(windows.moveOverlay(overlay, step, 0));
      },
    };
    for (const [name, fn] of Object.entries(actions)) {
      const accel = hk[name];
      if (!accel) continue;
      try {
        if (!globalShortcut.register(accel, fn)) hotkeyErrors.push(`${accel} (${name}) is taken by another app`);
      } catch (e) {
        hotkeyErrors.push(`${accel} (${name}) is not a valid shortcut`);
      }
    }
    if (hotkeyErrors.length) log.warn('hotkeys not registered', hotkeyErrors);
  }

  let posTimer = null;
  function saveWindowPos(pos) {
    if (!pos) return;
    clearTimeout(posTimer);
    posTimer = setTimeout(() => config.save({ window: pos }), 500);
  }

  // ------------------------------------------------------------- home/tray
  function openHome(tab) {
    if (!alive(home)) {
      home = windows.createHome(config.get());
      home.on('close', (e) => {
        if (!quitting) {
          e.preventDefault();
          home.hide();
        }
      });
      home.once('ready-to-show', () => home.show());
    } else {
      if (home.isMinimized()) home.restore();
      home.show();
      home.focus();
    }
    if (tab) {
      const send = () => toHome('home:tab', { tab });
      if (home.webContents.isLoading()) home.webContents.once('did-finish-load', send);
      else send();
    }
  }

  function trayIcon() {
    const file = path.join(__dirname, '..', '..', 'assets', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png');
    const img = nativeImage.createFromPath(file);
    return img.isEmpty() ? nativeImage.createEmpty() : img;
  }

  function buildTray() {
    tray = new Tray(trayIcon());
    tray.setToolTip('InterviewMe');
    const refresh = () => {
      const hk = config.get().hotkeys;
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: 'Show / hide overlay', accelerator: hk.toggle, click: toggleOverlay },
          { label: listening ? 'Stop listening' : 'Start listening', click: () => { showOverlay(); toOverlay('hotkey', { name: 'listen' }); } },
          { label: 'Open Home', click: () => openHome() },
          { type: 'separator' },
          { label: 'Quit InterviewMe', click: () => app.quit() },
        ]),
      );
    };
    refresh();
    tray.on('click', () => openHome());
    return refresh;
  }

  // ------------------------------------------------------------- settings
  function publicState() {
    return {
      config: config.get(),
      keys: config.keyStatus(),
      files: files.list(),
      stt: stt.describe(),
      aiReady: ai.providerReady(config),
      hotkeyErrors,
      modes: Object.fromEntries(Object.entries(MODES).map(([k, v]) => [k, v.label])),
      listening,
      stealthOverride,
      platform: process.platform,
      version: app.getVersion(),
      paths: { userData: app.getPath('userData'), sessions: sessionsDir },
      packaged: app.isPackaged,
    };
  }

  // Start with Windows/macOS login. Only for the installed app: in development
  // it would register the bare electron binary.
  function applyLoginItem() {
    if (!app.isPackaged || process.platform === 'linux') return;
    const want = !!config.get().ui.launchAtLogin;
    if (app.getLoginItemSettings({ args: ['--background'] }).openAtLogin !== want) {
      app.setLoginItemSettings({ openAtLogin: want, args: ['--background'] });
    }
  }

  function applyConfig() {
    applyLoginItem();
    const cfg = config.get();
    if (alive(overlay)) {
      if (overlay.isVisible() || !stealthOn()) {
        if (stealthOn()) captureProtection.addToolWindow(overlay);
        windows.applyStealth(overlay, stealthOn());
      }
      overlay.setOpacity(cfg.ui.opacity || 1);
      const [w, h] = overlay.getSize();
      if (w !== cfg.ui.width) overlay.setSize(cfg.ui.width, h);
    }
    windows.applyStealth(home, stealthOn());
    registerHotkeys();
    refreshTray?.();
    toAll('config:changed', publicState());
  }

  // -------------------------------------------------------------------- IPC
  const handle = (ch, fn) =>
    ipcMain.handle(ch, async (_e, ...args) => {
      try {
        return await fn(...args);
      } catch (err) {
        log.error(`${ch} failed`, err.message);
        return { error: err.message };
      }
    });

  handle('state:get', () => publicState());
  handle('config:set', async ({ patch, secrets } = {}) => {
    if (patch) config.save(patch);
    if (secrets) for (const [k, v] of Object.entries(secrets)) await config.setSecret(k, v);
    applyConfig();
    return publicState();
  });
  handle('config:import-opencluely', async () => {
    const res = await config.importOpenCluely();
    applyConfig();
    return res;
  });
  handle('ai:run', (opts) => runAI(opts || {}));
  handle('capture:region', (opts) => regionAssist(opts || {}));
  handle('insights:refresh', () => updateInsights(true));
  handle('files:add', async (file) => {
    const entry = await files.add(file);
    applyConfig();
    return entry;
  });
  handle('files:remove', (id) => {
    files.remove(id);
    applyConfig();
    return true;
  });
  handle('session:ask', async ({ id, question }) => {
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
  });
  handle('ai:cancel', () => {
    if (current) current.controller.abort();
    return true;
  });
  handle('ai:test', () => ai.test(config));
  handle('stt:start', async () => {
    if (process.platform === 'darwin') await systemPreferences.askForMediaAccess('microphone');
    const info = stt.start();
    listening = true;
    startInsights();
    toHome('listening', { listening, info });
    refreshTray?.();
    return { ...info, captureMic: config.get().stt.captureMic, captureSystem: config.get().stt.captureSystem };
  });
  handle('stt:stop', async (why) => {
    log.info('listening stopped', { why: why || 'user' });
    stt.stop();
    stopInsights();
    const was = listening;
    listening = false;
    toHome('listening', { listening });
    refreshTray?.();
    if (was) await endSession({ notes: true, reason: 'stopped' });
    return true;
  });
  ipcMain.on('audio:frame', (_e, speaker, data) => stt.frame(speaker, Buffer.from(data)));
  ipcMain.on('audio:segment', (_e, speaker, data) => stt.segment(speaker, Buffer.from(data)));
  ipcMain.on('overlay:fit', (_e, payload) => windows.fitOverlay(overlay, payload));
  ipcMain.on('overlay:mouse', (_e, interactive) => {
    if (alive(overlay)) overlay.setIgnoreMouseEvents(!interactive, { forward: true });
  });
  ipcMain.on('overlay:moved', () => alive(overlay) && saveWindowPos({ x: overlay.getBounds().x, y: overlay.getBounds().y }));
  handle('overlay:hide', () => alive(overlay) && overlay.hide());
  handle('overlay:show', () => {
    showOverlay();
    return true;
  });
  handle('overlay:reset-position', () => {
    const pos = windows.resetOverlayPosition(overlay);
    if (pos) config.save({ window: pos });
    showOverlay();
    return pos;
  });
  handle('overlay:focus', () => {
    if (!alive(overlay)) return;
    overlay.setFocusable(true);
    overlay.show();
    captureProtection.focusWindow(overlay);
    overlay.focus();
    overlay.webContents.focus();
    toOverlay('overlay:focus-input', {});
    // Some foreground applications immediately reclaim focus. Reassert once
    // after the native request, then put DOM focus in the composer.
    setTimeout(() => {
      if (!alive(overlay)) return;
      captureProtection.focusWindow(overlay);
      overlay.focus();
      overlay.webContents.focus();
      toOverlay('overlay:focus-input', {});
    }, 40);
  });
  handle('home:open', (tab) => openHome(tab));
  handle('session:current', () => ({ lines: session.lines, exchanges: session.exchanges, listening }));
  handle('session:list', () => Session.list(sessionsDir));
  handle('session:read', (id) => {
    const safe = String(id).replace(/[^0-9A-Za-z-]/g, '');
    const file = path.join(sessionsDir, `${safe}.json`);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      ...data,
      notesHtml: data.notes ? markdown.render(data.notes) : '',
      exchanges: data.exchanges.map((e) => ({ ...e, html: markdown.render(e.answer) })),
    };
  });
  handle('session:delete', (id) => {
    const safe = String(id).replace(/[^0-9A-Za-z-]/g, '');
    for (const ext of ['.json', '.md']) {
      const f = path.join(sessionsDir, safe + ext);
      if (fs.existsSync(f)) fs.rmSync(f);
    }
    toHome('sessions:changed', {});
    return true;
  });
  handle('session:open-folder', (id) => {
    fs.mkdirSync(sessionsDir, { recursive: true });
    if (id) {
      const md = path.join(sessionsDir, `${String(id).replace(/[^0-9A-Za-z-]/g, '')}.md`);
      if (fs.existsSync(md)) return shell.showItemInFolder(md);
    }
    return shell.openPath(sessionsDir);
  });
  handle('session:reset', () => endSession({ notes: true }));
  handle('clipboard:write', (text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  handle('shell:open', (url) => {
    if (/^https:\/\//.test(String(url))) shell.openExternal(url);
    return true;
  });
  handle('listening:set', (on) => {
    listening = !!on;
    toHome('listening', { listening });
    refreshTray?.();
    return true;
  });
  handle('listen:toggle', () => {
    showOverlay();
    toOverlay('hotkey', { name: 'listen' });
    return true;
  });
  handle('app:quit', () => app.quit());

  // ------------------------------------------------------------------ boot
  app.on('second-instance', () => openHome());
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    captureProtection.stop();
    try {
      stt?.stop();
      session?.save();
    } catch {
      /* ignore */
    }
  });
  app.on('window-all-closed', (e) => e.preventDefault?.());

  app.whenReady().then(async () => {
    await config.load();
    if (ARGS.has('--import-opencluely')) {
      const r = await config.importOpenCluely();
      log.info('import from OpenCluely', { found: r.found, imported: r.imported });
    }
    session = new Session(sessionsDir);
    wireSpeech();
    protocolSetup.handle();

    const ses = electronSession.defaultSession;
    const allowed = new Set(['media', 'display-capture', 'clipboard-sanitized-write']);
    ses.setPermissionRequestHandler((wc, permission, cb, details) => {
      const origin = details?.requestingUrl || wc?.getURL() || '';
      cb(allowed.has(permission) && origin.startsWith('app://local'));
    });
    ses.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && String(origin).startsWith('app://local'));
    // System audio: answer getDisplayMedia with the screen + loopback audio
    // (Windows). macOS has no loopback here; use a virtual device as the mic.
    ses.setDisplayMediaRequestHandler(
      async (_req, cb) => {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen'] });
          if (!sources.length) return cb({});
          cb(process.platform === 'win32' ? { video: sources[0], audio: 'loopback' } : { video: sources[0] });
        } catch (e) {
          log.warn('display media request failed', e.message);
          cb({});
        }
      },
      { useSystemPicker: false },
    );

    if (process.platform === 'darwin' && config.get().ui.stealth) app.dock?.hide();

    captureProtection.start(stealthOn());
    overlay = windows.createOverlay(config.get());
    let overlayShown = false;
    const revealOverlay = () => {
      if (overlayShown || SELFTEST) return;
      overlayShown = true;
      showOverlay();
    };
    overlay.once('ready-to-show', revealOverlay);
    setTimeout(() => {
      if (!overlayShown && !SELFTEST && alive(overlay)) {
        log.warn('overlay ready-to-show timed out, forcing reveal');
        revealOverlay();
      }
    }, 1500);
    overlay.webContents.on('did-fail-load', (_e, code, desc, url) => {
      log.error('overlay failed to load', { code, desc, url });
    });
    overlay.on('moved', () => saveWindowPos({ x: overlay.getBounds().x, y: overlay.getBounds().y }));
    overlay.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        overlay.hide();
      }
    });
    if (DEV) overlay.webContents.openDevTools({ mode: 'detach' });

    registerHotkeys();
    refreshTray = buildTray();

    if (SELFTEST) {
      const { runSelfTest } = require('./selftest');
      const code = await runSelfTest({ config, ai, captureScreen, stt, session, overlay, markdown, log });
      quitting = true;
      app.exit(code);
      return;
    }

    applyLoginItem();
    if (!BACKGROUND || !ai.providerReady(config)) openHome(ai.providerReady(config) ? 'home' : 'models');
    screen.on('display-removed', () => {
      const moved = windows.ensureOverlayVisible(overlay);
      if (moved) saveWindowPos(moved);
    });
    log.info('ready', { version: app.getVersion(), userData: app.getPath('userData'), encryption: config.canEncrypt, storedKeys: Object.keys(config.secrets), loadedKeys: Object.keys(config.plain), stealth: stealthOn(), aiReady: ai.providerReady(config), stt: stt.describe() });
  });
}
