// Shared helpers: API calls, escaping, toasts, modals, menus, formatting.
// offline: the time of the copy shown (0 = online); the page shows a bar while it is set
export const OFFLINE = { since: 0, listeners: new Set() };
function offlineCopy(at) {
  const was = OFFLINE.since;
  OFFLINE.since = at;
  if (!!was !== !!at || (at && at < was)) for (const f of OFFLINE.listeners) try { f(at); } catch {}
}
export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try { res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) {
    offlineCopy(OFFLINE.since || Date.now());
    throw new Error(method === 'GET' ? 'You are offline.' : 'You are offline: this change was not saved. Your boards keep running on the server.');
  }
  const copied = res.headers.get('x-tb-offline');
  if (copied !== null) offlineCopy(Math.min(OFFLINE.since || Infinity, Number(copied) || Date.now()));
  else if (method === 'GET') offlineCopy(0);
  const j = await res.json().catch(() => ({}));
  if (res.status === 401 && j.login) { showLogin(); throw new Error('Sign in first'); }
  if (!res.ok) throw Object.assign(new Error(j.error || `Error ${res.status}`), { status: res.status, reauth: !!j.reauth });
  return j;
}

// a link from a post or feed: http(s) only, escaped; anything else becomes '#'
export const safeUrl = (u) => { try { const x = new URL(String(u || ''), location.href); return ['http:', 'https:'].includes(x.protocol) ? esc(x.href) : '#'; } catch { return '#'; } };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let toastTimer;
export function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), err ? 6000 : 2600);
}

// modal({title, body (html), wide, buttons:[{label, kind, act}], onOpen(el), onAction(act, el) -> false keeps it open})
export function modal({ title, body, wide = false, buttons = [], left = [], onOpen, onAction }) {
  const root = $('#modal-root');
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <header><h3>${esc(title)}</h3><button class="icon-btn" data-m="close" aria-label="Close">✕</button></header>
    <div class="body">${body}</div>
    ${buttons.length || left.length ? `<footer><div class="left-actions">${left.map((b) => `<button type="button" class="btn ${b.kind || ''}" data-m="${esc(b.act)}">${esc(b.label)}</button>`).join('')}</div>${buttons.map((b) => `<button type="button" class="btn ${b.kind || ''}" data-m="${esc(b.act)}">${esc(b.label)}</button>`).join('')}</footer>` : ''}
  </div>`;
  const el = back.firstElementChild;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && root.lastElementChild === back) close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const act = b.dataset.m;
    if (act === 'close' || act === 'cancel') return close();
    if (!onAction) return close();
    b.disabled = true;
    try { const keep = await onAction(act, el, b); if (keep !== false) close(); }
    catch (err) { toast(err.message, true); }
    finally { b.disabled = false; }
  });
  root.appendChild(back);
  el.close = close;
  onOpen?.(el);
  setTimeout(() => el.querySelector('input:not([type=hidden]):not([readonly]), select, textarea')?.focus(), 30);
  return el;
}

export function confirmBox(title, text, okLabel = 'OK', danger = false) {
  return new Promise((resolve) => {
    let done = false;
    const el = modal({ title, body: `<p class="muted">${esc(text)}</p>`, buttons: [{ label: 'Cancel', act: 'cancel' }, { label: okLabel, act: 'ok', kind: danger ? 'primary danger' : 'primary' }], onAction: (act) => { done = true; resolve(act === 'ok'); } });
    const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (!done) resolve(false); } });
    obs.observe($('#modal-root'), { childList: true });
  });
}

// menu(anchorEl, [{label, act, sep, lbl}], onPick)
export function menu(anchor, items, onPick) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = items.map((i) => (i.sep ? '<div class="sep"></div>' : i.lbl ? `<div class="lbl">${esc(i.lbl)}</div>` : `<button data-pick="${esc(i.act)}">${esc(i.label)}</button>`)).join('');
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = Math.min(window.innerHeight - m.offsetHeight - 8, r.bottom + 6) + 'px';
  m.style.left = Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth)) + 'px';
  const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off); } };
  setTimeout(() => document.addEventListener('mousedown', off), 0);
  m.addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) { m.remove(); document.removeEventListener('mousedown', off); onPick(b.dataset.pick); } });
}

export const money = (n, d) => (n == null || !isFinite(n) ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: d ?? (Math.abs(n) < 1 ? 4 : 2), maximumFractionDigits: d ?? (Math.abs(n) < 1 ? 6 : 2) }));
export const num = (n) => (n == null || !isFinite(n) ? '—' : Math.abs(n) >= 1000 ? Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }) : Math.abs(n) >= 1 ? Number(n).toFixed(2) : Number(n).toPrecision(4));
export const ago = (t) => {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
export const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// field(def, value) -> html, for settings forms built from server definitions
export function field(f, value, { secretSet } = {}) {
  const id = 'f_' + f.name;
  const show = f.showIf ? ` data-showif='${esc(JSON.stringify(f.showIf))}'` : '';
  if (f.kind === 'bool') return `<label class="check"${show}><input type="checkbox" name="${esc(f.name)}" id="${id}" ${value ?? f.default ? 'checked' : ''}> ${esc(f.label)}</label>`;
  if (f.options) return `<label class="field"${show}><span>${esc(f.label)}</span><select name="${esc(f.name)}" id="${id}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${(value ?? f.default) === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const ph = f.secret && secretSet ? `${secretSet} (saved — leave empty to keep)` : f.placeholder || '';
  return `<label class="field"${show}><span>${esc(f.label)}${f.required ? '' : ''}</span><input name="${esc(f.name)}" id="${id}" ${f.secret ? 'type="password" autocomplete="new-password"' : 'autocomplete="off"'} value="${f.secret ? '' : esc(value ?? '')}" placeholder="${esc(ph)}" spellcheck="false"></label>`;
}
export function formValues(el) {
  const o = {};
  for (const i of el.querySelectorAll('input[name], select[name], textarea[name]')) {
    if (i.closest('[hidden]')) continue;
    if (i.type === 'radio') { if (i.checked) o[i.name] = i.value; continue; }
    o[i.name] = i.type === 'checkbox' ? i.checked : i.value;
  }
  return o;
}
// show/hide fields whose data-showif matches current select values
export function wireShowIf(el) {
  const apply = () => {
    for (const w of el.querySelectorAll('[data-showif]')) {
      const cond = JSON.parse(w.dataset.showif);
      w.hidden = !Object.entries(cond).every(([k, v]) => { const s = el.querySelector(`[name="${k}"]:checked`) || el.querySelector(`[name="${k}"]:not([type=radio])`); return s && (Array.isArray(v) ? v.includes(s.value) : s.value === v); });
    }
  };
  el.addEventListener('change', apply);
  apply();
}

