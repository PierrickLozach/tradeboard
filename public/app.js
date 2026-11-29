// Tradeboard frontend: boards, chat, plays, canvas wiring, live updates.
import { api, OFFLINE, $, $$, esc, toast, menu, confirmBox, money, num, when, ago, safeUrl } from './js/ui.js';
import { BoardView } from './js/canvas.js';
import { editSignal, editTrigger, editAction } from './js/editors.js';
import { openSettings } from './js/settings.js';
import { signalPicker, triggerPicker, actionPicker, closePicker } from './js/pickers.js';
import { openBacktest, onBacktestEvent } from './js/backtest.js';
import { openAudit, onAuditEvent, onAuditStatus } from './js/audit.js';
import { setCardSettings } from './js/cards.js';
import { initPanes } from './js/panes.js';
import { setEditorSettings } from './js/editors.js';
import { checkEvery, everyLabel } from './js/intervals.js';

const S = { meta: null, state: null, board: null, tab: 'chat', sending: false, plays: null, ranges: {} };
const ctx = { get accounts() { return S.state?.accounts || []; }, get maxLeverage() { return S.state?.settings?.maxLeverage || 20; }, ranges: S.ranges };

const view = new BoardView({
  viewport: $('#viewport'), world: $('#world'), nodesEl: $('#nodes'), edgesEl: $('#edges'), ctx,
  onMove: (n) => api(`/api/boards/${S.board.id}/nodes/${n.id}`, { method: 'PATCH', body: { x: n.x, y: n.y } }).catch((e) => toast(e.message, true)),
  onConnect: async (from, to) => {
    const t = (id) => S.board.nodes.find((n) => n.id === id)?.type;
    if (!((t(from) === 'signal' && t(to) === 'trigger') || (t(from) === 'trigger' && t(to) === 'action'))) return toast('Links go from a signal to a trigger, or from a trigger to an action', true);
    setBoard(await api(`/api/boards/${S.board.id}/edges`, { method: 'POST', body: { from, to } }));
  },
  onEdgeClick: (id, e) => {
    const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX + 120, top: e.clientY, bottom: e.clientY }) };
    menu(anchor, [{ label: 'Remove this link', act: 'rm' }], async () => setBoard(await api(`/api/boards/${S.board.id}/edges/${id}`, { method: 'DELETE' })));
  }
});

async function refreshState() { S.state = await api('/api/state'); panes?.fromSettings(S.state.settings?.panes); setCardSettings(S.state.settings); setEditorSettings(S.state.settings); renderRecents(); renderTop(); if (S.board) view.render(); }

// ------------------------------------------------------------------ offline
// Tradeboard opens without a network and shows the last data this browser saw (server/offline.js).
// A bar says so; changes are refused with a clear message. Boards keep running on the server.
function offlineBar(at) {
  let bar = document.getElementById('offline-bar');
  if (!at) { if (bar) bar.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'offline-bar'; bar.className = 'offline-bar'; bar.setAttribute('role', 'status'); document.body.prepend(bar); }
  const t = new Date(at);
  const when = Date.now() - at < 864e5 ? t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : t.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  bar.textContent = `Offline — showing the data of ${when}. Changes wait for the network; your boards keep running on the server.`;
}
OFFLINE.listeners.add(offlineBar);
addEventListener('online', () => { if (OFFLINE.since) refreshState().catch(() => {}); });
if ('serviceWorker' in navigator && isSecureContext) addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {}));

async function boot() {
  const sess = await fetch('/api/session').then((r) => r.json()).catch(() => ({ signedIn: true, offline: true }));
  if (!sess.signedIn) { (await import('./js/ui.js')).showLogin(); return; }
  [S.meta] = await Promise.all([api('/api/meta'), refreshState()]);
  const m = location.pathname.match(/^\/board\/([^/]+)/);
  const id = m?.[1];
  if (id && S.state.boards.some((b) => b.id === id)) await openBoard(id, false);
  else { if (location.pathname !== '/') history.replaceState({}, '', '/'); await showHome(false); }
  if (!S.state.providers.length) setTimeout(() => toast('Connect an AI provider in Settings to use the chat'), 800);
  events();
}

