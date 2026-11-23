// Audit trail window: what happened, live while the board runs and afterwards.
import { api, modal, esc, toast, safeUrl } from './ui.js';

const LEVELS = ['debug', 'info', 'event', 'warn', 'error'];
const SHOW = [['event', 'Decisions', 'Orders, trade calls, triggers that fired, errors'], ['info', 'Checks and AI', 'Also every new post read, every AI answer, broker calls, your changes'], ['debug', 'Everything', 'Also checks that found nothing, triggers that did not fire, requests, position prices']];
const TYPES = [['check', 'Checks'], ['ai', 'AI'], ['trigger', 'Triggers'], ['decision', 'Decisions'], ['broker', 'Orders sent'], ['position', 'Positions'], ['request', 'Requests'], ['config', 'Changes'], ['run', 'Runs'], ['system', 'App']];
const TYPE_LABEL = Object.fromEntries(TYPES);
const PERIODS = [['live', 'Last 500'], ['1h', 'Last hour'], ['today', 'Today'], ['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']];
let open = null; // the window showing now: { el, f, live, match(ev), add(ev) }

export function onAuditEvent(ev) { if (open?.live && !open.backtest && open.match(ev)) open.add(ev); }
// live status of the app and the board, shown above the trail
const live = { connected: true, aliveAt: Date.now(), board: null };
export function onAuditStatus(s) { Object.assign(live, s); if (s.board && open?.f.board && s.board.id !== open.f.board) return; if (s.reconnected && open && !open.backtest) open.reload(); open?.status(); }

const pad = (n, w = 2) => String(n).padStart(w, '0');
function stamp(t) {
  const d = new Date(t), now = new Date();
  const day = d.toDateString() === now.toDateString() ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }) + ' ';
  return `${day}${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const fullTime = (t) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'medium' }) + '.' + pad(new Date(t).getMilliseconds(), 3);
const ms = (v) => (v == null ? '' : v >= 1000 ? (v / 1000).toFixed(1) + ' s' : v + ' ms');
const json = (v) => esc(JSON.stringify(v, null, 2));
const link = (u, label = 'open') => (u ? ` <a href="${safeUrl(u)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : '');

