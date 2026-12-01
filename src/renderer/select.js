(() => {
  const box = document.getElementById('box');
  const size = document.getElementById('size');
  const hint = document.getElementById('hint');
  let start = null;
  let rect = null;

  const draw = (x, y) => {
    rect = {
      x: Math.min(start.x, x),
      y: Math.min(start.y, y),
      width: Math.abs(x - start.x),
      height: Math.abs(y - start.y),
    };
    Object.assign(box.style, { display: 'block', left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    size.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
  };

  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    start = { x: e.clientX, y: e.clientY };
    hint.style.display = 'none';
    draw(e.clientX, e.clientY);
  });
  window.addEventListener('mousemove', (e) => start && draw(e.clientX, e.clientY));
  window.addEventListener('mouseup', () => {
    if (!start) return;
    start = null;
    window.api.send('region:done', rect);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.api.send('region:done', null);
  });
  window.addEventListener('contextmenu', () => window.api.send('region:done', null));
})();