// ------------------------------------------------------------------ home (the landing page, /)
// like board.blink.cash: a headline, one box to describe a trade, your boards, and plays to start from
const IDEAS = [
  'The second @DrProfitCrypto posts a trade call, follow it at 5× with $100',
  'If NVIDIA beats earnings by 5% and the stock still drops, buy $1,000 of it with a 10% stop',
  'When Polymarket puts a December Fed cut above 75%, long the Nasdaq 3× with $500',
  'If Bitcoin breaks $70,000, long BTC 3× with a 4% stop',
  'Every Monday at 9:00, buy $100 of ETH',
  'When RSI on SOL 4h goes below 30, open a $500 long at 3× with a 4% stop',
  'Close everything if the S&P 500 falls 3% in a day'
];
const PLAYS = [
  { title: 'Follow a trader’s calls on X', by: 'Social media · trade calls', coin: 'X', text: 'The second @DrProfitCrypto posts a trade call, follow it in futures at 5× with $100 per trade and a 5% stop when he gives none' },
  { title: 'Buy the dip on Bitcoin', by: 'Market · price move', coin: '₿', text: 'When BTC drops 5% in a day, buy $200 of BTC' },
  { title: 'Weekly ETH savings', by: 'Schedule', coin: 'Ξ', text: 'Every Monday at 9:00, buy $100 of ETH' },
  { title: 'Oversold SOL bounce', by: 'Market · RSI', coin: 'S', text: 'When RSI on SOL 4h goes below 30, open a $500 long at 3x with a 4% stop' },
  { title: 'Trade the Fed decision', by: 'Prediction markets · Polymarket', coin: '%', text: 'When Polymarket puts a December Fed cut above 75%, long the Nasdaq 3× with $500' },
  { title: 'Earnings surprise on NVIDIA', by: 'Company reports · earnings', coin: 'N', text: 'If NVIDIA beats the EPS estimate, buy $1,000 of NVDA with a 10% stop' }
];
let ideaTimer = null, ideaAt = 0;
async function showHome(push = true) {
  if (push && location.pathname !== '/') history.pushState({}, '', '/');
  S.board = null;
  document.getElementById('app').classList.add('at-home');
  $('#home').hidden = false;
  document.title = 'Tradeboard';
  renderHomeIdea();
  clearInterval(ideaTimer);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) ideaTimer = setInterval(() => { if ($('#home').hidden) return clearInterval(ideaTimer); ideaAt = (ideaAt + 1) % IDEAS.length; renderHomeIdea(); }, 4200);
  $('#home-plays').innerHTML = PLAYS.map((p, i) => `<li><button type="button" data-act="home-play" data-i="${i}"><span class="hp-head"><span class="hp-ico">${esc(p.coin)}</span><em>Try it</em></span><b>${esc(p.title)}</b><span class="hp-text">${esc(p.text)}</span><i>${esc(p.by)}</i></button></li>`).join('');
  const boards = await api('/api/boards').catch(() => []);
  S.homeBoards = boards;
  renderHome();
  renderRecents();
  renderHealth();
  setTimeout(() => $('#home-input')?.focus({ preventScroll: true }), 30);
}
function renderHomeIdea() {
  const el = $('.home-idea');
  if (!el) return;
  el.hidden = !!$('#home-input').value;
  el.textContent = IDEAS[ideaAt];
  el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
}
function renderHome() {
  const boards = S.homeBoards || [];
  $('.home-boards').hidden = !boards.length;
  const signed = (v) => `${v >= 0 ? '+' : '−'}${money(Math.abs(v), 2)}`;
  $('#home-list').innerHTML = boards.map((b0) => {
    const b = { open: 0, unrealized: 0, trades: 0, realized: 0, ...b0 };
    const state = b.error ? ['error', 'Error'] : b.status === 'on' ? ['running', 'Running'] : ['', b.trades || b.open ? 'Off' : 'Not started'];
    const pnl = b.open ? `<em class="${b.unrealized >= 0 ? 'up' : 'down'}" title="Open positions">${signed(b.unrealized)}</em>` : b.trades ? `<em class="${b.realized >= 0 ? 'up' : 'down'}" title="${b.trades} closed trade${b.trades > 1 ? 's' : ''}">${signed(b.realized)}</em>` : '';
    return `<li><a href="/board/${esc(b.id)}" data-act="open-board" data-id="${esc(b.id)}"><b>${esc(b.name)}</b>${pnl}<span class="${state[0]}">${state[1]}</span></a><button class="home-del" type="button" data-act="home-delete" data-id="${esc(b.id)}" aria-label="Delete ${esc(b.name)}" title="Delete"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5M6.8 7v3.8M9.2 7v3.8"/></svg></button></li>`;
  }).join('');
}
async function buildFromHome(text) {
  text = String(text || '').trim();
  await newBoard();
  // the request goes to the chat: show it
  if (S.tab !== 'chat') document.querySelector('.tab[data-tab=chat]')?.click();
  if (text) send(text);
}
function leaveHome() { document.getElementById('app').classList.remove('at-home', 'side-open'); $('#home').hidden = true; clearInterval(ideaTimer); clearTimeout(S.homeTimer); }
// live updates while the landing page shows: redraw the list only (never navigate)
async function refreshHomeList() {
  if (S.board || $('#home').hidden) return;
  const boards = await api('/api/boards').catch(() => null);
  if (!boards || S.board || $('#home').hidden) return;
  S.homeBoards = boards;
  renderHome();
}

async function openBoard(id, push = true) {
  leaveHome();
  const b = await api('/api/boards/' + id);
  S.plays = null;
  setBoard(b, true);
  if (location.pathname !== '/board/' + id) { if (push) history.pushState({}, '', '/board/' + id); else history.replaceState({}, '', '/board/' + id); }
  if (S.tab === 'plays') loadPlays();
}
async function newBoard() {
  const b = await api('/api/boards', { method: 'POST', body: {} });
  await refreshState();
  await openBoard(b.id);
  $('#composer-input').focus();
}

