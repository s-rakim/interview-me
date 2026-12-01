'use strict';
// Screenshots of the display the user is working on (the one under the
// cursor), optionally cropped to a region the user drags out.
// OpenCluely matched capture sources by pixel size, which picks the wrong
// screen on scaled or same-size multi-monitor setups. Electron exposes the
// display id on each source, so match on that instead.
const path = require('path');
const { desktopCapturer, screen, BrowserWindow, ipcMain } = require('electron');
const log = require('./logger').create('CAPTURE');
const captureProtection = require('./capture-protection');

const MAX_WIDTH = 1600; // plenty for reading code/text, keeps image tokens low

function displayUnderCursor() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

async function captureScreen({ display = displayUnderCursor(), rect = null } = {}) {
  const scale = display.scaleFactor || 1;
  const size = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };

  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  if (!sources.length) throw new Error('No screen available to capture. On macOS, grant Screen Recording permission.');

  const source = sources.find((s) => s.display_id && s.display_id === String(display.id)) || sources[0];
  let image = source.thumbnail;
  if (!image || image.isEmpty()) throw new Error('Screen capture returned an empty image. Check screen-recording permission.');

  if (rect) {
    const { width: iw, height: ih } = image.getSize();
    const fx = iw / display.size.width;
    const fy = ih / display.size.height;
    const crop = {
      x: Math.max(0, Math.round(rect.x * fx)),
      y: Math.max(0, Math.round(rect.y * fy)),
      width: Math.round(rect.width * fx),
      height: Math.round(rect.height * fy),
    };
    crop.width = Math.max(1, Math.min(crop.width, iw - crop.x));
    crop.height = Math.max(1, Math.min(crop.height, ih - crop.y));
    image = image.crop(crop);
  }

  const { width } = image.getSize();
  if (width > MAX_WIDTH) image = image.resize({ width: MAX_WIDTH, quality: 'good' });

  const jpeg = image.toJPEG(82);
  log.debug('captured', { display: display.id, region: !!rect, size: image.getSize(), bytes: jpeg.length });
  return { mime: 'image/jpeg', data: jpeg.toString('base64'), name: rect ? 'screen-region.jpg' : 'screen.jpg', size: image.getSize(), bytes: jpeg.length };
}

// Full-screen dimmed layer on the cursor's display; the user drags a box.
// Resolves to { display, rect } in display-relative DIPs, or null on Esc.
function selectRegion(stealth) {
  const display = displayUnderCursor();
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      ...display.bounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      fullscreenable: false,
      enableLargerThanScreen: true,
      show: false,
      webPreferences: { preload: path.join(__dirname, '..', 'preload', 'preload.js'), contextIsolation: true, sandbox: true },
    });
    win.setAlwaysOnTop(true, 'screen-saver', 2);
    captureProtection.addToolWindow(win);
    win.setContentProtection(!!stealth);
    captureProtection.setEnabled(!!stealth);
    win.setBounds(display.bounds);
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      ipcMain.removeListener('region:done', onDone);
      if (!win.isDestroyed()) win.close();
      // Give the compositor a beat to remove the selection layer before capture.
      setTimeout(() => resolve(value), 120);
    };
    const onDone = (e, rect) => {
      if (e.sender !== win.webContents) return;
      if (!rect || rect.width < 8 || rect.height < 8) finish(null);
      else finish({ display, rect });
    };
    ipcMain.on('region:done', onDone);
    win.on('closed', () => finish(null));
    win.once('ready-to-show', () => {
      win.show();
      win.focus();
    });
    win.loadURL('app://local/select.html');
  });
}

module.exports = { captureScreen, selectRegion, displayUnderCursor };
