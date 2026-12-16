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

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return x * y;
}

function isOnDisplay(bounds) {
  if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return false;
  const w = Math.max(1, bounds.width || 200);
  const h = Math.max(1, bounds.height || 60);
  const rect = { x: bounds.x, y: bounds.y, width: w, height: h };
  return screen.getAllDisplays().some((d) => overlapArea(rect, d.workArea) >= 48 * 24);
}

function defaultOverlayPos(width, display = screen.getPrimaryDisplay()) {
  const work = display.workArea;
  const w = Math.min(width || 780, Math.max(320, work.width - 40));
  return {
    x: Math.round(work.x + (work.width - w) / 2),
    y: work.y + 12,
  };
}

function ensureOverlayVisible(win, { recenter = false } = {}) {
  if (!win || win.isDestroyed()) return null;
  const b = win.getBounds();
  if (!recenter && isOnDisplay(b)) return null;
  const target = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
  const pos = defaultOverlayPos(b.width, target);
  win.setPosition(pos.x, pos.y, false);
  return pos;
}

function resetOverlayPosition(win) {
  return ensureOverlayVisible(win, { recenter: true });
}

function createOverlay(cfg) {
  const work = screen.getPrimaryDisplay().workArea;
  const width = Math.min(cfg.ui.width || 780, work.width - 40);
  const savedValid = Number.isFinite(cfg.window?.x) && Number.isFinite(cfg.window?.y) && isOnDisplay({ x: cfg.window.x, y: cfg.window.y, width, height: 76 });
  const fallback = defaultOverlayPos(width);
  const x = savedValid ? cfg.window.x : fallback.x;
  const y = savedValid ? cfg.window.y : fallback.y;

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
  win.loadURL('app://local/overlay.html');
  return win;
}

function fitOverlay(win, payload) {
  if (!win || win.isDestroyed()) return;
  const rawH = typeof payload === 'number' ? payload : payload?.height;
  const contentHeight = Number(rawH) || 76;
  const display = screen.getDisplayMatching(win.getBounds());
  const max = Math.round(display.workArea.height * MAX_HEIGHT_RATIO);
  const [w, curH] = win.getSize();
  const h = Math.max(60, Math.min(max, Math.ceil(contentHeight)));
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

module.exports = { createOverlay, createHome, fitOverlay, moveOverlay, applyStealth, ensureOverlayVisible, resetOverlayPosition, isOnDisplay };
