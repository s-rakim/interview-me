'use strict';
// Win32 protection for every top-level window owned by this Electron process.
// Electron's setContentProtection remains in place; this adds coverage for
// native menus, dialogs, tooltips and other windows not exposed as BrowserWindow.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const log = require('./logger').create('PROTECT');

let child = null;
let enabled = false;
let stopping = false;

function helperPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'capture-protection.exe')
    : path.join(__dirname, 'native', 'CaptureProtection.exe');
}

function send(command) {
  if (!child || child.exitCode !== null || !child.stdin.writable) return false;
  try {
    child.stdin.write(`${command}\n`);
    return true;
  } catch (e) {
    log.warn('could not command native protection helper', e.message);
    return false;
  }
}

function start(initiallyEnabled) {
  if (process.platform !== 'win32' || child) return;
  const executable = helperPath();
  if (!fs.existsSync(executable)) {
    log.warn('native protection helper missing; BrowserWindow protection remains active', executable);
    return;
  }
  enabled = !!initiallyEnabled;
  try {
    child = spawn(executable, ['--pid', String(process.pid)], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
  } catch (e) {
    log.warn('could not start native protection helper', e.message);
    return;
  }
  let stdout = '';
  let stderr = '';
  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      let newline;
      while ((newline = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!line) continue;
        try {
          const event = JSON.parse(line);
          if (/error/.test(event.type)) log.warn(event.type, event.message);
          else log.debug(event.type, event.message);
        } catch {
          log.debug('native helper output', line);
        }
      }
    });
  }
  if (child.stderr) {
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
  }
  child.on('error', (e) => log.warn('native protection helper failed', e.message));
  child.on('exit', (code, signal) => {
    if (!stopping && code !== 0) log.warn('native protection helper exited', { code, signal, stderr });
    child = null;
  });
  send(`enable ${enabled ? 1 : 0}`);
}

function setEnabled(value) {
  enabled = !!value;
  send(`enable ${enabled ? 1 : 0}`);
}

function addToolWindow(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  const handle = win.getNativeWindowHandle();
  if (handle.length === 8) send(`tool-window 0x${handle.readBigUInt64LE().toString(16)}`);
  else if (handle.length === 4) send(`tool-window 0x${handle.readUInt32LE(0).toString(16)}`);
}

function focusWindow(win) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  const handle = win.getNativeWindowHandle();
  if (handle.length === 8) send(`focus 0x${handle.readBigUInt64LE().toString(16)}`);
  else if (handle.length === 4) send(`focus 0x${handle.readUInt32LE(0).toString(16)}`);
}

function stop() {
  stopping = true;
  if (!child) return;
  send('stop');
  const processToStop = child;
  setTimeout(() => {
    if (processToStop.exitCode === null) processToStop.kill();
  }, 250).unref();
}

module.exports = { start, setEnabled, addToolWindow, focusWindow, stop };