export function showLogin() {
  if ($('.login')) return;
  const d = document.createElement('div');
  d.className = 'login';
  d.innerHTML = `<form><h3>Tradeboard</h3><label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password"></label><button class="btn primary">Sign in</button><div class="muted" id="login-err"></div></form>`;
  document.body.appendChild(d);
  d.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: e.target.password.value }) });
    if (res.ok) location.reload(); else d.querySelector('#login-err').textContent = (await res.json()).error;
  });
  d.querySelector('input').focus();
}

// asks for the password again before a risky change (real orders, higher limits); resolves to the password or null
export function askPassword(title = 'Confirm with your password', text = 'This change can lose real money. Type your Tradeboard password to confirm it.') {
  return new Promise((resolve) => {
    let done = false;
    const el = modal({ title, body: `<p class="muted">${esc(text)}</p><label class="field"><span>Password</span><input type="password" name="confirmPassword" autocomplete="current-password" required></label>`, buttons: [{ label: 'Cancel', act: 'cancel' }, { label: 'Confirm', act: 'ok', kind: 'primary danger' }], onAction: (act) => { done = true; resolve(act === 'ok' ? el.querySelector('[name=confirmPassword]').value : null); } });
    setTimeout(() => el.querySelector('[name=confirmPassword]')?.focus(), 30);
    el.querySelector('[name=confirmPassword]').addEventListener('keydown', (e) => { if (e.key === 'Enter') el.querySelector('[data-m=ok]').click(); });
    const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (!done) resolve(null); } });
    obs.observe(document.body, { childList: true, subtree: true });
  });
}
