// HTML of the three block types, and the small price chart of an action.
import { checkEvery, everyOptions, everyLabel, POLLED_KINDS } from './intervals.js';
import { esc, num, money, when, ago } from './ui.js';

export const WIDTH = { signal: 272, trigger: 342, action: 312 };
export const PORT_Y = 79; // centre of the dot from the top of the block (the dot is at top: 72px, 14 px tall, inside a 1.5 px border)
const COIN_COLORS = { BTC: '#f7931a', ETH: '#627eea', SOL: '#14f195', XRP: '#23292f', DOGE: '#c2a633', BNB: '#f3ba2f', ADA: '#0033ad', AVAX: '#e84142', LINK: '#2a5ada', DOT: '#e6007a', LTC: '#345d9d', TON: '#0098ea', SUI: '#4da2ff', PEPE: '#3d9b3d' };

const ICON = { earnings: '📄', earnings_call: '🎙', instagram: 'IG', odds: '%', x: 'X', telegram: 'TG', rss: 'RSS', news: 'N', webhook: '⚡', price: '$', change: '%', indicator: '∿', time: '⏱' };
const callWord = { long: 'Long', short: 'Short', close: 'Close', update: 'Update' };
const fmtLv = (v) => (v == null ? '' : v >= 1000 ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(+Number(v).toPrecision(6)));
export function callText(c) {
  const p = [`${callWord[c.action]} ${esc(c.asset)}${c.action === 'close' && c.closePct && c.closePct < 100 ? ` ${c.closePct}%` : ''}`];
  if (c.entry) p.push(`${c.condition === 'above' ? 'above' : c.condition === 'below' ? 'below' : 'at'} ${fmtLv(c.entry)}`);
  if (c.stopLoss) p.push(`stop ${fmtLv(c.stopLoss)}`);
  if (c.breakeven) p.push('stop to entry');
  if (c.takeProfits?.length) p.push(`TP ${c.takeProfits.map(fmtLv).join(' / ')}`);
  if (c.leverage) p.push(`${c.leverage}×`);
  return p.join(' · ');
}
const OPS = { above: 'is above', below: 'is below', crosses_above: 'crosses above', crosses_below: 'crosses below' };

export function signalText(c) {
  switch (c.kind) {
    case 'earnings': return `${esc(c.symbol)} ${c.condition === 'beat' ? 'beats the EPS estimate' : c.condition === 'miss' ? 'misses the EPS estimate' : c.condition === 'statement' ? `earnings say “${esc(c.statement)}”` : 'publishes its earnings'}`;
    case 'earnings_call': return `${esc(c.symbol)}'s earnings call${c.statement ? `: “${esc(c.statement)}”` : ' (any new call)'}`;
    case 'odds': return `${c.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} · ${esc(c.question)} · ${esc(c.outcome)} ${OPS[c.op]} ${c.pct}%`;
    case 'instagram': return `${(c.handles || [c.handle]).map((h) => '@' + esc(h)).join(', ')} on Instagram${c.mode === 'calls' ? ': trade calls' : `: “${esc(c.statement)}”`}`;
    case 'x': if (c.handles?.length > 1 && c.mode !== 'calls') return `${c.handles.map((h) => '@' + esc(h)).join(', ')}: “${esc(c.statement || 'any new post')}”`;
      return c.mode === 'calls' ? `Every new post by @${esc(c.handle)}${c.assets?.length ? ` about ${esc(c.assets.join(', '))}` : ''} is read for trade calls` : `@${esc(c.handle)}: “${esc(c.statement || 'any new post')}”`;
    case 'telegram': return c.mode === 'calls' ? `Every new post on t.me/${esc(c.channel)}${c.assets?.length ? ` about ${esc(c.assets.join(', '))}` : ''} is read for trade calls` : `t.me/${esc(c.channel)}: “${esc(c.statement || 'any new post')}”`;
    case 'news': return c.outlets || !c.query ? `${(c.outlets || []).length && c.outlets.length < 6 ? esc(c.outlets.map((o) => OUTLET_NAMES[o] || o).join(', ')) : 'Any outlet'}${(c.keywords || []).length ? ` · ${c.keywords.map((k) => '“' + esc(k) + '”').join(' + ')}` : ''}${c.statement ? ` · says “${esc(c.statement)}”` : ''}` : `News “${esc(c.query)}”${c.statement ? `: “${esc(c.statement)}”` : ''}`;
    case 'rss': return c.mode === 'calls' ? `Trade calls in ${esc(shortUrl(c.url))}` : `${esc(shortUrl(c.url))}${c.statement ? `: “${esc(c.statement)}”` : ''}`;
    case 'webhook': return c.mode === 'calls' ? 'Trade calls sent to the webhook' : c.statement ? `Webhook says “${esc(c.statement)}”` : 'Any call to this board’s webhook';
    case 'price': return `${esc(c.asset)} price ${OPS[c.op]} ${num(c.value)}`;
    case 'change': return `${esc(c.asset)} ${c.direction === 'down' ? 'falls' : c.direction === 'up' ? 'rises' : 'moves'} ${c.pct}% within ${esc(c.window)}`;
    case 'indicator':
      if (c.indicator === 'rsi') return `${esc(c.asset)} RSI(${c.period}) on ${esc(c.timeframe)} ${OPS[c.op]} ${c.value}`;
      if (c.indicator.endsWith('cross')) return `${esc(c.asset)} ${c.indicator.slice(0, 3).toUpperCase()} ${c.fast} ${OPS[c.op]} ${c.slow} on ${esc(c.timeframe)}`;
      return `${esc(c.asset)} price ${OPS[c.op]} ${c.indicator.toUpperCase()}(${c.period}) on ${esc(c.timeframe)}`;
    case 'time': return `On ${when(Date.parse(c.at))}`;
  }
  return esc(c.kind);
}
const OUTLET_NAMES = { bloomberg: 'Bloomberg', reuters: 'Reuters', wsj: 'WSJ', ft: 'FT', cnbc: 'CNBC', ap: 'AP' };
const shortUrl = (u) => { try { const x = new URL(u); return x.host + (x.pathname.length > 1 ? x.pathname.slice(0, 24) : ''); } catch { return u || 'feed'; } };