function setBoard(b, fresh = false) {
  const first = fresh || S.board?.id !== b.id;
  S.board = b;
  view.setBoard(b, { fit: false });
  $('#empty').hidden = b.nodes.length > 0;
  if (first || !S.sending) renderChat();
  renderTop();
  renderRecents();
  $('#plays-count').textContent = (b.positions || []).length || '';
  renderHealth();
}

// ------------------------------------------------------------------ top bar & recents
function renderTop() {
  const b = S.board;
  if (!b || !S.state) return;
  const name = $('#board-name');
  if (document.activeElement !== name) name.value = b.name;
  const run = $('#run-btn');
  run.classList.toggle('on', b.status === 'on');
  run.setAttribute('aria-checked', b.status === 'on');
  run.querySelector('.label').textContent = b.status === 'on' ? 'On' : 'Off';
  const acct = S.state.accounts.find((a) => a.id === b.accountId) || S.state.accounts[0];
  $('#account-btn').textContent = acct ? acct.name : 'Paper trading';
  document.title = `${b.name} · Tradeboard`;
}
function renderRecents() {
  if (!S.state) return;
  $('#recents').innerHTML = S.state.boards.map((b) => `<button class="recent ${S.board && S.board.id === b.id ? 'active' : ''}" data-act="open-board" data-id="${b.id}" title="${esc(b.name)}">${b.status === 'on' ? '<span class="live"></span>' : ''}<span class="n">${esc(b.name)}</span></button>`).join('');
}

// ------------------------------------------------------------------ chat
function renderChat() {
  const c = $('#chat');
  const b = S.board;
  if (!b.chat.length) {
    c.innerHTML = `<div class="msg assistant">Tell me the trade you want, in plain words. I turn it into blocks on the board: what to watch, when to fire, what to do.\n\nThe board starts Off and on ${esc((S.state.accounts.find((a) => a.id === b.accountId) || {}).name || 'Paper trading')}. Switch it On when the blocks look right.</div>`;
    return;
  }
  c.innerHTML = b.chat.map((m) => (m.role === 'user' ? `<div class="msg user">${esc(m.text)}</div>` : `${(m.rules || []).map((r) => `<div class="rule"><div>${esc(r.title)}</div>${r.detail ? `<div class="d">${esc(r.detail)}</div>` : ''}</div>`).join('')}<div class="msg assistant${m.error ? ' error' : ''}">${esc(m.text)}${m.backtestId ? `<div><button class="btn small bt-open" data-act="open-backtest" data-id="${esc(m.backtestId)}">See the backtest</button></div>` : ''}${m.undoAt && (b.undoable || []).includes(m.undoAt) ? `<div><button class="btn small bt-open" data-act="undo-chat" data-at="${Number(m.undoAt)}" title="Put the board back as it was before this change">Undo this change</button></div>` : m.undone ? '<div class="muted small">Undone</div>' : ''}</div>`)).join('') + (S.sending ? '<div class="msg assistant thinking">Thinking</div>' : '');
  c.scrollTop = c.scrollHeight;
}

async function send(text) {
  text = text.trim();
  if (!text || S.sending) return;
  S.sending = true;
  $('#send-btn').disabled = true;
  S.board.chat.push({ role: 'user', text });
  renderChat();
  $('#composer-input').value = '';
  try {
    const b = await api(`/api/boards/${S.board.id}/chat`, { method: 'POST', body: { text } });
    S.sending = false;
    const grew = b.nodes.length !== S.board.nodes.length;
    setBoard(b);
    renderChat();
    if (grew) requestAnimationFrame(() => view.fit());
    refreshState();
  } catch (e) {
    S.sending = false;
    S.board.chat.push({ role: 'assistant', text: e.message, error: true });
    renderChat();
  } finally { $('#send-btn').disabled = false; }
}

