(() => {
  'use strict';
  if (window.api) return;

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
    'overlay:visibility', 'overlay:region-capture', 'overlay:reset-position',
  ]);

  const listeners = new Map();
  let ws = null;
  let reconnectTimer = null;
  let displayStream = null;

  function emitLocal(channel, payload) {
    const set = listeners.get(channel);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (e) {
        console.error(e);
      }
    }
  }

  function connectWs() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'event' && EVENTS.has(msg.channel)) {
          emitLocal(msg.channel, msg.payload);
        }
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWs, 1200);
    };
  }

  connectWs();

  function hasLiveDisplayStream() {
    return displayStream && displayStream.getVideoTracks().some((t) => t.readyState === 'live');
  }

  async function captureScreenFrame(rect = null) {
    if (!navigator.mediaDevices?.getDisplayMedia) return null;
    if (!hasLiveDisplayStream()) {
      displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        displayStream = null;
      });
    }
    const video = document.createElement('video');
    video.srcObject = displayStream;
    video.muted = true;
    await video.play();
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;

    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (rect && rect.width >= 8 && rect.height >= 8) {
      const fx = vw / window.innerWidth;
      const fy = vh / window.innerHeight;
      sx = Math.max(0, Math.round(rect.x * fx));
      sy = Math.max(0, Math.round(rect.y * fy));
      sw = Math.max(1, Math.min(Math.round(rect.width * fx), vw - sx));
      sh = Math.max(1, Math.min(Math.round(rect.height * fy), vh - sy));
    }

    const scale = sw > 1600 ? 1600 / sw : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    canvas.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    video.srcObject = null;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    return {
      mime: 'image/jpeg',
      data: dataUrl.slice(dataUrl.indexOf(',') + 1),
      name: rect ? 'screen-region.jpg' : 'screen.jpg',
    };
  }

  async function postIpc(channel, args) {
    const res = await fetch('/api/ipc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel, args }),
    });
    const json = await res.json();
    return json.result;
  }

  const platform = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? 'darwin' : /Win/i.test(navigator.platform || navigator.userAgent) ? 'win32' : 'linux';

  window.api = {
    isWeb: true,
    platform,
    invoke: async (channel, ...args) => {
      if (!INVOKE.has(channel)) return Promise.reject(new Error(`blocked channel ${channel}`));
      if (channel === 'clipboard:write') {
        try {
          await navigator.clipboard.writeText(String(args[0] || ''));
        } catch {
          /* ignore */
        }
        return true;
      }
      if (channel === 'shell:open') {
        return true;
      }
      if (channel === 'overlay:show' || channel === 'overlay:hide' || channel === 'overlay:reset-position') {
        const visible = channel !== 'overlay:hide';
        emitLocal('overlay:visibility', { visible });
        if (channel === 'overlay:reset-position') emitLocal('overlay:reset-position', {});
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'overlay:visibility', visible }, '*');
          if (channel === 'overlay:reset-position') window.parent.postMessage({ type: 'overlay:reset-position' }, '*');
        }
        return postIpc(channel, args);
      }
      if (channel === 'ai:run') {
        const opts = { ...(args[0] || {}) };
        if (opts.useScreen && !opts.screenshot && hasLiveDisplayStream()) {
          try {
            opts.screenshot = await captureScreenFrame();
          } catch {
            /* proceed without screenshot */
          }
        }
        return postIpc(channel, [opts]);
      }
      return postIpc(channel, args);
    },
    send: (channel, ...args) => {
      if (!SEND.has(channel)) return;
      if (channel === 'audio:frame' || channel === 'audio:segment') {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const speaker = args[0] === 'me' ? 0 : 1;
        const bytes = args[1] instanceof Uint8Array ? args[1] : new Uint8Array(args[1]);
        const packet = new Uint8Array(2 + bytes.length);
        packet[0] = channel === 'audio:frame' ? 1 : 2;
        packet[1] = speaker;
        packet.set(bytes, 2);
        ws.send(packet.buffer);
        return;
      }
      if (window.parent && window.parent !== window) {
        if (channel === 'overlay:fit') window.parent.postMessage({ type: 'overlay:fit', height: args[0] }, '*');
        else if (channel === 'overlay:mouse') window.parent.postMessage({ type: 'overlay:mouse', interactive: !!args[0] }, '*');
        else if (channel === 'overlay:moved') window.parent.postMessage({ type: 'overlay:moved' }, '*');
      }
    },
    on: (channel, fn) => {
      if (!EVENTS.has(channel)) return () => {};
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel).add(fn);
      return () => listeners.get(channel)?.delete(fn);
    },
    captureScreenFrame,
  };
})();