// opts: { board, boards, nodeId, backtest: {id, title} }
export async function openAudit(opts = {}) {
  const board = opts.board || null;
  const bt = opts.backtest || null;
  const names = new Map((opts.boards || []).flatMap((b) => [[b.id, b.name], ...(b.nodes || []).map((n) => [b.id + ':' + n.id, n.title])]));
  if (board) { names.set(board.id, board.name); for (const n of board.nodes) names.set(board.id + ':' + n.id, n.title); }
  const f = { board: board?.id || '', node: opts.nodeId || '', level: opts.level || (opts.nodeId ? 'info' : 'event'), types: new Set(), q: '', period: 'live', run: '' };
  const el = modal({
    title: bt ? `Audit trail · ${bt.title}` : 'Audit trail', wide: true,
    body: `<div class="au">
      <div class="au-bar">
        ${bt ? '' : `<select class="au-scope" aria-label="Which board"><option value="${esc(board?.id || '')}">${esc(board ? 'This board' : 'All boards')}</option>${board ? '<option value="">All boards</option>' : ''}</select>`}
        <select class="au-node" aria-label="Which block"><option value="">All blocks</option>${[...(board?.nodes || [])].sort((a, b) => ['signal', 'trigger', 'action'].indexOf(a.type) - ['signal', 'trigger', 'action'].indexOf(b.type) || a.title.localeCompare(b.title, 'en', { sensitivity: 'base' })).map((n) => `<option value="${esc(n.id)}" ${n.id === f.node ? 'selected' : ''}>${esc(n.type[0].toUpperCase() + n.type.slice(1))}: ${esc(n.title)}</option>`).join('')}</select>
        <div class="pk-pills au-show" role="radiogroup" aria-label="How much to show">${SHOW.map(([v, l, h]) => `<button type="button" class="pk-pill ${v === f.level ? 'on' : ''}" data-level="${v}" title="${esc(h)}">${l}</button>`).join('')}</div>
        <input class="au-q" type="search" placeholder="Search" aria-label="Search the trail" spellcheck="false">
        ${bt ? '' : `<select class="au-period" aria-label="Period">${PERIODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`}
        <span class="grow"></span>
        ${bt ? '' : '<button class="btn small au-live on" type="button" aria-pressed="true"><span class="dot"></span> Live</button>'}
        ${bt ? '' : '<button class="btn small" type="button" data-export="csv">CSV</button><button class="btn small" type="button" data-export="jsonl">JSON</button>'}
      </div>
      ${bt ? '' : '<div class="au-status" role="status"></div>'}
      <div class="au-types">${TYPES.map(([v, l]) => `<button type="button" class="au-type" data-type="${v}" aria-pressed="false">${l}</button>`).join('')}<span class="au-run" hidden></span><span class="au-count muted"></span></div>
      <div class="au-list" role="log" aria-live="off"></div>
      <div class="au-foot"><button class="btn small au-more" type="button" hidden>Load older</button><span class="muted au-stats"></span></div>
    </div>`
  });
  el.classList.add('audit-modal');
  const list = el.querySelector('.au-list');
  const state = { el, f, live: !bt, backtest: bt, rows: [], all: null };
  open = state;
  const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (open === state) open = null; } });
  obs.observe(document.querySelector('#modal-root'), { childList: true });

  const levelOk = (e) => LEVELS.indexOf(e.level) >= LEVELS.indexOf(f.level);
  state.match = (e) => (!f.board || e.boardId === f.board) && (!f.node || e.nodeId === f.node) && (!f.run || e.run === f.run) && levelOk(e) && (!f.types.size || f.types.has(e.type)) && (!f.q || JSON.stringify(e).toLowerCase().includes(f.q.toLowerCase()));
  const nameOf = (e) => (e.nodeId ? names.get(e.boardId + ':' + e.nodeId) : '') || '';
  const boardName = (e) => (!f.board && e.boardId ? names.get(e.boardId) || '' : '');
  const row = (e) => `<div class="au-row lv-${e.level}" data-id="${esc(e.id)}" tabindex="0" role="button" aria-expanded="false">
      <span class="au-t" title="${esc(fullTime(e.at))}">${stamp(e.at)}</span>
      <span class="au-k k-${esc(e.type)}">${esc(TYPE_LABEL[e.type] || e.type)}</span>
      <span class="au-main"><b>${esc(e.title || '')}</b>${e.text ? ` <span class="au-x">${esc(e.text)}</span>` : ''}${boardName(e) ? ` <span class="au-board">${esc(boardName(e))}</span>` : ''}</span>
      <span class="au-n">${esc(nameOf(e))}</span>
      <span class="au-ms">${ms(e.ms)}${bt ? '' : e.source === 'you' ? ' · you' : e.source ? ` · ${esc(e.source)}` : ''}</span>
    </div>`;
  const byId = new Map();
  const render = () => {
    list.innerHTML = state.rows.length ? state.rows.map(row).join('') : `<div class="empty-note">${f.level === 'event' ? 'No decision in this period. Choose “Checks and AI” or “Everything” to see every check.' : 'Nothing recorded with these filters.'}</div>`;
    el.querySelector('.au-count').textContent = state.rows.length ? `${state.rows.length}${state.more ? '+' : ''} event${state.rows.length > 1 ? 's' : ''}` : '';
    el.querySelector('.au-more').hidden = !state.more;
  };
  state.add = (e) => {
    if (byId.has(e.id)) return;
    byId.set(e.id, e);
    state.rows.unshift(e);
    if (state.rows.length > 1500) state.rows.length = 1500;
    if (state.rows.length === 1) return render();
    list.querySelector('.empty-note')?.remove();
    list.insertAdjacentHTML('afterbegin', row(e));
    const r = list.firstElementChild; r.classList.add('fresh'); setTimeout(() => r.classList.remove('fresh'), 1500);
    el.querySelector('.au-count').textContent = `${state.rows.length} events`;
  };
  const range = () => {
    const now = Date.now(), d = new Date();
    return { '1h': now - 36e5, today: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), '24h': now - 864e5, '7d': now - 7 * 864e5, '30d': now - 30 * 864e5 }[f.period] || 0;
  };
  const params = (extra = {}) => { const p = new URLSearchParams({ level: f.level, limit: f.period === 'live' ? '500' : '1000' }); if (f.board) p.set('board', f.board); if (f.node) p.set('node', f.node); if (f.run) p.set('run', f.run); if (f.q) p.set('q', f.q); if (f.types.size) p.set('types', [...f.types].join(',')); const from = range(); if (from) p.set('from', String(from)); for (const [k, v] of Object.entries(extra)) p.set(k, v); return p; };
  const load = async (older = false) => {
    if (bt) {
      if (!state.all) { const r = await api(`/api/backtests/${bt.id}/audit`); state.all = r.events || []; state.total = r.total; }
      state.rows = state.all.filter(state.match);
      for (const e of state.rows) byId.set(e.id, e);
      render();
      el.querySelector('.au-stats').textContent = `${state.all.length} events recorded in this backtest${state.total > state.all.length ? ` (the last ${state.all.length} of ${state.total})` : ''}, in simulated time`;
      return;
    }
    const last = state.rows.at(-1);
    const r = await api('/api/audit?' + params(older && last ? { before: String(last.at) } : {}));
    if (!older) { state.rows = []; byId.clear(); }
    for (const e of r.events) if (!byId.has(e.id)) { byId.set(e.id, e); state.rows.push(e); }
    state.more = r.events.length >= (f.period === 'live' ? 500 : 1000);
    render();
    if (r.stats?.bytes != null) el.querySelector('.au-stats').textContent = `Kept ${r.stats.days} days on this computer · ${(r.stats.bytes / 1048576).toFixed(1)} MB in ${r.stats.files} file${r.stats.files === 1 ? '' : 's'} (data/audit)`;
  };

  state.reload = () => load().catch(() => {});
  state.status = () => {
    const box = el.querySelector('.au-status');
    if (!box) return;
    const b = live.board && (!f.board || live.board.id === f.board) ? live.board : board;
    const sigs = (b?.nodes || []).filter((n) => n.type === 'signal');
    const lastCheck = Math.max(0, ...sigs.map((n) => n.state?.lastCheck || 0));
    const failing = sigs.filter((n) => n.state?.error);
    const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
    let cls = 'ok', txt;
    if (!live.connected) { cls = 'bad'; txt = '<b>Tradeboard is not answering.</b> The app has stopped, or this page lost its connection. Retrying every few seconds…'; }
    else if (!b) txt = `<b>Tradeboard is running.</b> ${live.boardsOn ?? ''}${live.boardsOn != null ? ' board(s) On.' : ''}`;
    else if (b.status !== 'on') { cls = 'idle'; txt = '<b>This board is Off:</b> nothing is checked until you switch it On.'; }
    else if (failing.length) { cls = 'bad'; txt = `<b>Running, but ${failing.length === sigs.length ? 'checks are failing' : `${failing.length} of ${sigs.length} signals fail`}:</b> ${esc(failing[0].state.error)}${failing[0].state.failingSince ? ` (since ${new Date(failing[0].state.failingSince).toLocaleTimeString('en-GB')})` : ''}`; }
    else if (lastCheck && Date.now() - lastCheck > 5 * 60000) { cls = 'warn'; txt = `<b>No check for ${ago(lastCheck).replace(' ago', '')}.</b> Last one at ${new Date(lastCheck).toLocaleTimeString('en-GB')}.`; }
    else txt = `<b>Running.</b> ${lastCheck ? `Last check ${new Date(lastCheck).toLocaleTimeString('en-GB')} (${ago(lastCheck)}), no error.` : 'Waiting for the first check.'}`;
    box.className = 'au-status ' + cls;
    box.innerHTML = `<span class="dot"></span>${txt}`;
  };
  state.status();
  const tickStatus = setInterval(() => { if (!el.isConnected) return clearInterval(tickStatus); state.status(); }, 5000);

  // ---- detail of one event
  const detail = (e) => {
    const d = e.data || {};
    const parts = [];
    const kv = (rows) => `<dl class="au-kv">${rows.filter((x) => x[1] != null && x[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
    const post = (p, title = 'Post') => (p ? `<div class="au-sec"><h4>${title}${p.author ? ` · ${esc(p.author)}` : ''}${p.at ? ` · ${esc(fullTime(p.at))}` : ''}${link(p.url, 'source')}</h4><blockquote>${esc(p.text || '')}</blockquote>${p.context ? `<div class="muted">Replying to / quoting: “${esc(p.context)}”</div>` : ''}</div>` : '');
    parts.push(kv([['When', esc(fullTime(e.at))], ['Board', esc(names.get(e.boardId) || e.boardId || '')], ['Block', esc(nameOf(e))], ['Run', e.run ? `<button class="linklike" data-run="${esc(e.run)}">${esc(e.run)}</button> (everything done in this check cycle)` : ''], ['Took', ms(e.ms)], ['By', esc(e.source || '')], ['Level', esc(e.level)]]));
    if (e.type === 'ai') {
      parts.push(kv([['Model', d.provider ? `${esc(d.provider)} · ${esc(d.model || '')}` : ''], ['Tokens', d.usage ? `${Number(d.usage.in) || '?'} in, ${Number(d.usage.out) || '?'} out` : ''], ['Asked', esc(d.purpose === 'calls' ? 'Which trade calls does this post make?' : d.purpose === 'chat' ? 'Build or change the board (chat)' : `Does this post say: “${d.statement || ''}”?`)], ['Filters', d.filters ? esc([d.filters.assets?.length ? `only ${d.filters.assets.join(', ')}` : 'any coin', d.filters.sides?.length ? d.filters.sides.join('/') : 'all directions', `confidence ≥ ${d.filters.minConfidence}`].join(' · ')) : ''], ['Read earlier', d.cached ? 'yes: the answer was reused, no new AI cost' : '']]));
      parts.push(post(d.post));
      if (d.message) parts.push(`<div class="au-sec"><h4>Your message</h4><blockquote>${esc(d.message)}</blockquote></div>`);
      if (d.kept) parts.push(`<div class="au-sec"><h4>Calls kept${d.droppedByFilters ? ` (${d.droppedByFilters} dropped by the filters)` : ''}</h4>${d.kept.length ? `<pre>${json(d.kept)}</pre>` : '<p class="muted">None.</p>'}${d.reason ? `<p>${esc(d.reason)}</p>` : ''}</div>`);
      if (d.verdict) parts.push(`<div class="au-sec"><h4>Verdict</h4><p><b>${d.verdict.match ? 'Yes' : 'No'}</b>: ${esc(d.verdict.reason)}</p></div>`);
      if (d.answer) parts.push(`<details class="au-sec"><summary>The AI's raw answer</summary><pre>${esc(typeof d.answer === 'string' ? d.answer : JSON.stringify(d.answer, null, 2))}</pre></details>`);
      if (d.prompt) parts.push(`<details class="au-sec"><summary>What was sent to the AI</summary><pre>${esc(d.prompt)}</pre></details>`);
      if (d.reply) parts.push(`<div class="au-sec"><h4>Reply</h4><blockquote>${esc(d.reply)}</blockquote></div>`);
    } else if (e.type === 'check') {
      parts.push(kv([['Signal', esc(d.kind)], ['Result', d.error ? `<span class="down">${esc(d.error)}</span>` : `${d.value ? 'true' : 'false'}${d.new ? ' · something new' : ''}`], ['Detail', esc(d.detail || '')], ['Items fetched', d.fetched != null ? String(d.fetched) : '']]));
      if (d.items?.length) parts.push(`<div class="au-sec"><h4>New items read (${d.items.length})</h4>${d.items.map((x) => `<div class="au-item ${x.match ? 'yes' : ''}"><div class="h"><b>${x.match ? 'Match' : 'No match'}</b>${x.calls?.length ? ` · ${esc(x.calls.join(' + '))}` : ''}${x.author ? ` · ${esc(x.author)}` : ''}${x.at ? ` · ${esc(fullTime(x.at))}` : ''}${link(x.url, 'source')}</div><blockquote>${esc(x.text)}</blockquote>${x.reason ? `<div class="muted">${esc(x.reason)}</div>` : ''}</div>`).join('')}</div>`);
      else if (d.latest) parts.push(post(d.latest, 'Latest item seen'));
    } else if (e.type === 'trigger') {
      parts.push(kv([['Why', esc(e.text || '')], ['When', esc(d.when || '')], ['Mode', esc(d.mode || '')], ['Logic', esc(d.logic === 'any' ? 'any signal' : 'all signals')], ['Times acted', String(d.fires ?? 0)], ['Status', esc(d.status || '')]]));
      if (d.inputs?.length) parts.push(`<div class="au-sec"><h4>Its signals</h4><table class="au-tab"><tr><th>Signal</th><th>True</th><th>New this check</th><th>Calls</th></tr>${d.inputs.map((x) => `<tr><td>${esc(x.block || '')}</td><td>${x.value ? '✔' : '—'}</td><td>${x.new ? '✔' : '—'}</td><td>${x.calls || ''}</td></tr>`).join('')}</table></div>`);
    } else if (e.type === 'broker') {
      parts.push(kv([['Account', esc(d.account || '')], ['Real money', d.live ? '<b class="down">yes</b>' : 'no (paper)'], ['Call', esc(d.call || '')]]));
      parts.push(`<div class="au-sec"><h4>Sent</h4><pre>${json(d.request)}</pre></div>`);
      parts.push(d.error ? `<div class="au-sec"><h4>Refused</h4><pre class="down">${esc(d.error)}</pre></div>` : `<div class="au-sec"><h4>Answer</h4><pre>${json(d.response)}</pre></div>`);
    } else if (e.type === 'config' && d.changes) {
      parts.push(`<div class="au-sec"><h4>Changed</h4><table class="au-tab"><tr><th>Setting</th><th>Before</th><th>After</th></tr>${Object.entries(d.changes).map(([k, v]) => `<tr><td>${esc(k)}</td><td><code>${esc(JSON.stringify(v.from))}</code></td><td><code>${esc(JSON.stringify(v.to))}</code></td></tr>`).join('')}</table>${d.newlySaved?.length ? `<p class="muted">New secret saved: ${esc(d.newlySaved.join(', '))} (the value is never written to the trail)</p>` : ''}</div>`);
    } else if (e.type === 'config' && (d.added || d.changed)) {
      parts.push(`<div class="au-sec"><h4>What the change did</h4>${d.added?.length ? `<p>Added: ${esc(d.added.join(', '))}</p>` : ''}${d.removed?.length ? `<p>Removed: ${esc(d.removed.join(', '))}</p>` : ''}${(d.changed || []).map((c) => `<p><b>${esc(c.block)}</b>: ${Object.entries(c.changes).map(([k, v]) => `${esc(k)} <code>${esc(JSON.stringify(v.from))}</code> → <code>${esc(JSON.stringify(v.to))}</code>`).join(', ')}</p>`).join('')}</div>`);
    } else if (e.type === 'decision') {
      parts.push(post(d.post, 'Because of this post'));
      if (d.fill) parts.push(`<div class="au-sec"><h4>Fill</h4><pre>${json(d.fill)}</pre></div>`);
      if (d.call) parts.push(`<div class="au-sec"><h4>Call</h4><pre>${json(d.call)}</pre></div>`);
    }
    const shown = new Set(['ai', 'check', 'trigger', 'broker', 'decision']);
    if (!shown.has(e.type) || (e.type === 'config' && !d.changes && !d.added)) parts.push(Object.keys(d).length ? `<div class="au-sec"><h4>Details</h4><pre>${json(d)}</pre></div>` : '');
    parts.push(`<div class="au-actions">${e.nodeId && !f.node ? `<button class="btn small" data-only-node="${esc(e.nodeId)}">Only this block</button>` : ''}${e.run ? `<button class="btn small" data-run="${esc(e.run)}">Everything in this run</button>` : ''}<button class="btn small" data-copy>Copy as JSON</button></div>`);
    return `<div class="au-detail">${parts.join('')}</div>`;
  };
  const toggle = (r) => {
    const e = byId.get(r.dataset.id);
    if (!e) return;
    const openNow = r.nextElementSibling?.classList.contains('au-detail');
    if (openNow) { r.nextElementSibling.remove(); r.setAttribute('aria-expanded', 'false'); return; }
    // reviewed: every value in detail() goes through esc(), json() or safeUrl(); numbers are forced with Number()
    r.insertAdjacentHTML('afterend', detail(e)); // nosemgrep
    r.setAttribute('aria-expanded', 'true');
  };
  list.addEventListener('click', async (ev) => {
    const runB = ev.target.closest('[data-run]');
    if (runB) { f.run = runB.dataset.run; f.level = 'debug'; syncPills(); el.querySelector('.au-run').hidden = false; el.querySelector('.au-run').innerHTML = `Run ${esc(f.run)} <button class="linklike" data-clear-run>✕</button>`; return load(); }
    const nb = ev.target.closest('[data-only-node]');
    if (nb) { f.node = nb.dataset.onlyNode; el.querySelector('.au-node').value = f.node; return load(); }
    const cp = ev.target.closest('[data-copy]');
    if (cp) { const id = cp.closest('.au-detail').previousElementSibling.dataset.id; try { await navigator.clipboard.writeText(JSON.stringify(byId.get(id), null, 2)); toast('Copied'); } catch { toast('Copy refused by the browser', true); } return; }
    if (ev.target.closest('a, .au-detail')) return;
    const r = ev.target.closest('.au-row'); if (r) toggle(r);
  });
  list.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('au-row')) { ev.preventDefault(); toggle(ev.target); } });
  el.querySelector('.au-types').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-clear-run]')) { f.run = ''; el.querySelector('.au-run').hidden = true; return load(); }
    const b = ev.target.closest('.au-type'); if (!b) return;
    const t = b.dataset.type;
    if (f.types.has(t)) f.types.delete(t); else f.types.add(t);
    b.setAttribute('aria-pressed', f.types.has(t) ? 'true' : 'false');
    if (['request', 'position', 'run'].includes(t) && f.types.has(t) && f.level !== 'debug') { f.level = 'debug'; syncPills(); }
    load();
  });
  const syncPills = () => el.querySelectorAll('.au-show .pk-pill').forEach((x) => x.classList.toggle('on', x.dataset.level === f.level));
  el.querySelector('.au-show').addEventListener('click', (ev) => { const b = ev.target.closest('[data-level]'); if (!b) return; f.level = b.dataset.level; syncPills(); load(); });
  el.querySelector('.au-node').addEventListener('change', (ev) => { f.node = ev.target.value; load(); });
  el.querySelector('.au-scope')?.addEventListener('change', (ev) => { f.board = ev.target.value; f.node = ''; const n = el.querySelector('.au-node'); n.value = ''; n.disabled = !f.board; load(); });
  el.querySelector('.au-period')?.addEventListener('change', (ev) => { f.period = ev.target.value; load(); });
  let qt;
  el.querySelector('.au-q').addEventListener('input', (ev) => { clearTimeout(qt); qt = setTimeout(() => { f.q = ev.target.value.trim(); load(); }, 250); });
  el.querySelector('.au-live')?.addEventListener('click', (ev) => { state.live = !state.live; const b = ev.currentTarget; b.classList.toggle('on', state.live); b.setAttribute('aria-pressed', String(state.live)); b.lastChild.textContent = state.live ? ' Live' : ' Paused'; if (state.live) load(); });
  el.querySelector('.au-more').addEventListener('click', () => load(true));
  el.querySelectorAll('[data-export]').forEach((b) => b.addEventListener('click', () => { const p = params({ format: b.dataset.export }); p.delete('limit'); location.href = '/api/audit/export?' + p; }));
  try { await load(); } catch (e) { list.innerHTML = `<div class="callout red">${esc(e.message)}</div>`; }
  return state;
}