// ------------------------------------------------------------------ plays
async function loadPlays() {
  if (!S.board) return;
  S.plays = await api(`/api/boards/${S.board.id}/plays`);
  renderPlays();
}
function renderPlays() {
  const p = S.plays;
  const el = $('#plays');
  if (!p) { el.innerHTML = '<div class="empty-note">Loading…</div>'; return; }
  const open = p.positions.filter((x) => x.status === 'open');
  const closed = p.positions.filter((x) => x.status !== 'open');
  const pnl = closed.reduce((s, x) => s + (x.pnl || 0), 0);
  const posHtml = (x) => {
    const u = x.status === 'open' ? x.unrealized : x.pnl;
    return `<div class="pos"><div><b>${x.side === 'long' ? 'Long' : 'Short'} ${esc(x.asset.symbol)}</b> ${x.leverage > 1 ? x.leverage + '×' : ''} <span class="muted">${x.platform === 'paper' ? 'paper' : esc(x.platform)}</span></div>
      <div class="pnl ${u >= 0 ? 'up' : 'down'}">${u == null ? '' : (u >= 0 ? '+' : '−') + money(Math.abs(u), 2)}</div>
      <div class="muted">${num(x.qty || x.initialQty)} at ${money(x.entry)}${x.status === 'open' && x.mark ? ` · now ${money(x.mark)}` : x.exitPrice ? ` → ${money(x.exitPrice)}` : ''}${x.stopLossPrice && x.status === 'open' ? ` · stop ${money(x.stopLossPrice)}` : ''}${x.closeReason ? ' · ' + esc(x.closeReason) : ''}</div>
      <div>${x.status === 'open' ? `<button class="btn small" data-act="close-pos" data-id="${x.id}">Close</button>` : `<span class="muted">${ago(x.closedAt)}</span>`}</div></div>`;
  };
  const pend = p.pending || [];
  el.innerHTML = `<div class="plays-audit"><button class="linklike" data-act="audit">Full audit trail: every check, AI read and order →</button></div>
    ${pend.length ? `<div class="section-title">Waiting for his entry</div>${pend.map((w) => `<div class="pos"><div><b>${esc(callLine(w.call))}</b></div><div><button class="btn small" data-act="cancel-pending" data-id="${w.id}">Cancel</button></div><div class="muted">until ${when(w.expiresAt)}${w.evidence?.url ? ` · <a href="${safeUrl(w.evidence.url)}" target="_blank" rel="noopener noreferrer">post</a>` : ''}</div></div>`).join('')}` : ''}
    ${open.length ? `<div class="section-title">Open positions</div>${open.map(posHtml).join('')}` : ''}
    ${closed.length ? `<div class="section-title">Closed · ${pnl >= 0 ? '+' : '−'}${money(Math.abs(pnl), 2)}</div>${closed.slice(0, 20).map(posHtml).join('')}` : ''}
    <div class="section-title">Activity</div>
    ${p.plays.map((x) => `<div class="play ${x.type}"><div class="h"><span>${esc(label(x.type))}</span><span title="${esc(when(x.at))}">${ago(x.at)}</span></div><div class="t">${esc(x.type === 'call' ? x.text : x.title)}</div>${x.type === 'call' ? '' : `<div>${esc(x.text || '')}</div>`}${x.evidence?.text && ['call', 'skipped', 'waiting'].includes(x.type) ? `<div class="post">“${esc(x.evidence.text.slice(0, 220))}”${x.evidence.url ? ` <a href="${safeUrl(x.evidence.url)}" target="_blank" rel="noopener noreferrer">post</a>` : ''}</div>` : x.evidence?.url ? ` <a href="${safeUrl(x.evidence.url)}" target="_blank" rel="noopener noreferrer">source</a>` : ''}</div>`).join('') || '<div class="empty-note">Nothing yet. When the board is On, every trade call, trigger and order shows here.</div>'}`;
}
const label = (t) => ({ signal: 'Signal matched', call: 'Trade call in a post', trigger: 'Trigger fired', order: 'Order', close: 'Position closed', update: 'Stop / targets moved', waiting: 'Waiting for his entry', skipped: 'Not followed', error: 'Problem', blocked: 'Blocked', notify: 'Notification', board: 'Board' }[t] || t);
const fmtL = (v) => (v >= 1000 ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(+Number(v).toPrecision(6)));
const callLine = (c) => [`${{ long: 'Long', short: 'Short', close: 'Close', update: 'Update' }[c.action]} ${c.asset}`, c.entry ? `${c.condition || 'at'} ${fmtL(c.entry)}` : '', c.stopLoss ? `stop ${fmtL(c.stopLoss)}` : '', c.takeProfits?.length ? `TP ${c.takeProfits.map(fmtL).join(' / ')}` : ''].filter(Boolean).join(' · ');

