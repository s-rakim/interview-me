'use strict';
// Two windows:
//  - overlay: frameless, transparent, always-on-top bar + response card.
//    Transparent areas pass clicks through to the app underneath; the
//    renderer reports when the pointer is over a real control.
//  - home: the dashboard (start session, past sessions, settings).
const path = require('path');
const { BrowserWindow, screen, nativeTheme } = require('electron');
const captureProtection = require('./capture-protection');

const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const MAX_HEIGHT_RATIO = 0.82;

function webPreferences() {
  return {
    preload: PRELOAD,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    backgroundThrottling: false, // keep audio capture + timers alive while hidden
    spellcheck: false,
  };
}

function applyStealth(win, stealth) {
  if (!win || win.isDestroyed()) return;
  // Windows 10 2004+: WDA_EXCLUDEFROMCAPTURE. macOS: NSWindowSharingNone.
  win.setContentProtection(!!stealth);
  captureProtection.setEnabled(!!stealth);
}

function createOverlay(cfg) {
  const work = screen.getPrimaryDisplay().workArea;
  const width = Math.min(cfg.ui.width || 780, work.width - 40);
  const x = Number.isFinite(cfg.window.x) ? cfg.window.x : Math.round(work.x + (work.width - width) / 2);
  const y = Number.isFinite(cfg.window.y) ? cfg.window.y : work.y + 12;

  const win = new BrowserWindow({
    width,
    height: 76,
    x,
    y,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    focusable: true,
    title: 'InterviewMe',
    ...(process.platform === 'darwin' ? { type: 'panel', acceptFirstMouse: true } : {}),
    webPreferences: webPreferences(),
  });
  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setOpacity(cfg.ui.opacity || 1);
  win.setIgnoreMouseEvents(true, { forward: true });
  captureProtection.addToolWindow(win);
  applyStealth(win, cfg.ui.stealth);
  win.loadURL('app://local/overlay.html');
  return win;
}

function fitOverlay(win, contentHeight) {
  if (!win || win.isDestroyed()) return;
  const display = screen.getDisplayMatching(win.getBounds());
  const max = Math.round(display.workArea.height * MAX_HEIGHT_RATIO);
  const [w] = win.getSize();
  const h = Math.max(60, Math.min(max, Math.ceil(contentHeight)));
  const [, curH] = win.getSize();
  if (curH !== h) win.setSize(w, h, false);
}

function moveOverlay(win, dx, dy) {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const all = screen.getAllDisplays().map((d) => d.workArea);
  const minX = Math.min(...all.map((a) => a.x)) - b.width + 120;
  const maxX = Math.max(...all.map((a) => a.x + a.width)) - 120;
  const nx = Math.max(minX, Math.min(maxX, b.x + dx));
  const ny = Math.max(area.y - 10, Math.min(area.y + area.height - 60, b.y + dy));
  win.setPosition(nx, ny, false);
  return { x: nx, y: ny };
}

function createHome(cfg) {
  const win = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: 'InterviewMe',
    backgroundColor: '#0d0e12',
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 16, y: 18 } }
      : { titleBarOverlay: { color: '#0d0e12', symbolColor: '#c9cbd3', height: 44 } }),
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: webPreferences(),
  });
  nativeTheme.themeSource = 'dark';
  applyStealth(win, cfg.ui.stealth);
  win.loadURL('app://local/home.html');
  return win;
}

module.exports = { createOverlay, createHome, fitOverlay, moveOverlay, applyStealth };
