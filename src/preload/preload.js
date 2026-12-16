'use strict';
// The only bridge between the UI and the main process. Channels are
// allow-listed; the renderer never sees Node or API keys.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'state:get', 'config:set', 'config:import-opencluely',
  'ai:run', 'ai:cancel', 'ai:test', 'capture:region', 'insights:refresh',
  'stt:start', 'stt:stop', 'listening:set', 'listen:toggle',
  'files:add', 'files:remove',
  'overlay:hide', 'overlay:show', 'overlay:focus', 'overlay:reset-position', 'home:open',
  'session:current', 'session:list', 'session:read', 'session:delete', 'session:open-folder', 'session:reset', 'session:ask',
  'clipboard:write', 'shell:open', 'app:quit',
]);
const SEND = new Set(['audio:frame', 'audio:segment', 'overlay:fit', 'overlay:mouse', 'overlay:moved', 'region:done']);
const EVENTS = new Set([
  'ai:start', 'ai:delta', 'ai:done', 'ai:error', 'ai:cancelled',
  'transcript:partial', 'transcript:final', 'stt:error', 'insights',
  'hotkey', 'toast', 'config:changed', 'session:reset', 'sessions:changed', 'listening', 'home:tab', 'overlay:focus-input',
]);

contextBridge.exposeInMainWorld('api', {
  invoke: (channel, ...args) => {
    if (!INVOKE.has(channel)) return Promise.reject(new Error(`blocked channel ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  send: (channel, ...args) => {
    if (SEND.has(channel)) ipcRenderer.send(channel, ...args);
  },
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) return () => {};
    const wrapped = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  platform: process.platform,
});
