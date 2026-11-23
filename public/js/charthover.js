// Hover read-out for the small SVG charts: a vertical line follows the pointer, a dot sits on each series,
// and a box shows the time and every value at that point. Works with mouse, pen and touch, and with the keyboard
// (focus the chart, then ← → to step, Home / End to jump).
//
// attachHover(wrap, { t0, t1, series: [{ name, points: [[t, v], …], cls, fmt }], fmtTime, extra(t) → html, marks })
//   wrap   : the element holding the <svg> (position: relative is set here)
//   marks  : optional [{ t, html }] shown in the box when the pointer is near them (e.g. trades)
import { esc } from './ui.js';

const idxAt = (pts, t) => {
  let lo = 0, hi = pts.length - 1;
  if (t <= pts[0][0]) return 0;
  if (t >= pts[hi][0]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] <= t) lo = m; else hi = m; }
  return t - pts[lo][0] < pts[hi][0] - t ? lo : hi;
};

export function attachHover(wrap, opts) {
  const svg = wrap.querySelector('svg');
  if (!svg || !opts.series?.length || opts.series[0].points.length < 2) return;
  const { t0, t1 } = opts;
  const vb = svg.viewBox.baseVal;
  const W = vb.width, H = vb.height;
  const yOf = opts.y; // value → viewBox y
  wrap.style.position = 'relative';
  wrap.classList.add('hoverable');
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('aria-describedby', '');
  const ns = 'http://www.w3.org/2000/svg';
  const g = document.createElementNS(ns, 'g');
  g.setAttribute('class', 'hv');
  g.style.display = 'none';
  const vline = document.createElementNS(ns, 'line');
  vline.setAttribute('class', 'hv-line'); vline.setAttribute('y1', '0'); vline.setAttribute('y2', String(H)); vline.setAttribute('vector-effect', 'non-scaling-stroke');
  g.appendChild(vline);
  // dots are HTML so they stay round on a stretched SVG
  const dots = opts.series.map((s) => { const d = document.createElement('span'); d.className = `hv-dot ${s.cls || ''}`; d.hidden = true; wrap.appendChild(d); return d; });
  svg.appendChild(g);
  const tip = document.createElement('div');
  tip.className = 'hv-tip';
  tip.setAttribute('role', 'status');
  tip.hidden = true;
  wrap.appendChild(tip);
  let cur = null;

  const show = (t) => {
    t = Math.min(t1, Math.max(t0, t));
    cur = t;
    opts.onMove?.(t);
    const box = svg.getBoundingClientRect(), wb = wrap.getBoundingClientRect();
    const sx = box.width / W, sy = box.height / H;
    const xv = ((t - t0) / (t1 - t0 || 1)) * W;
    vline.setAttribute('x1', xv.toFixed(2)); vline.setAttribute('x2', xv.toFixed(2));
    g.style.display = '';
    const rows = [];
    opts.series.forEach((s, i) => {
      if (!s.points?.length) { dots[i].hidden = true; return; }
      const p = s.points[idxAt(s.points, t)];
      dots[i].hidden = false;
      dots[i].style.left = `${box.left - wb.left + ((p[0] - t0) / (t1 - t0 || 1)) * W * sx}px`;
      dots[i].style.top = `${box.top - wb.top + yOf(p[1]) * sy}px`;
      rows.push(`<div class="r"><span class="k ${s.cls || ''}"></span><span>${esc(s.name)}</span><b>${s.fmt(p[1], p)}</b></div>`);
    });
    const at = opts.series[0].points[idxAt(opts.series[0].points, t)][0];
    const extra = opts.extra ? opts.extra(at) : '';
    const near = (opts.marks || []).filter((m) => Math.abs(m.t - t) <= (t1 - t0) / 120);
    tip.innerHTML = `<div class="h">${esc(opts.fmtTime(at))}</div>${rows.join('')}${extra ? `<div class="x">${extra}</div>` : ''}${near.map((m) => `<div class="m">${m.html}</div>`).join('')}`;
    tip.hidden = false;
    // keep the box inside the chart: right of the line, or left of it near the right edge
    const px = box.left - wb.left + xv * sx;
    const tw = tip.offsetWidth, wrapW = wrap.clientWidth;
    let left = px + 12;
    if (left + tw > wrapW - 4) left = px - tw - 12;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, box.top - wb.top + 4)}px`;
  };
  const hide = () => { g.style.display = 'none'; tip.hidden = true; dots.forEach((d) => { d.hidden = true; }); cur = null; opts.onMove?.(null); };
  const tAt = (clientX) => { const box = svg.getBoundingClientRect(); return t0 + ((clientX - box.left) / box.width) * (t1 - t0); };
  svg.addEventListener('pointermove', (e) => show(tAt(e.clientX)));
  svg.addEventListener('pointerdown', (e) => show(tAt(e.clientX)));
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    const pts = opts.series[0].points;
    let i = cur == null ? pts.length - 1 : idxAt(pts, cur);
    const step = Math.max(1, Math.round(pts.length / 100));
    if (e.key === 'ArrowLeft') i = Math.max(0, i - step);
    else if (e.key === 'ArrowRight') i = Math.min(pts.length - 1, i + step);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = pts.length - 1;
    else if (e.key === 'Escape') return hide();
    else return;
    e.preventDefault();
    show(pts[i][0]);
  });
  return { show, hide };
}