// ------------------------------------------------------------------ nodes
const nodeOf = (el) => S.board.nodes.find((n) => n.id === el.closest('.node')?.dataset.id);
async function patchNode(n, body) { setBoard(await api(`/api/boards/${S.board.id}/nodes/${n.id}`, { method: 'PATCH', body })); }
function editNode(n, isNew = false, type = n?.type) {
  const onSave = async ({ config, title }) => {
    if (isNew) {
      // placed by the server in its column (signals | triggers | actions), on the next free row
      const r = await api(`/api/boards/${S.board.id}/nodes`, { method: 'POST', body: { type, config, title } });
      setBoard(r.board);
      requestAnimationFrame(() => view.fit());
    } else await patchNode(n, { config, title: title || undefined });
  };
  if (type === 'signal') editSignal(n, { kinds: S.meta.signalKinds, onSave, isNew });
  if (type === 'trigger') editTrigger(n, { onSave, isNew });
  if (type === 'action') editAction(n, { accounts: S.state.accounts, board: S.board, onSave, isNew, onRun: () => runAction(n) });
}
// ------------------------------------------------------------------ health LED (top middle)
const H = { connected: true, aliveAt: 0, board: null, lastCheckSeen: 0 };
function healthOf() {
  const b = S.board;
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${Math.max(1, s)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
  if (S.state?.movedToCloud) return ['idle', 'Moved to the cloud · this copy does not trade', `Your boards run at ${S.state.movedToCloud.url} since ${new Date(S.state.movedToCloud.at).toLocaleString('en-GB')}. Delete data/.moved-to-cloud to run them here again.`];
  if (!H.connected) return ['bad', 'Tradeboard is not answering', 'The app has stopped or this page lost its connection. Retrying…'];
  if (H.aliveAt && Date.now() - H.aliveAt > 60000) return ['bad', 'No news from Tradeboard', `Last sign of life ${ago(H.aliveAt)}`];
  if (!b) { const on = (S.homeBoards || S.state?.boards || []).filter((x) => x.status === 'on').length; return [on ? 'ok' : 'idle', on ? `Running · ${on} board${on > 1 ? 's' : ''} On` : 'Running · no board On', '']; }
  if (b.status !== 'on') return ['idle', 'Board Off', 'Nothing is checked until you switch it On'];
  const sigs = b.nodes.filter((n) => n.type === 'signal');
  const lastCheck = Math.max(0, ...sigs.map((n) => n.state?.lastCheck || 0));
  const failing = sigs.filter((n) => n.state?.error);
  if (failing.length) {
    const n = failing[0].state.failCount || 1;
    const short = String(failing[0].state.error).replace(/\s*\(UND_ERR_[A-Z_]+\)|, also after a retry/g, '');
    return [n >= 3 ? 'bad' : 'warn', n >= 3 ? `Checks failing · ${short}` : `Retrying · ${short}`, `${failing[0].title}: ${failing[0].state.error}${failing[0].state.failingSince ? ` since ${new Date(failing[0].state.failingSince).toLocaleTimeString('en-GB')}` : ''} (${n} check${n > 1 ? 's' : ''} in a row)`];
  }
  if (!sigs.length) return ['ok', 'Running', 'This board has no signal to check'];
  if (!lastCheck) return ['ok', 'Running · first check soon', ''];
  const paces = sigs.map((n) => checkEvery(n.config, S.state?.settings)).filter(Boolean);
  const every = (paces.length ? Math.min(...paces) : 60) * 1000;
  if (Date.now() - lastCheck > Math.max(5 * 60000, every * 3)) return ['warn', `No check for ${ago(lastCheck).replace(' ago', '')}`, `Last check ${new Date(lastCheck).toLocaleTimeString('en-GB')}, expected every ${everyLabel(every / 1000)}`];
  const next = lastCheck + every, inS = Math.round((next - Date.now()) / 1000);
  const nextTxt = inS <= 5 ? 'next now' : `next in ${inS < 60 ? inS + ' s' : Math.round(inS / 60) + ' min'}`;
  return ['ok', `Running · checked ${ago(lastCheck)} · ${nextTxt}`, `Checks every ${everyLabel(every / 1000)}. Last check ${new Date(lastCheck).toLocaleTimeString('en-GB')}, no error. Click for the audit trail.`];
}
function renderHealth() {
  const el = document.querySelector('#health');
  if (!el) return;
  const [cls, text, tip] = healthOf();
  const lastCheck = Math.max(0, ...(S.board?.nodes || []).filter((n) => n.type === 'signal').map((n) => n.state?.lastCheck || 0));
  const pulse = cls === 'ok' && lastCheck > H.lastCheckSeen && H.lastCheckSeen;
  H.lastCheckSeen = Math.max(H.lastCheckSeen, lastCheck);
  el.className = `health ${cls}${pulse ? ' pulse' : ''}`;
  el.querySelector('.health-text').textContent = text;
  el.title = tip ? `${tip}${/audit/.test(tip) ? '' : ' · Click for the audit trail'}` : 'Open the audit trail';
  el.setAttribute('aria-label', `Status: ${text}. Open the audit trail`);
  if (pulse) setTimeout(() => el.classList.remove('pulse'), 950);
}
setInterval(renderHealth, 5000);

// Light / dark: the first click switches away from what is shown now (the system's choice included);
// the choice is kept in localStorage and applied before the page draws (theme.js)
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function shownTheme() { return document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light'); }
function syncThemeButton() {
  const next = shownTheme() === 'dark' ? 'light' : 'dark';
  for (const b of document.querySelectorAll('[data-act=toggle-theme]')) { b.title = `Switch to ${next} mode`; b.setAttribute('aria-label', `Switch to ${next} mode`); }
}
function toggleTheme() {
  const next = shownTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('tb.theme', next); } catch {}
  syncThemeButton();
}
systemDark.addEventListener('change', syncThemeButton);
const panes = initPanes(document.getElementById('app'));
syncThemeButton();

// A block from a picker. Links it when there is only one obvious place for it.
async function addFromPicker(type, r) {
  if (r.advanced) { closePicker(); return editNode(null, true, type); }
  const before = S.board;
  const res = await api(`/api/boards/${S.board.id}/nodes`, { method: 'POST', body: { type, config: r.config, title: r.title || '' } });
  let b = res.board;
  const id = res.node.id;
  const outs = (n) => before.edges.some((e) => e.from === n.id);
  const triggers = before.nodes.filter((n) => n.type === 'trigger');
  const links = [];
  if (type === 'signal' && triggers.length === 1) links.push([id, triggers[0].id]);
  if (type === 'trigger') for (const s of before.nodes.filter((n) => n.type === 'signal' && !outs(n))) links.push([s.id, id]);
  if (type === 'trigger') for (const a of before.nodes.filter((n) => n.type === 'action' && !before.edges.some((e) => e.to === n.id))) links.push([id, a.id]);
  if (type === 'action' && triggers.length === 1) links.push([triggers[0].id, id]);
  for (const [from, to] of links) b = await api(`/api/boards/${S.board.id}/edges`, { method: 'POST', body: { from, to } });
  setBoard(b);
  requestAnimationFrame(() => view.fit());
  toast(links.length ? `Added and linked (${links.length} link${links.length > 1 ? 's' : ''})` : 'Added to the board');
}

async function runAction(n) {
  const acct = S.state.accounts.find((a) => a.id === (n.config.accountId || S.board.accountId));
  const real = acct && acct.platform !== 'paper';
  if (!(await confirmBox('Run this action now?', `${n.title} on ${acct?.name || 'Paper trading'}${real ? ' — this account may use real money.' : ' (simulated).'}`, 'Run now', real))) return;
  try { const r = await api(`/api/boards/${S.board.id}/nodes/${n.id}/run`, { method: 'POST' }); setBoard(r.board); toast(r.board.nodes.find((x) => x.id === n.id)?.state?.result || 'Done'); if (S.tab === 'plays') loadPlays(); }
  catch (e) { toast(e.message, true); setBoard(await api('/api/boards/' + S.board.id)); }
}

// ------------------------------------------------------------------ events
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  // links (board rows on the landing page): Cmd/Ctrl/middle click opens a tab as usual, a plain click stays in the app
  if (t.tagName === 'A') { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); }
  try {
    switch (act) {
      case 'toggle-side': if ($('#app').classList.contains('at-home')) $('#app').classList.toggle('side-open'); else $('#app').classList.toggle('side-hidden'); window.dispatchEvent(new Event('resize')); break;
      case 'new-board': await newBoard(); break;
      case 'open-board': await openBoard(t.dataset.id); break;
      case 'toggle-theme': toggleTheme(); break;
      case 'settings': openSettings(S, async () => { await refreshState(); if (S.board) view.render(); }); break;
      case 'tab':
        S.tab = t.dataset.tab;
        $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
        $('#chat').hidden = S.tab !== 'chat'; $('#plays').hidden = S.tab !== 'plays';
        if (S.tab === 'plays') { renderPlays(); loadPlays(); }
        break;
      case 'toggle-run': await toggleRun(); break;
      case 'undo-chat': setBoard(await api(`/api/boards/${S.board.id}/undo`, { method: 'POST', body: { at: Number(t.dataset.at) } })); toast('The board is back as it was'); break;
      case 'account-menu': accountMenu(t); break;
      case 'add': {
        if (document.querySelector('.picker')?.dataset.type === t.dataset.type) { closePicker(); break; }
        const fn = { signal: signalPicker, trigger: triggerPicker, action: actionPicker }[t.dataset.type];
        fn(S, addFromPicker);
        document.querySelector('.picker').dataset.type = t.dataset.type;
        break;
      }
      case 'test-run': {
        t.disabled = true; t.textContent = 'Testing…';
        try { const r = await api(`/api/boards/${S.board.id}/test`, { method: 'POST' }); showTest(r); } finally { t.disabled = false; t.textContent = 'Test run'; }
        break;
      }
      case 'backtest':
        if (!S.board.nodes.some((n) => n.type === 'action')) { toast('Add an action first: a backtest replays what the board would have done', true); break; }
        openBacktest(S.board, S);
        break;
      case 'open-backtest': openBacktest(S.board, S, t.dataset.id); break;
      case 'audit': openAudit({ board: S.board, boards: await api('/api/boards/full').catch(() => []) }); break;
      case 'audit-all': openAudit({ boards: await api('/api/boards/full').catch(() => S.board ? [S.board] : []) }); break;
      case 'audit-node': openAudit({ board: S.board, nodeId: nodeOf(t).id }); break;
      case 'zoom-in': view.zoom(1.2); break;
      case 'zoom-out': view.zoom(1 / 1.2); break;
      case 'zoom-fit': view.fit(); break;
      case 'example': $('#composer-input').value = t.textContent; $('#composer-input').focus(); break;
      case 'home-play': { const p = PLAYS[Number(t.dataset.i)]; $('#home-input').value = p.text; renderHomeIdea(); $('#home-input').focus(); break; }
      case 'home-delete': {
        const b = (S.homeBoards || []).find((x) => x.id === t.dataset.id);
        if (!b || !(await confirmBox('Delete this board?', `“${b.name}” and its activity are deleted. Open positions stay on the account.`, 'Delete', true))) break;
        await fetch(`/api/boards/${b.id}?force=1`, { method: 'DELETE' });
        await refreshState(); await showHome(false);
        break;
      }
      case 'edit-node': editNode(nodeOf(t)); break;
      case 'dup-node': setBoard(await api(`/api/boards/${S.board.id}/nodes/${nodeOf(t).id}/duplicate`, { method: 'POST' })); break;
      case 'del-node': {
        const n = nodeOf(t);
        if (await confirmBox('Delete this block?', `“${n.title}” and its links are removed.`, 'Delete', true)) setBoard(await api(`/api/boards/${S.board.id}/nodes/${n.id}`, { method: 'DELETE' }));
        break;
      }
      case 'toggle-logic': { const n = nodeOf(t); await patchNode(n, { config: { logic: n.config.logic === 'any' ? 'all' : 'any' } }); break; }
      case 'trigger-mode': {
        const n = nodeOf(t);
        if (t.dataset.mode === 'schedule') return editNode({ ...n, config: { ...n.config, when: 'schedule', mode: 'schedule', schedule: n.config.schedule || { freq: 'weekly', weekday: 1, time: '09:00' } } });
        await patchNode(n, { config: { mode: t.dataset.mode === n.config.mode ? 'once' : t.dataset.mode }, resetState: true });
        break;
      }
      case 'trigger-time': editNode(nodeOf(t)); break;
      case 'rearm': setBoard(await api(`/api/boards/${S.board.id}/nodes/${nodeOf(t).id}/reset`, { method: 'POST' })); break;
      case 'amount-unit': {
        const n = nodeOf(t);
        const order = n.config.side === 'sell' ? ['usd', 'pct', 'all'] : ['usd', 'pct'];
        const next = order[(order.indexOf(n.config.amount.type) + 1) % order.length];
        await patchNode(n, { config: { amount: { type: next, value: next === 'usd' ? 100 : next === 'pct' ? (n.config.side === 'sell' ? 100 : 10) : 100 } } });
        break;
      }
      case 'range': {
        const n = nodeOf(t);
        S.ranges[n.id] = t.dataset.range;
        view.html.delete(n.id);
        view.render();
        break;
      }
      case 'cancel-pending': {
        await api('/api/pending/' + t.dataset.id, { method: 'DELETE' });
        setBoard(await api('/api/boards/' + S.board.id));
        if (S.tab === 'plays') loadPlays();
        break;
      }
      case 'close-pos': {
        if (!(await confirmBox('Close this position?', 'A market order closes it now.', 'Close position', true))) return;
        await api(`/api/positions/${t.dataset.id}/close`, { method: 'POST' });
        await loadPlays();
        setBoard(await api('/api/boards/' + S.board.id));
        break;
      }
    }
  } catch (err) { toast(err.message, true); }
});

