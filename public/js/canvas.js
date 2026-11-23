// The board canvas: pan, zoom, drag blocks, draw and remove links.
import { WIDTH, PORT_Y, signalCard, triggerCard, actionCard, loadChart, colorCoins, wireChartHover } from './cards.js';

export class BoardView {
  constructor({ viewport, world, nodesEl, edgesEl, onMove, onConnect, onEdgeClick, ctx }) {
    Object.assign(this, { viewport, world, nodesEl, edgesEl, onMove, onConnect, onEdgeClick, ctx });
    this.view = { x: 0, y: 0, k: 1 };
    this.board = null;
    this.html = new Map();
    this.#wire();
  }

  setBoard(board, { fit = false } = {}) {
    const changed = this.board?.id !== board.id;
    this.board = board;
    if (changed) {
      this.html.clear();
      this.nodesEl.innerHTML = '';
      const saved = JSON.parse(localStorage.getItem('tb.view.' + board.id) || 'null');
      if (saved && !fit) this.view = saved; else this.pendingFit = true;
    }
    this.render();
    if (this.pendingFit || fit) { this.pendingFit = false; requestAnimationFrame(() => this.fit()); }
  }

  render() {
    const b = this.board;
    if (!b) return;
    const keep = new Set();
    let ti = 0;
    for (const n of b.nodes) {
      keep.add(n.id);
      const idx = n.type === 'trigger' ? ++ti : 0;
      const html = n.type === 'signal' ? signalCard(n, b) : n.type === 'trigger' ? triggerCard(n, b, idx) : actionCard(n, b, this.ctx);
      let el = this.nodesEl.querySelector(`[data-id="${CSS.escape(n.id)}"]`);
      if (!el) {
        el = document.createElement('div');
        el.dataset.id = n.id;
        this.nodesEl.appendChild(el);
      }
      el.className = `node ${n.type}${n.state?.error ? ' err' : ''}${n.type === 'trigger' && n.state?.status === 'done' ? ' fired' : ''}`;
      el.style.left = (n.x ?? 0) + 'px';
      el.style.top = (n.y ?? 0) + 'px';
      el.style.width = WIDTH[n.type] + 'px';
      // do not replace a card while the user types in it
      const typing = el.contains(document.activeElement) && document.activeElement.matches('input:not([type=range]), textarea');
      if (this.html.get(n.id) !== html && !typing) {
        el.innerHTML = html;
        this.html.set(n.id, html);
        colorCoins(el);
        for (const c of el.querySelectorAll('[data-chart]')) this.#fillChart(c);
      }
    }
    for (const el of [...this.nodesEl.children]) if (!keep.has(el.dataset.id)) { el.remove(); this.html.delete(el.dataset.id); }
    this.drawEdges();
    this.#apply();
  }