const head = (label, badge, extra = '') => `<div class="head" data-drag><div class="grow">${label}${badge || ''}</div>${extra}
  <button data-act="audit-node" title="What this block did" aria-label="What this block did">☰</button><button data-act="edit-node" title="Edit" aria-label="Edit">✎</button><button data-act="dup-node" title="Duplicate" aria-label="Duplicate">⧉</button><button data-act="del-node" title="Delete" aria-label="Delete">✕</button></div>`;
const ports = (type) => (type === 'signal' ? '<div class="port out" data-port="out"></div>' : type === 'trigger' ? '<div class="port in" data-port="in"></div><div class="port out" data-port="out"></div>' : '<div class="port in" data-port="in"></div>');

// the app settings, for the default check interval (set by app.js)
let SETTINGS = {};
export const setCardSettings = (s) => { SETTINGS = s || {}; };
const ctxSettings = () => SETTINGS;
const nextIn = (t) => { const s = Math.max(0, Math.round((t - Date.now()) / 1000)); return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`; };
const statusBadge = (st, board) => (st.error ? '<span class="badge red">Error</span>' : board.status === 'on' ? '<span class="badge green">Live</span>' : '<span class="badge">Idle</span>');
function callsCard(n, board, badge) {
  const c = n.config, st = n.state || {};
  const calls = (st.recentCalls || []).slice(0, 3);
  const posts = (st.recentPosts || []).filter((p) => !p.calls?.length).slice(0, 1);
  const every = checkEvery(c, ctxSettings());
  const watching = c.kind === 'webhook' ? (board.status === 'on' ? 'Listening for calls to the webhook' : 'Not listening (board Off)') : `${board.status === 'on' ? 'Checking' : 'Will check'} <select class="inline-select" data-field="everySeconds" aria-label="How often to check">${everyOptions(c, ctxSettings())}</select>${board.status === 'on' && st.lastFetch ? ` · last ${ago(st.lastFetch)}${every ? ` · next in ${nextIn(st.lastFetch + every * 1000)}` : ''}` : board.status === 'on' ? '' : ' (board Off)'}`;
  return `${ports('signal')}${head('Signal', '')}
    <div class="title">${esc(n.title)}</div>
    <div class="src"><div class="ico">${ICON[c.kind] || '?'}</div><div class="txt">${signalText(c)}</div>${badge}</div>
    ${calls.length ? `<div class="calls">${calls.map((k) => `<div class="call ${k.action}"><b>${callText(k)}</b><div class="q">“${esc((k.post?.text || '').slice(0, 110))}”${k.post?.url ? ` <a href="${esc(k.post.url)}" target="_blank" rel="noopener noreferrer">post</a>` : ''} · ${ago(k.post?.at || st.lastMatch?.matchedAt)}</div></div>`).join('')}</div>` : '<div class="state">No call yet</div>'}
    ${posts.length ? `<div class="result">Latest post, no call: “${esc(posts[0].text.slice(0, 90))}”</div>` : ''}
    <div class="result every-row">${watching}</div>
    ${st.error ? `<div class="note">${esc(st.error)}</div>` : ''}`;
}

export function signalCard(n, board) {
  const c = n.config, st = n.state || {};
  const isText = ['x', 'telegram', 'rss', 'news', 'webhook'].includes(c.kind);
  if (isText && c.mode === 'calls') return callsCard(n, board, statusBadge(st, board));
  if (c.kind === 'odds') {
    return `${ports('signal')}${head('Signal', '')}<div class="title">${esc(n.title)}</div>
      <div class="src"><div class="ico">${c.venue === 'kalshi' ? 'K' : 'P'}</div><div class="txt">${signalText(c)}</div>${statusBadge(st, board)}</div>
      <div class="state ${st.value ? 'yes' : ''}">${st.chance != null ? `${esc(c.outcome)} ${(st.chance * 100).toFixed(st.chance < 0.1 ? 1 : 0)}%` : st.value ? 'Yes' : 'Not yet'}</div>
      <div class="result">${st.value ? 'Condition met' : 'Not yet'}${st.lastCheck ? ' · ' + ago(st.lastCheck) : ''}${st.closed ? ' · market closed' : ''}</div>${st.error ? `<div class="note">${esc(st.error)}</div>` : ''}`;
  }
  if (c.kind === 'earnings' || c.kind === 'earnings_call') {
    const nr = st.nextReport;
    return `${ports('signal')}${head('Signal', '')}<div class="title">${esc(n.title)}</div>
      <div class="src"><span class="lg"><img alt="" src="/api/logo/stock/${encodeURIComponent(c.symbol)}"></span><div class="txt">${signalText(c)}</div>${statusBadge(st, board)}</div>
      ${st.lastMatch ? `<div class="state yes">Yes</div><div class="result">${esc(st.lastMatch.reason || '')}${st.lastMatch.url ? ` · <a href="${esc(st.lastMatch.url)}" target="_blank" rel="noopener noreferrer">${c.kind === 'earnings' ? 'release' : 'transcript'}</a>` : ''} · ${ago(st.lastMatch.matchedAt)}</div>` : '<div class="state">Not yet</div>'}
      <div class="result">${nr ? `Next report ${new Date(nr.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}${nr.time ? ' · ' + esc(nr.time) : ''}${nr.epsForecast != null ? ` · EPS est. $${nr.epsForecast}` : ''}` : esc(st.detail || (board.status === 'on' ? 'Watching SEC filings' : 'Not watching (board Off)'))}</div>
      ${st.lastNoMatch && !st.lastMatch ? `<div class="result">Last report: ${esc(st.lastNoMatch.reason)}</div>` : ''}${st.error ? `<div class="note">${esc(st.error)}</div>` : ''}`;
  }
  const status = st.error ? '<span class="badge red">Error</span>' : board.status === 'on' ? '<span class="badge green">Live</span>' : '<span class="badge">Idle</span>';
  let state;
  if (isText) state = st.lastMatch ? `<div class="state yes">Yes</div><div class="result">“${esc(st.lastMatch.text.slice(0, 140))}”${st.lastMatch.url ? ` · <a href="${esc(st.lastMatch.url)}" target="_blank" rel="noopener noreferrer">open</a>` : ''} · ${ago(st.lastMatch.matchedAt)}</div>` : '<div class="state">Not yet</div>';
  else state = st.lastCheck ? `<div class="state ${st.value ? 'yes' : ''}">${st.value ? 'Yes' : 'Not yet'}</div><div class="result">${esc(st.detail || '')} · ${ago(st.lastCheck)}</div>` : '<div class="state">Not yet</div>';
  const latest = isText && st.latest && !st.lastMatch ? `<div class="result">Latest: “${esc(st.latest.text.slice(0, 100))}”</div>` : '';
  return `${ports('signal')}${head('Signal', '')}
    <div class="title">${esc(n.title)}</div>
    <div class="src"><div class="ico">${ICON[c.kind] || '?'}</div><div class="txt">${signalText(c)}</div>${status}</div>
    ${state}${latest}${POLLED_KINDS.includes(c.kind) ? `<div class="result every-row">${board.status === 'on' ? 'Checking' : 'Will check'} <select class="inline-select" data-field="everySeconds" aria-label="How often to check">${everyOptions(c, ctxSettings())}</select>${board.status === 'on' && st.lastFetch ? ` · last ${ago(st.lastFetch)} · next in ${nextIn(st.lastFetch + checkEvery(c, ctxSettings()) * 1000)}` : ''}</div>` : ''}
    ${st.error ? `<div class="note">${esc(st.error)}</div>` : ''}`;
}

export function triggerCard(n, board, index) {
  const c = n.config, st = n.state || {};
  const ins = board.edges.filter((e) => e.to === n.id).map((e) => board.nodes.find((x) => x.id === e.from)).filter(Boolean);
  const label = { waiting: 'Waiting', done: 'Fired', scheduled: 'Scheduled', expired: 'Expired' }[st.status] || 'Waiting';
  const badge = `<span class="badge ${st.status === 'done' ? 'green' : st.status === 'expired' ? 'red' : ''}">${board.status === 'on' || st.status === 'done' ? label : 'Off'}</span>`;
  let sub;
  if (c.mode === 'schedule') {
    sub = `Acts ${scheduleText(c.schedule)}${ins.length ? ', when this is true' : ''}`;
  } else if (!ins.length) sub = c.from ? 'Acts once, at the time below' : c.until ? 'Acts once, right away, if before the time below' : 'Acts once, as soon as the board starts';
  else if (ins.some((x) => x.config.mode === 'calls')) sub = c.mode === 'every' ? 'Fires on every new trade call' : 'Fires once, on the first trade call';
  else sub = c.mode === 'every' ? `Fires every time this is true${c.cooldownMinutes ? ` (at most every ${every(c.cooldownMinutes)})` : ''}` : 'Fires once, when this is true';
  const conds = ins.length
    ? (ins.length > 1 ? `<div class="sub"><button class="unit" data-act="toggle-logic">${c.logic === 'any' ? 'Any of these' : 'All of these'}</button></div>` : '') +
      ins.map((s) => s.config.mode === 'calls' ? `<div class="cond"><div class="ring ${s.state?.recentCalls?.length && board.status === 'on' ? 'yes' : ''}"></div><div>${s.config.kind === 'telegram' ? 't.me/' + esc(s.config.channel) + ' posts' : s.config.kind === 'x' ? '@' + esc(s.config.handle) + ' posts' : s.config.kind === 'webhook' ? 'The webhook receives' : s.config.kind === 'news' ? 'A headline holds' : 'The feed posts'} a trade call${s.config.assets?.length ? ' on ' + esc(s.config.assets.join(', ')) : ''}</div></div>` : `<div class="cond"><div class="ring ${s.state?.value || (s.state?.lastMatch && board.status === 'on' && Date.now() - s.state.lastMatch.matchedAt < 3600000) ? 'yes' : ''}"></div><div>${signalText(s.config)}</div></div>`).join('')
    : c.mode === 'schedule' || c.from || c.until ? '' : '<div class="cond"><div class="ring"></div><div class="muted">Any time. Connect signals to add conditions.</div></div>';
  const timeRow = c.from || c.until ? `<div class="cond"><div class="ring ${c.from && Date.now() >= Date.parse(c.from) ? 'yes' : ''}"></div><div>${c.from ? 'From ' + when(Date.parse(c.from)) : ''}${c.from && c.until ? ' ' : ''}${c.until ? 'until ' + when(Date.parse(c.until)) : ''}</div></div>` : '';
  const nextRow = c.mode === 'schedule' && n.next ? `<div class="result">Next: ${when(n.next)}${board.status !== 'on' ? ' (after you press Start)' : ''}</div>` : '';
  const fired = st.fires ? `<div class="result">Fired ${st.fires} time${st.fires > 1 ? 's' : ''}, last ${ago(st.lastFired)}${st.status === 'done' ? ` · <button class="unit" data-act="rearm">re-arm</button>` : ''}</div>` : '';
  return `${ports('trigger')}${head(`Trigger ${index}`, badge)}
    <div class="sub">${sub}</div>${conds}${timeRow}
    <div class="links"><button data-act="trigger-time">+ ${c.from || c.until ? 'Change the time' : 'Add a time'}</button><span class="sep">·</span><button data-act="trigger-mode" data-mode="schedule" class="${c.mode === 'schedule' ? 'on' : ''}">${c.mode === 'schedule' ? 'Change the schedule' : 'Repeat on a schedule'}</button>${c.mode === 'schedule' ? '' : `<span class="sep">·</span>${c.mode === 'every' ? '<button data-act="trigger-mode" data-mode="once">Fire once</button>' : '<button data-act="trigger-mode" data-mode="every">Fire every time</button>'}`}</div>${nextRow}${fired}`;
}
function followCard(n, board, ctx, acctBadge) {
  const c = n.config, st = n.state || {};
  const pos = (board.positions || []).filter((p) => p.actionId === n.id);
  const pend = (board.pending || []).filter((w) => w.actionId === n.id);
  const lastAsset = pos[0]?.asset?.symbol || (board.nodes.find((x) => x.type === 'signal' && x.state?.recentCalls?.length)?.state.recentCalls[0]?.asset);
  const dirs = c.instrument === 'spot' ? 'Buy' : c.sides.length === 2 ? 'Long or short' : c.sides[0] === 'long' ? 'Long' : 'Short';
  return `${ports('action')}${head('Action', acctBadge)}
    <div class="act-title">${dirs} <span class="coin any">?</span> the coin he calls</div>
    <div class="kv"><span>Allocate <b>${c.amount.type === 'usd' ? '$' : ''}<input class="inline" size="${String(c.amount.value).length + 1}" data-field="amount" value="${c.amount.value}" inputmode="decimal" aria-label="Amount per trade">${c.amount.type === 'pct' ? '%' : ''}</b> <button class="unit" data-act="amount-unit">${c.amount.type === 'usd' ? 'dollars per trade' : '% of balance per trade'}</button></span></div>
    <div class="kv"><span>Stop <b>${c.useCallLevels ? 'his, else ' : ''}−<input class="inline w40" size="${String(c.stopLossPct ?? 5).length + 1}" data-field="stopLossPct" value="${c.stopLossPct ?? ''}" placeholder="5" inputmode="decimal" aria-label="Fallback stop loss percent">%</b></span><span>Take <b>${c.useCallLevels ? 'his targets' : c.takeProfitPct ? '+' + c.takeProfitPct + '%' : '–'}</b></span></div>
    <div class="kv muted">${[c.followCloses ? 'closes when he closes' : null, c.followUpdates ? 'moves the stop when he does' : null, c.onOpposite === 'flip' ? 'flips on an opposite call' : c.onOpposite === 'close' ? 'closes on an opposite call' : null, c.waitForEntry ? `waits for his entry (≤ ${c.entryWaitHours} h)` : null].filter(Boolean).join(' · ')}</div>
    <div class="links"><button data-act="edit-node">Change how calls are followed</button></div>
    ${lastAsset ? chart({ ...n, config: { asset: lastAsset } }, ctx) : ''}
    ${c.instrument === 'spot' ? '' : `<div class="lev"><span>Leverage</span><input type="range" min="1" max="${Math.max(c.leverage, ctx.maxLeverage || 20)}" step="1" value="${c.leverage}" data-field="leverage" aria-label="Leverage"><b>${c.leverage}×</b></div>${c.useCallLeverage ? '<div class="result">Uses his leverage when he gives one (up to the Safety limit)</div>' : ''}`}
    ${pend.map((w) => `<div class="result">Waiting: ${callText(w.call)} · until ${when(w.expiresAt)} <button class="unit" data-act="cancel-pending" data-id="${w.id}">cancel</button></div>`).join('')}
    ${pos.map((p) => `<div class="result">Open: ${p.side} ${num(p.qty)} ${esc(p.asset.symbol)} at ${money(p.entry)}${p.unrealized != null ? ` · <span class="${p.unrealized >= 0 ? 'up' : 'down'}">${p.unrealized >= 0 ? '+' : '−'}${money(Math.abs(p.unrealized), 2)}</span>` : ''}${p.stopLossPrice ? ` · stop ${money(p.stopLossPrice)}` : ''}</div>`).join('')}
    ${st.result ? `<div class="result">${esc(st.result)} · ${ago(st.lastRun)}</div>` : ''}`;
}

const DAYN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function scheduleText(s = {}) {
  const f = s.freq || (s.everyMinutes ? 'minutes' : 'daily');
  if (f === 'minutes') return `every ${every(s.every || s.everyMinutes || 15)}`;
  if (f === 'hourly') return `every hour at :${String(s.minute || 0).padStart(2, '0')}`;
  if (f === 'weekdays') return `every weekday at ${esc(s.time)}`;
  if (f === 'weekly') return `every ${DAYN[s.weekday ?? 1]} at ${esc(s.time)}`;
  if (f === 'monthly') return `every month on day ${s.monthday} at ${esc(s.time)}`;
  return `every day at ${esc(s.time)}${s.days ? ` (${days(s.days)})` : ''}`;
}
const every = (m) => (m % 1440 === 0 ? (m === 1440 ? 'day' : m / 1440 + ' days') : m % 60 === 0 ? (m === 60 ? 'hour' : m / 60 + ' hours') : m + ' min');
const DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const days = (d) => (!d || d.length === 7 ? 'every day' : d.join(',') === '1,2,3,4,5' ? 'weekdays' : d.map((x) => DN[x]).join(', '));

export function actionCard(n, board, ctx) {
  const c = n.config, st = n.state || {};
  const acct = ctx.accounts.find((a) => a.id === (c.accountId || board.accountId)) || ctx.accounts[0];
  const acctBadge = `<span class="badge ${acct?.platform === 'paper' ? '' : 'amber'}">${esc(acct?.name || 'Paper')}</span>`;
  if (c.kind === 'notify') {
    return `${ports('action')}${head('Action', acctBadge)}<div class="act-title">🔔 Notify</div><div class="kv">${esc(c.message || 'Board fired')}</div><div class="result">${esc(shortUrl(c.url))}</div>${st.result ? `<div class="result">${esc(st.result)} · ${ago(st.lastRun)}</div>` : ''}`;
  }
  if (c.kind === 'follow') return followCard(n, board, ctx, acctBadge);
  if (c.kind === 'close_all') {
    const open = (board.positions || []).length;
    return `${ports('action')}${head('Action', acctBadge)}<div class="act-title">⊗ Close all</div>
      <div class="kv">${c.scope === 'account' ? '<b>Everything on the account</b>' : 'Everything this board opened'} · ${{ all: 'all positions', long: 'longs and buys', short: 'shorts', options: 'options' }[c.filter]}</div>
      <div class="result">${open} open on this board now</div>${st.result ? `<div class="result">${esc(st.result)} · ${ago(st.lastRun)}</div>` : ''}`;
  }
  if (c.kind === 'option') {
    const pos = (board.positions || []).filter((p) => p.actionId === n.id);
    const strike = { atm: 'at the money', otm: `${c.strikeValue}% out of the money`, itm: `${c.strikeValue}% in the money`, fixed: `strike ${c.strikeValue}`, delta: `delta ${c.strikeValue}` }[c.strikeMode];
    return `${ports('action')}${head('Action', acctBadge)}
      <div class="act-title">Buy <span class="coin" data-coin="${esc(c.asset)}">${esc(c.asset.replace(/[^A-Z0-9]/gi, '').slice(0, 1))}</span> ${esc(c.asset.replace(/^\^/, ''))} ${c.right === 'call' ? 'call' : 'put'}</div>
      <div class="kv"><span>Premium <b>$<input class="inline" size="${String(c.amount.value).length + 1}" data-field="amount" value="${c.amount.value}" inputmode="decimal" aria-label="Premium in dollars"></b></span><span>${esc(strike)}</span><span>expires in ~${c.expiryDays} days</span></div>
      <div class="kv"><span>Take <b>+<input class="inline w40" size="${String(c.takeProfitPct ?? '–').length + 1}" data-field="takeProfitPct" value="${c.takeProfitPct ?? ''}" placeholder="–" aria-label="Take profit on premium">%</b></span><span>Stop <b>−<input class="inline w40" size="${String(c.stopLossPct ?? '–').length + 1}" data-field="stopLossPct" value="${c.stopLossPct ?? ''}" placeholder="–" aria-label="Stop on premium">%</b></span><span class="muted">on the premium · sold ${c.closeDaysBeforeExpiry || 0} d before expiry</span></div>
      ${chart(n, ctx)}
      ${pos.map((p) => `<div class="result">Open: ${p.qty} × ${esc(p.asset.symbol)} ${p.contract.strike} ${p.contract.right} ${esc(p.contract.expiry)} at ${money(p.entry)}${p.mark != null ? ` · now ${money(p.mark)} <span class="${p.unrealized >= 0 ? 'up' : 'down'}">${p.unrealized >= 0 ? '+' : '−'}${money(Math.abs(p.unrealized), 2)}</span>` : ''}</div>`).join('')}
      ${st.result ? `<div class="result">${esc(st.result)} · ${ago(st.lastRun)}</div>` : ''}`;
  }
  const sym = { BTC: '₿', ETH: 'Ξ', SOL: 'S', XRP: 'X', DOGE: 'Ð', LTC: 'Ł', 'GC=F': 'Au', 'SI=F': 'Ag', 'CL=F': '⛽' }[c.asset.toUpperCase()] || c.asset.replace(/[^A-Z0-9]/gi, '').slice(0, 1).toUpperCase();
  const coin = `<span class="coin" data-coin="${esc(c.asset)}">${esc(sym)}</span>`;
  if (c.kind === 'close') {
    return `${ports('action')}${head('Action', acctBadge)}<div class="act-title">Close ${coin} ${esc(c.asset)}</div><div class="kv">${c.side === 'any' ? 'Any open position' : 'The ' + c.side + ' position'} · ${c.fraction}%</div>${chart(n, ctx)}${st.result ? `<div class="result">${esc(st.result)} · ${ago(st.lastRun)}</div>` : ''}`;
  }
  const side = { long: 'Long', short: 'Short', buy: 'Buy', sell: 'Sell' }[c.side];
  const lev = !['buy', 'sell'].includes(c.side);
  const pos = (board.positions || []).filter((p) => p.actionId === n.id);
  const tp = c.takeProfitSteps?.length ? c.takeProfitSteps.map((s) => `+${s.pct}% (${s.sizePct}%)`).join(', ') : null;
  return `${ports('action')}${head('Action', acctBadge)}
    <div class="act-title">${side} ${coin} ${esc(c.asset)}</div>
    <div class="kv">${c.amount.type === 'all' ? '<span><b>Everything held</b> <button class="unit" data-act="amount-unit">change</button></span>' : `<span>${c.side === 'sell' ? 'Sell' : 'Allocate'} <b>${c.amount.type === 'usd' ? '$' : ''}<input class="inline" size="${String(c.amount.value).length + 1}" data-field="amount" value="${c.amount.value}" inputmode="decimal" aria-label="Amount">${c.amount.type === 'pct' ? '%' : ''}</b> <button class="unit" data-act="amount-unit">${c.amount.type === 'usd' ? 'dollars' : c.side === 'sell' ? '% of holding' : '% of balance'}</button></span>`}
      ${c.side === 'sell' ? '' : `<span>Take ${tp ? `<b>${tp}</b>` : `<b>+<input class="inline w40" size="${String(c.takeProfitPct ?? '–').length + 1}" data-field="takeProfitPct" value="${c.takeProfitPct ?? ''}" placeholder="–" inputmode="decimal" aria-label="Take profit percent">%</b>`}</span>`}</div>
    ${c.side === 'sell' ? '' : `<div class="kv"><span>Stop <b>−<input class="inline w40" size="${String(c.stopLossPct ?? '–').length + 1}" data-field="stopLossPct" value="${c.stopLossPct ?? ''}" placeholder="–" inputmode="decimal" aria-label="Stop loss percent">%</b></span>${c.trailingStopPct ? `<span>Trailing <b>${c.trailingStopPct}%</b></span>` : ''}${lev && c.stopLossPct ? `<span class="muted">≈ −${money(c.amount.type === 'usd' ? (c.amount.value * c.stopLossPct * c.leverage) / 100 : null, 0)} at the stop</span>` : ''}</div>
    <div class="links"><button data-act="edit-node">${tp ? 'Change take profit steps' : '+ Take profit in steps'}</button></div>`}
    ${chart(n, ctx)}
    ${lev ? `<div class="lev"><span>Leverage</span><input type="range" min="1" max="${Math.max(c.leverage, ctx.maxLeverage || 20)}" step="1" value="${c.leverage}" data-field="leverage" aria-label="Leverage"><b>${c.leverage}×</b></div>` : ''}
    ${pos.map((p) => `<div class="result">Open: ${p.side} ${num(p.qty)} ${esc(p.asset.symbol)} at ${money(p.entry)}${p.unrealized != null ? ` · <span class="${p.unrealized >= 0 ? 'up' : 'down'}">${p.unrealized >= 0 ? '+' : '−'}${money(Math.abs(p.unrealized), 2)}</span>` : ''}${p.stopLossPrice ? ` · stop ${money(p.stopLossPrice)}` : ''}</div>`).join('')}
    ${st.result ? `<div class="result">${esc(st.result)} · ${ago(st.lastRun)}</div>` : ''}`;
}

// --------------------------------------------------------------- chart
const chartCache = new Map(); // key -> {at, data, svg}
export function chartKey(n) { return `${n.config.asset}|${n.config.market || ''}|${n.state?.range || '1W'}`; }
function chart(n, ctx) {
  const range = ctx.ranges[n.id] || '1W';
  const key = `${n.config.asset}|${n.config.market || ''}|${range}`;
  const hit = chartCache.get(key);
  return `<div class="chart" data-chart="${esc(key)}">${hit?.html || `<div class="row"><span class="px">…</span><div class="ranges">${rangeBtns(range)}</div></div><svg viewBox="0 0 280 96" preserveAspectRatio="none"></svg><div class="axis"><span></span><span></span><span></span></div>`}</div>`;
}
const rangeBtns = (r) => ['1D', '1W', '1M'].map((x) => `<button data-act="range" data-range="${x}" class="${x === r ? 'on' : ''}">${x}</button>`).join('');

export async function loadChart(key, force = false) {
  const hit = chartCache.get(key);
  if (hit && !force && Date.now() - hit.at < 60000) return hit.html;
  if (hit?.loading) return hit.loading;
  const [asset, market, range] = key.split('|');
  const p = fetch(`/api/market/candles?asset=${encodeURIComponent(asset)}&market=${encodeURIComponent(market)}&range=${range}`).then((r) => r.json()).then((d) => {
    if (d.error) throw new Error(d.error);
    const html = chartHtml(d, range);
    chartCache.set(key, { at: Date.now(), html });
    return html;
  }).catch((e) => {
    const html = `<div class="row"><span class="px">—</span><div class="ranges">${rangeBtns(range)}</div></div><div class="result">${esc(e.message)}</div>`;
    chartCache.set(key, { at: Date.now() - 45000, html });
    return html;
  });
  chartCache.set(key, { ...(hit || {}), loading: p, at: hit?.at || 0 });
  return p;
}

function chartHtml(d, range) {
  const pts = d.candles.filter((c) => c[1] != null);
  if (pts.length < 2) return `<div class="row"><span class="px">${money(d.price)}</span><div class="ranges">${rangeBtns(range)}</div></div><div class="result">No price history</div>`;
  const first = pts[0][1], last = d.price ?? pts.at(-1)[1];
  const chg = ((last - first) / first) * 100;
  const ys = pts.map((p) => p[1]);
  const min = Math.min(...ys), max = Math.max(...ys);
  const W = 280, H = 96, pad = 6;
  const x = (i) => (i / (pts.length - 1)) * (W - 8);
  const y = (v) => pad + (1 - (v - min) / (max - min || 1)) * (H - 2 * pad);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  const tone = chg >= 0 ? 'up' : 'down';
  const fmtD = (t) => new Date(t).toLocaleString('en-GB', range === '1D' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' });
  const mid = pts[Math.floor(pts.length / 2)][0];
  return `<div class="row"><span class="px">${money(last)}</span><span class="chg ${chg >= 0 ? 'up' : 'down'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span><div class="ranges">${rangeBtns(range)}</div></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Price over ${range}"><line x1="0" x2="${W}" y1="${y(first).toFixed(1)}" y2="${y(first).toFixed(1)}" class="chart-grid" stroke-dasharray="2 3" stroke-width="1" vector-effect="non-scaling-stroke"/><path d="${path}" fill="none" class="${tone}-stroke" stroke-width="1.4" vector-effect="non-scaling-stroke"/><circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(pts.at(-1)[1]).toFixed(1)}" r="3" class="${tone}-fill"/></svg>
    <div class="axis"><span>${fmtD(pts[0][0])}</span><span>${fmtD(mid)}</span><span>${fmtD(pts.at(-1)[0])}</span></div>`;
}

export function colorCoins(root) {
  for (const c of root.querySelectorAll('.coin[data-coin]')) c.style.background = COIN_COLORS[c.dataset.coin.toUpperCase()] || '#555';
}