// inline edits on action cards (amount, stop, take, leverage)
$('#nodes').addEventListener('change', async (e) => {
  const f = e.target.dataset.field;
  if (!f) return;
  const n = nodeOf(e.target);
  const v = e.target.value.trim();
  const cfg = {};
  if (f === 'amount') cfg.amount = { ...n.config.amount, value: Number(v) || 0 };
  else if (f === 'leverage') cfg.leverage = Number(v);
  else if (f === 'everySeconds') cfg.everySeconds = v === '' ? null : Number(v);
  else cfg[f] = v === '' ? null : Math.abs(Number(v));
  e.target.blur();
  try { await patchNode(n, { config: cfg }); } catch (err) { toast(err.message, true); }
});
$('#nodes').addEventListener('input', (e) => { if (e.target.type === 'range') e.target.nextElementSibling.textContent = e.target.value + '×'; });
$('#nodes').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('inline')) e.target.blur(); });
$('#nodes').addEventListener('dblclick', (e) => { const n = e.target.closest('.node'); if (n && !e.target.closest('input,button')) editNode(nodeOf(n)); });

$('#composer').addEventListener('submit', (e) => { e.preventDefault(); send($('#composer-input').value); });
$('#composer-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(e.target.value); } });
$('#board-name').addEventListener('change', async (e) => { setBoard(await api('/api/boards/' + S.board.id, { method: 'PATCH', body: { name: e.target.value } })); refreshState(); });
$('#board-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
window.addEventListener('popstate', () => { const m = location.pathname.match(/^\/board\/([^/]+)/); if (m) openBoard(m[1], false); else showHome(false); });
$('#home-form').addEventListener('submit', (e) => { e.preventDefault(); buildFromHome($('#home-input').value); $('#home-input').value = ''; });
$('#home-input').addEventListener('input', () => { $('.home-idea').hidden = !!$('#home-input').value; });
$('#home-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#home-form').requestSubmit(); } });
document.querySelector('.brand').addEventListener('click', (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); showHome(); });

