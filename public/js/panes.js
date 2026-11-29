// Drag bars between the panes: boards list | chat | workspace.
// Drag, or focus a bar and use ← → (Shift for bigger steps); double-click resets. Widths are kept in localStorage.
const KEY = 'tb.panes';
const DEF = { side: 160, left: 380 };
const LIM = { side: [110, 360], left: [280, 760] };
const MIN_CANVAS = 420;

// widths are saved in this browser at once (no jump at the next load) and in the app (Settings), so other
// browsers and computers that open Tradeboard get them too
export function initPanes(app) {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
  const w = { side: saved.side ?? DEF.side, left: saved.left ?? DEF.left, at: Number(saved.at) || 0 };
  // keepalive lets the request finish even if the page reloads or closes right after.
  let pending = false;
  const send = () => {
    if (!pending) return;
    pending = false;
    fetch('/api/settings', { method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ panes: { side: w.side, left: w.left, at: w.at } }) }).catch(() => {});
  };
  // every change is sent at once (a save left for later can be lost when the page reloads); each carries
  // the time it was chosen and the app keeps the newest, so requests arriving out of order do no harm
  const saveServer = () => { pending = true; send(); };

  addEventListener('pagehide', send);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') send(); });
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
  const save = (now = false) => { w.at = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(w)); } catch {} saveServer(now); };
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
    const end = (e) => { if (bar.hasPointerCapture?.(e.pointerId)) bar.releasePointerCapture(e.pointerId); app.classList.remove('resizing'); save(true); window.dispatchEvent(new Event('resize')); };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    bar.addEventListener('dblclick', () => { w[name] = clamp(name, DEF[name]); apply(); save(true); window.dispatchEvent(new Event('resize')); });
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
  // keep the workspace usable when the window gets smaller (shown narrower, the saved widths stay)
  window.addEventListener('resize', () => { const keep = { ...w }; w.left = clamp('left', w.left); w.side = clamp('side', w.side); apply(); Object.assign(w, keep); });
  apply();
  // the widths saved in the app win over this browser's copy (another browser may have changed them)
  return {
    fromSettings(p) {
      if (!p || (p.side === w.side && p.left === w.left)) return;
      // an older choice (a reload that came back before the newest one was saved) does not win
      if (w.at && !(Number(p.at) > w.at)) return;
      w.side = p.side ?? w.side; w.left = p.left ?? w.left;
      try { localStorage.setItem(KEY, JSON.stringify(w)); } catch {}
      apply();
      window.dispatchEvent(new Event('resize'));
    }
  };
}