  async #fillChart(el) {
    const key = el.dataset.chart;
    const html = await loadChart(key);
    for (const c of this.nodesEl.querySelectorAll(`[data-chart="${CSS.escape(key)}"]`)) { if (c.innerHTML !== html) { c.innerHTML = html; delete c.dataset.hoverWired; } wireChartHover(c); }
  }
  refreshCharts() { for (const c of this.nodesEl.querySelectorAll('[data-chart]')) loadChart(c.dataset.chart, true).then((h) => { if (c.innerHTML !== h) { c.innerHTML = h; delete c.dataset.hoverWired; } wireChartHover(c); }); }

  // the centre of a block's dot, read from the page so lines always meet it, whatever the CSS
  portPos(id, side) {
    const n = this.board.nodes.find((x) => x.id === id);
    if (!n) return null;
    const el = this.nodesEl?.querySelector(`.node[data-id="${CSS.escape(id)}"]`);
    const dot = el?.querySelector(`.port.${side}`);
    if (dot && dot.offsetWidth) {
      return { x: n.x + el.clientLeft + dot.offsetLeft + dot.offsetWidth / 2, y: n.y + el.clientTop + dot.offsetTop + dot.offsetHeight / 2 };
    }
    return { x: n.x + (side === 'out' ? WIDTH[n.type] : 0), y: n.y + PORT_Y + 1.5 };
  }

  drawEdges() {
    const b = this.board;
    const parts = [];
    for (const e of b.edges) {
      const a = this.portPos(e.from, 'out'), z = this.portPos(e.to, 'in');
      if (!a || !z) continue;
      const d = curve(a, z);
      const src = b.nodes.find((n) => n.id === e.from);
      const live = src?.type === 'signal' ? src.state?.value : src?.state?.status === 'done';
      parts.push(`<path class="hit" data-edge="${e.id}" d="${d}"/><path d="${d}" class="${live ? 'live' : ''}"/>`);
    }
    if (this.draft) parts.push(`<path class="draft" d="${curve(this.draft.a, this.draft.z)}"/>`);
    this.edgesEl.innerHTML = `<g transform="translate(10000,10000)">${parts.join('')}</g>`;
  }

  #apply() {
    const { x, y, k } = this.view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    if (this.board) localStorage.setItem('tb.view.' + this.board.id, JSON.stringify(this.view));
    // dotted background follows the board
    const canvas = this.viewport.parentElement;
    canvas.style.backgroundPosition = `${x}px ${y}px`;
    canvas.style.backgroundSize = `${22 * k}px ${22 * k}px`;
  }

  zoom(f, cx, cy) {
    const r = this.viewport.getBoundingClientRect();
    cx ??= r.width / 2; cy ??= r.height / 2;
    const k = Math.min(2, Math.max(0.25, this.view.k * f));
    this.view.x = cx - ((cx - this.view.x) * k) / this.view.k;
    this.view.y = cy - ((cy - this.view.y) * k) / this.view.k;
    this.view.k = k;
    this.#apply();
  }

  fit() {
    const els = [...this.nodesEl.children];
    const r = this.viewport.getBoundingClientRect();
    if (!els.length) { this.view = { x: 0, y: 0, k: 1 }; return this.#apply(); }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const el of els) {
      const x = parseFloat(el.style.left), y = parseFloat(el.style.top);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + el.offsetWidth); y1 = Math.max(y1, y + el.offsetHeight);
    }
    const padTop = 70, pad = 40;
    const k = Math.min(1, (r.width - 2 * pad) / (x1 - x0), (r.height - padTop - pad) / (y1 - y0));
    this.view = { k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: padTop + (r.height - padTop - pad - (y1 - y0) * k) / 2 - y0 * k };
    this.#apply();
  }

  // center of the visible area, in board coordinates
  center() {
    const r = this.viewport.getBoundingClientRect();
    return { x: (r.width / 2 - this.view.x) / this.view.k, y: (r.height / 2 - this.view.y) / this.view.k };
  }
  toWorld(cx, cy) {
    const r = this.viewport.getBoundingClientRect();
    return { x: (cx - r.left - this.view.x) / this.view.k, y: (cy - r.top - this.view.y) / this.view.k };
  }

  #wire() {
    const vp = this.viewport;
    let mode = null, start = null;
    vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const port = e.target.closest('[data-port="out"]');
      const head = e.target.closest('[data-drag]');
      const nodeEl = e.target.closest('.node');
      if (port) {
        const id = port.closest('.node').dataset.id;
        mode = 'connect'; start = { id };
        this.draft = { a: this.portPos(id, 'out'), z: this.toWorld(e.clientX, e.clientY) };
        port.classList.add('armed');
        vp.setPointerCapture(e.pointerId);
        e.preventDefault();
      } else if (head && !e.target.closest('button')) {
        const n = this.board.nodes.find((x) => x.id === nodeEl.dataset.id);
        mode = 'drag'; start = { n, el: nodeEl, px: e.clientX, py: e.clientY, x: n.x, y: n.y, moved: false };
        vp.setPointerCapture(e.pointerId);
        e.preventDefault();
      } else if (!nodeEl && !e.target.closest('.empty')) {
        mode = 'pan'; start = { px: e.clientX, py: e.clientY, x: this.view.x, y: this.view.y, moved: false };
        vp.classList.add('panning');
        vp.setPointerCapture(e.pointerId);
      }
    });
    vp.addEventListener('pointermove', (e) => {
      if (!mode) return;
      if (mode === 'pan') {
        this.view.x = start.x + e.clientX - start.px; this.view.y = start.y + e.clientY - start.py;
        if (Math.abs(e.clientX - start.px) + Math.abs(e.clientY - start.py) > 3) start.moved = true;
        this.#apply();
      } else if (mode === 'drag') {
        const dx = (e.clientX - start.px) / this.view.k, dy = (e.clientY - start.py) / this.view.k;
        if (Math.abs(dx) + Math.abs(dy) > 2) start.moved = true;
        start.n.x = Math.round(start.x + dx); start.n.y = Math.round(start.y + dy);
        start.el.style.left = start.n.x + 'px'; start.el.style.top = start.n.y + 'px';
        this.drawEdges();
      } else if (mode === 'connect') {
        this.draft.z = this.toWorld(e.clientX, e.clientY);
        this.drawEdges();
      }
    });
    const end = (e) => {
      if (!mode) return;
      if (mode === 'drag' && start.moved) this.onMove(start.n);
      if (mode === 'pan') {
        vp.classList.remove('panning');
        if (!start.moved && e.type === 'pointerup') {
          // a click on an edge (edges sit under the viewport's own events)
          const hit = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.dataset?.edge);
          if (hit) this.onEdgeClick(hit.dataset.edge, e);
        }
      }
      if (mode === 'connect') {
        const target = document.elementsFromPoint(e.clientX, e.clientY).map((x) => x.closest?.('.node')).find(Boolean);
        this.draft = null;
        this.nodesEl.querySelectorAll('.armed').forEach((x) => x.classList.remove('armed'));
        if (target && target.dataset.id !== start.id) this.onConnect(start.id, target.dataset.id);
        this.drawEdges();
      }
      mode = null;
    };
    vp.addEventListener('pointerup', end);
    vp.addEventListener('pointercancel', end);
    vp.addEventListener('wheel', (e) => {
      if (e.target.closest('input[type=range]')) return;
      e.preventDefault();
      const r = vp.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else { this.view.x -= e.deltaX; this.view.y -= e.deltaY; this.#apply(); }
    }, { passive: false });
  }
}

function curve(a, z) {
  const dx = Math.max(40, Math.abs(z.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${z.x - dx},${z.y} ${z.x},${z.y}`;
}