async function toggleRun() {
  const b = S.board;
  const on = b.status !== 'on';
  if (on) {
    if (!b.nodes.some((n) => n.type === 'action')) return toast('Add an action first', true);
    const acct = S.state.accounts.find((a) => a.id === b.accountId) || S.state.accounts[0];
    const accountIds = new Set([b.accountId, ...b.nodes.filter((n) => n.config.accountId).map((n) => n.config.accountId)]);
    const real = [...accountIds].map((id) => S.state.accounts.find((a) => a.id === id)).filter((a) => a && a.platform !== 'paper');
    if (real.length) {
      const live = S.state.settings.liveTrading;
      const ok = await confirmBox('Turn this board on?', live ? `It can place real orders on ${real.map((a) => a.name).join(', ')} when it fires (limits: $${S.state.settings.maxOrderUsd} per order, ${S.state.settings.maxLeverage}× max).` : `Live trading is off in Settings, so on ${real.map((a) => a.name).join(', ')} it only logs what it would do. Testnet and demo accounts trade normally.`, 'Turn on', live);
      if (!ok) return;
    } else void acct;
  }
  setBoard(await api('/api/boards/' + b.id, { method: 'PATCH', body: { status: on ? 'on' : 'off' } }));
  refreshState();
  toast(on ? 'Board on: watching signals' : 'Board off');
}

