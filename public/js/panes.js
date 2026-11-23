// Drag bars between the panes: boards list | chat | workspace.
// Drag, or focus a bar and use ← → (Shift for bigger steps); double-click resets. Widths are kept in localStorage.
const KEY = 'tb.panes';
const DEF = { side: 160, left: 380 };
const LIM = { side: [110, 360], left: [280, 760] };
const MIN_CANVAS = 420;

export function initPanes(app) {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const w = { side: saved.side ?? DEF.side, left: saved.left ?? DEF.left };
  const clamp = (name, v) => {
    const [lo, hi] = LIM[name];
    const other = name === 'side' ? w.left : w.side;
    const room = window.innerWidth - (app.classList.contains('side-hidden') && name === 'left' ? 0 : other) - MIN_CANVAS;
    return Math.round(Math.max(lo, Math.min(hi, room, v)));
  };
  const apply = () => {
    app.style.setProperty('--side-w', w.side + 'px');
    app.style.setProperty('--left-w', w.left + 'px');
    for (const bar of app.querySelectorAll('.pane-bar')) {
      const name = bar.dataset.pane;
      bar.setAttribute('aria-valuenow', String(w[name]));
      bar.setAttribute('aria-valuemin', String(LIM[name][0]));
      bar.setAttribute('aria-valuemax', String(LIM[name][1]));
    }
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(w)); } catch {} };
  for (const [name, label] of [['side', 'Resize the boards list'], ['left', 'Resize the chat']]) {
    const bar = document.createElement('div');
    bar.className = 'pane-bar';
    bar.dataset.pane = name;
    bar.tabIndex = 0;
    bar.setAttribute('role', 'separator');
    bar.setAttribute('aria-orientation', 'vertical');
    bar.setAttribute('aria-label', label);
    bar.title = `${label} (drag; double-click to reset)`;
    app.appendChild(bar);
    let startX = 0, startW = 0;
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      startX = e.clientX; startW = w[name];
      bar.setPointerCapture(e.pointerId);
      app.classList.add('resizing');
    });
    bar.addEventListener('pointermove', (e) => {
      if (!bar.hasPointerCapture(e.pointerId)) return;
      w[name] = clamp(name, startW + e.clientX - startX);
      apply();
    });
    const end = (e) => { if (bar.hasPointerCapture?.(e.pointerId)) bar.releasePointerCapture(e.pointerId); app.classList.remove('resizing'); save(); window.dispatchEvent(new Event('resize')); };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    bar.addEventListener('dblclick', () => { w[name] = clamp(name, DEF[name]); apply(); save(); window.dispatchEvent(new Event('resize')); });
    bar.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 40 : 10;
      if (e.key === 'ArrowLeft') w[name] = clamp(name, w[name] - step);
      else if (e.key === 'ArrowRight') w[name] = clamp(name, w[name] + step);
      else if (e.key === 'Home') w[name] = LIM[name][0];
      else if (e.key === 'End') w[name] = clamp(name, LIM[name][1]);
      else return;
      e.preventDefault();
      apply(); save();
    });
  }
  // keep the workspace usable when the window gets smaller
  window.addEventListener('resize', () => { w.left = clamp('left', w.left); w.side = clamp('side', w.side); apply(); });
  apply();
}
