(() => {
  'use strict';
  if (window.frameElement || !window.api?.isWeb) return;

  const frame = document.createElement('iframe');
  frame.id = 'overlayFrame';
  frame.src = '/overlay.html';
  frame.title = 'InterviewMe Copilot Overlay';
  frame.allow = 'microphone; display-capture; clipboard-write';
  Object.assign(frame.style, {
    position: 'fixed',
    top: '6px',
    left: '50%',
    transform: 'translateX(-50%)',
    width: '440px',
    maxWidth: 'calc(100vw - 24px)',
    height: '66px',
    border: '0',
    background: 'transparent',
    zIndex: '1000',
    pointerEvents: 'auto',
    opacity: '1',
    visibility: 'visible',
    transition: 'opacity .15s ease',
  });
  document.body.appendChild(frame);

  let visible = true;
  let offsetX = 0;
  let offsetY = 0;
  let configuredWidth = 780;

  function setVisible(on) {
    visible = !!on;
    frame.style.visibility = visible ? 'visible' : 'hidden';
    frame.style.opacity = visible ? '1' : '0';
    frame.style.pointerEvents = visible ? 'auto' : 'none';
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'overlay:fit') {
      const maxH = Math.round(window.innerHeight * 0.85);
      const h = typeof d.height === 'object' ? d.height.height : d.height;
      const w = typeof d.height === 'object' ? d.height.width : d.width;
      frame.style.height = `${Math.max(60, Math.min(maxH, Number(h) || 66))}px`;
      if (w) frame.style.width = `${Math.min(configuredWidth, Number(w))}px`;
    } else if (d.type === 'overlay:drag') {
      offsetX += Number(d.dx) || 0;
      offsetY = Math.max(0, Math.min(window.innerHeight - 60, offsetY + (Number(d.dy) || 0)));
      frame.style.transform = `translate(calc(-50% + ${offsetX}px), ${offsetY}px)`;
    } else if (d.type === 'overlay:visibility') {
      setVisible(d.visible);
    } else if (d.type === 'overlay:reset-position') {
      offsetX = 0;
      offsetY = 0;
      frame.style.transform = 'translateX(-50%)';
      setVisible(true);
    }
  });

  window.api.on('overlay:visibility', ({ visible: next }) => setVisible(next));
  window.api.on('overlay:reset-position', () => {
    offsetX = 0;
    offsetY = 0;
    frame.style.transform = 'translateX(-50%)';
    setVisible(true);
  });
  window.api.on('config:changed', (st) => {
    const w = st?.config?.ui?.width;
    if (w) configuredWidth = w;
    const op = st?.config?.ui?.opacity;
    if (visible && typeof op === 'number') frame.style.opacity = String(op);
  });

  window.api.on('overlay:region-capture', async (opts) => {
    try {
      const shot = await window.api.captureScreenFrame();
      if (!shot) {
        window.api.invoke('ai:run', {
          action: opts?.question ? 'ask' : 'assist',
          question: opts?.question || '',
          smart: !!opts?.smart,
          attachments: opts?.attachments || [],
          useScreen: false,
        });
        return;
      }
      const overlay = document.createElement('div');
      Object.assign(overlay.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '2000',
        background: 'rgba(8, 9, 14, 0.72)',
        cursor: 'crosshair',
        display: 'grid',
        placeItems: 'center',
      });
      const img = document.createElement('img');
      img.src = `data:${shot.mime};base64,${shot.data}`;
      Object.assign(img.style, {
        maxWidth: '92vw',
        maxHeight: '88vh',
        borderRadius: '10px',
        boxShadow: '0 20px 60px rgba(0,0,0,0.6)',
        userSelect: 'none',
        pointerEvents: 'none',
      });
      const hint = document.createElement('div');
      hint.textContent = 'Drag to select a region of the captured screen · Esc to cancel';
      Object.assign(hint.style, {
        position: 'fixed',
        top: '20px',
        left: '50%',
        transform: 'translateX(-50%)',
        padding: '8px 16px',
        borderRadius: '999px',
        background: 'rgba(17,18,24,0.92)',
        border: '1px solid rgba(255,255,255,0.14)',
        color: '#eceef4',
        fontSize: '13px',
      });
      const box = document.createElement('div');
      Object.assign(box.style, {
        position: 'fixed',
        border: '1.5px solid #7c8cff',
        borderRadius: '4px',
        background: 'rgba(124, 140, 255, 0.12)',
        display: 'none',
        pointerEvents: 'none',
      });
      overlay.append(img, hint, box);
      document.body.appendChild(overlay);

      let start = null;
      let rect = null;
      const cleanup = () => {
        window.removeEventListener('keydown', onKey);
        overlay.remove();
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') cleanup();
      };
      window.addEventListener('keydown', onKey);

      overlay.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0) return;
        start = { x: ev.clientX, y: ev.clientY };
        box.style.display = 'block';
      });
      overlay.addEventListener('mousemove', (ev) => {
        if (!start) return;
        rect = {
          x: Math.min(start.x, ev.clientX),
          y: Math.min(start.y, ev.clientY),
          width: Math.abs(ev.clientX - start.x),
          height: Math.abs(ev.clientY - start.y),
        };
        Object.assign(box.style, {
          left: `${rect.x}px`,
          top: `${rect.y}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
      });
      overlay.addEventListener('mouseup', () => {
        if (!start) return;
        start = null;
        const imgRect = img.getBoundingClientRect();
        cleanup();
        if (!rect || rect.width < 8 || rect.height < 8) return;
        const scaleX = img.naturalWidth / imgRect.width;
        const scaleY = img.naturalHeight / imgRect.height;
        const cx = Math.max(0, Math.round((rect.x - imgRect.left) * scaleX));
        const cy = Math.max(0, Math.round((rect.y - imgRect.top) * scaleY));
        const cw = Math.max(1, Math.min(Math.round(rect.width * scaleX), img.naturalWidth - cx));
        const ch = Math.max(1, Math.min(Math.round(rect.height * scaleY), img.naturalHeight - cy));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        canvas.getContext('2d').drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
        const url = canvas.toDataURL('image/jpeg', 0.85);
        window.api.invoke('ai:run', {
          action: opts?.question ? 'ask' : 'assist',
          question: opts?.question || '',
          smart: !!opts?.smart,
          attachments: opts?.attachments || [],
          screenshot: { mime: 'image/jpeg', data: url.slice(url.indexOf(',') + 1), name: 'screen-region.jpg' },
        });
      });
    } catch {
      /* user cancelled screen picker */
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
      e.preventDefault();
      setVisible(!visible);
    }
  });
})();