function accountMenu(anchor) {
  const items = [{ lbl: 'This board trades on' }, ...S.state.accounts.map((a) => ({ label: (a.id === S.board.accountId ? '✓ ' : '   ') + a.name, act: 'use:' + a.id })), { sep: true }, { label: 'Connect an account…', act: 'manage' }];
  menu(anchor, items, async (act) => {
    if (act === 'manage') return openSettings(S, refreshState, 'accounts');
    const id = act.slice(4);
    if ((S.board.positions || []).length && !(await confirmBox('Change account?', 'Open positions stay on the old account and are still watched.', 'Change'))) return;
    setBoard(await api('/api/boards/' + S.board.id, { method: 'PATCH', body: { accountId: id } }));
    refreshState();
  });
}

function showTest(r) {
  const lines = r.report.signals.map((s) => `<div class="cond"><div class="ring ${s.value ? 'yes' : ''}"></div><div><b>${esc(s.title)}</b><br>${esc(s.error || (s.mode === 'calls' ? `His last ${(s.checked || []).length} posts, read as trade calls:` : s.detail) || '')}${(s.checked || []).length ? `<div class="result">${s.checked.map((c) => s.mode === 'calls' ? `${c.calls?.length ? '✅ <b>' + esc(c.calls.map(callLine).join(' + ')) + '</b>' : '· no call'} — “${esc(c.text.slice(0, 140))}”${c.reason ? ` <i>(${esc(c.reason)})</i>` : ''}` : `${c.match ? '✅' : '·'} “${esc(c.text.slice(0, 110))}”${c.reason ? ' — ' + esc(c.reason) : ''}`).join('<br>')}</div>` : ''}</div></div>`).join('');
  const trig = r.report.triggers.filter((t) => t.fire).length;
  import('./js/ui.js').then(({ modal }) => modal({ title: 'Test run', wide: true, body: `${lines || '<p class="muted">No signal on this board.</p>'}<p class="muted">${r.report.signals.some((x) => x.mode === 'calls') ? 'These are recent posts: they are never traded. Only posts made after the board is switched On are followed. Nothing was traded.' : trig ? `${trig} trigger(s) would fire now. Nothing was traded.` : 'No trigger would fire right now. Nothing was traded.'}</p>`, buttons: [{ label: 'OK', act: 'close', kind: 'primary' }] }));
}

function events() {
  const es = new EventSource('/api/events');
  let lost = false;
  es.onerror = () => { lost = true; H.connected = false; onAuditStatus({ connected: false }); renderHealth(); };
  es.onopen = () => { H.connected = true; H.aliveAt = Date.now(); renderHealth(); if (lost) { lost = false; onAuditStatus({ connected: true, reconnected: true }); if (S.board) api('/api/boards/' + S.board.id).then(setBoard).catch(() => {}); } };
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'board' && !S.board && !$('#home').hidden) { clearTimeout(S.homeTimer); S.homeTimer = setTimeout(refreshHomeList, 500); }
    if (ev.type === 'board' && ev.board.id === S.board?.id) {
      if (S.sending) { S.board.nodes = ev.board.nodes; S.board.positions = ev.board.positions; view.setBoard(S.board); }
      else setBoard({ ...ev.board, chat: ev.board.chat });
    }
    if (ev.type === 'backtest') onBacktestEvent(ev.job);
    if (ev.type === 'audit') onAuditEvent(ev.ev);
    if (ev.type === 'alive') { H.connected = true; H.aliveAt = ev.at; onAuditStatus({ connected: true, aliveAt: ev.at, boardsOn: ev.boardsOn }); renderHealth(); }
    if (ev.type === 'board') { onAuditStatus({ board: ev.board }); if (ev.board.id === S.board?.id) setTimeout(renderHealth, 0); }
    if (ev.type === 'play' && ev.play.boardId === S.board?.id) {
      if (S.plays) { S.plays.plays.unshift(ev.play); if (S.tab === 'plays') { renderPlays(); if (['order', 'close'].includes(ev.play.type)) loadPlays(); } }
      if (['order', 'close', 'blocked', 'error', 'call'].includes(ev.play.type)) toast(`${ev.play.title}: ${ev.play.text}`, ev.play.type === 'error' || ev.play.type === 'blocked');
    }
  };
  setInterval(() => { view.refreshCharts(); }, 60000);
  setInterval(() => { if (S.tab === 'plays') loadPlays(); }, 30000);
}

boot().catch((e) => toast(e.message, true));
