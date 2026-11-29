// Board model: node defaults, validation of what the AI or the browser sends, layout, titles.
import { parseUrl } from './urlguard.js';
import { uid } from './store.js';
import crypto from 'node:crypto';
// 128 random bits, lowercase letters and digits (fits the token check)
export const newToken = () => BigInt('0x' + crypto.randomBytes(16).toString('hex')).toString(36).padStart(25, '0');
import { SIGNAL_KINDS } from './signals/index.js';
import { resolveAsset } from './market/index.js';
import { COMMODITIES, INDEXES } from './catalog.js';
const NICE = Object.fromEntries([...COMMODITIES, ...INDEXES]);
export const assetName = (a) => NICE[a] || NICE[String(a).toUpperCase()] || a;

const num = (v, d = null) => (v === '' || v == null || !isFinite(Number(v)) ? d : Number(v));
const str = (v, max = 500) => (v == null ? '' : String(v).slice(0, max));
const pick = (v, list, d) => (list.includes(v) ? v : d);

const TEXT_KINDS = ['x', 'telegram', 'rss', 'news', 'webhook', 'instagram'];
export function normalizeSignal(c = {}) {
  const kind = known(c.kind, Object.keys(SIGNAL_KINDS), 'price', 'signal');
  const o = { kind };
  if (['price', 'change', 'indicator'].includes(kind)) {
    o.asset = str(c.asset || 'BTC', 20);
    if (c.market) o.market = pick(c.market, ['crypto', 'stock', 'forex', 'commodity', 'index'], undefined);
  }
  if (kind === 'price') { o.op = pick(c.op, ['above', 'below', 'crosses_above', 'crosses_below'], 'above'); o.value = num(c.value, 0); }
  if (kind === 'change') { o.direction = pick(c.direction, ['up', 'down', 'either'], num(c.pct, 0) < 0 ? 'down' : 'up'); o.pct = Math.abs(num(c.pct, 5)); o.window = pick(c.window, ['15m', '1h', '4h', '24h', '7d', '30d'], '24h'); }
  if (kind === 'indicator') {
    o.indicator = pick(c.indicator, ['rsi', 'sma', 'ema', 'sma_cross', 'ema_cross'], 'rsi');
    o.timeframe = pick(c.timeframe, ['1m', '5m', '15m', '30m', '1h', '4h', '1d'], '1h');
    o.op = pick(c.op, ['above', 'below', 'crosses_above', 'crosses_below'], o.indicator === 'rsi' ? 'below' : o.indicator.endsWith('cross') ? 'crosses_above' : 'above');
    if (o.indicator === 'rsi') { o.period = num(c.period, 14); o.value = num(c.value, 30); }
    else if (o.indicator.endsWith('cross')) { o.fast = num(c.fast, 20); o.slow = num(c.slow, 50); }
    else o.period = num(c.period, 50);
  }
  const handleList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,\s]+/)).map((h) => String(h).replace(/^@|^https?:\/\/(www\.)?(x|twitter|instagram)\.com\//g, '').replace(/[^A-Za-z0-9_.]/g, '')).filter(Boolean).slice(0, 20);
  if (kind === 'x' || kind === 'instagram') {
    const hs = [...new Set([...handleList(c.handles), ...handleList(c.handle)])];
    if (kind === 'x') hs.forEach((h, i) => (hs[i] = h.replace(/\./g, '')));
    o.handle = hs[0] || '';
    if (hs.length > 1) o.handles = hs;
    o.statement = str(c.statement);
    if (c.includeReplies) o.includeReplies = true;
  }
  if (kind === 'earnings' || kind === 'earnings_call') {
    o.symbol = str(c.symbol || c.asset, 12).toUpperCase().replace(/^\$/, '').replace(/[^A-Z0-9.-]/g, '');
    if (kind === 'earnings') {
      o.condition = pick(c.condition, ['reported', 'beat', 'miss', 'statement'], c.statement ? 'statement' : 'reported');
      if (o.condition === 'statement') o.statement = str(c.statement);
      if (num(c.minSurprisePct)) o.minSurprisePct = Math.abs(num(c.minSurprisePct));
    } else o.statement = str(c.statement);
  }
  if (kind === 'odds') {
    o.venue = pick(c.venue, ['polymarket', 'kalshi'], 'polymarket');
    o.marketId = str(c.marketId, 120);
    o.question = str(c.question, 300);
    o.outcome = str(c.outcome || 'Yes', 60);
    o.op = pick(c.op, ['above', 'below', 'crosses_above', 'crosses_below'], 'above');
    o.pct = Math.min(100, Math.max(0, num(c.pct, 50)));
  }
  if (kind === 'telegram') { o.channel = str(c.channel, 100).replace(/^@|^https?:\/\/t\.me\/(s\/)?/g, '').replace(/[^A-Za-z0-9_].*$/, ''); o.statement = str(c.statement); }
  if (kind === 'rss') { o.url = webUrl(c.url); o.statement = str(c.statement); }
  if (kind === 'news') {
    o.outlets = (Array.isArray(c.outlets) ? c.outlets : []).filter((x) => ['bloomberg', 'reuters', 'wsj', 'ft', 'cnbc', 'ap'].includes(x));
    if (!o.outlets.length) delete o.outlets;
    if (c.query) o.query = str(c.query, 200);
    o.statement = str(c.statement);
  }
  if (kind === 'webhook') { o.statement = str(c.statement); o.token = /^[a-z0-9]{12,40}$/.test(c.token || '') ? c.token : newToken(); }
  if (TEXT_KINDS.includes(kind)) {
    // "calls": the AI reads each post as trade calls to follow; "statement": yes/no on one statement
    o.mode = c.mode === 'calls' || (!c.statement && c.mode !== 'statement' && (kind === 'x' || kind === 'telegram')) ? 'calls' : 'statement';
    if (o.mode === 'calls') {
      delete o.statement;
      if (Array.isArray(c.assets) && c.assets.length) o.assets = c.assets.map((a) => str(a, 15).toUpperCase().replace(/^\$/, '')).filter(Boolean).slice(0, 30);
      const sides = Array.isArray(c.sides) ? c.sides.filter((x) => ['long', 'short', 'close', 'update'].includes(x)) : [];
      if (sides.length && sides.length < 4) o.sides = sides;
      o.minConfidence = Math.min(1, Math.max(0.3, num(c.minConfidence, 0.7)));
    }
    if (num(c.maxAgeMinutes)) o.maxAgeMinutes = Math.max(5, num(c.maxAgeMinutes));
  }
  if (kind === 'time') o.at = isNaN(Date.parse(c.at)) ? new Date(Date.now() + 36e5).toISOString() : new Date(c.at).toISOString();
  if (Array.isArray(c.keywords)) o.keywords = c.keywords.map((k) => str(k, 60)).filter(Boolean).slice(0, 8);
  if (num(c.everySeconds)) o.everySeconds = Math.max(kind === 'telegram' || kind === 'x' ? 15 : kind === 'instagram' ? 120 : 30, num(c.everySeconds));
  return o;
}

// when: anytime | after (from) | before (until) | between | schedule
// mode: once | every (how often it may fire while its signals hold); schedule triggers fire on each slot
export function normalizeTrigger(c = {}) {
  const o = { logic: pick(c.logic, ['all', 'any'], 'all') };
  const from = c.from && !isNaN(Date.parse(c.from)) ? new Date(c.from).toISOString() : null;
  const until = c.until && !isNaN(Date.parse(c.until)) ? new Date(c.until).toISOString() : null;
  let when = pick(c.when, ['anytime', 'after', 'before', 'between', 'schedule'], null);
  if (!when) when = c.mode === 'schedule' || c.schedule ? 'schedule' : from && until ? 'between' : from ? 'after' : until ? 'before' : 'anytime';
  o.when = when;
  if (from && ['after', 'between', 'schedule'].includes(when)) o.from = from;
  if (until && ['before', 'between', 'schedule'].includes(when)) o.until = until;
  if (when === 'schedule') { o.mode = 'schedule'; o.schedule = normalizeSchedule(c.schedule || {}); }
  else {
    o.mode = pick(c.mode, ['once', 'every'], 'once');
    if (o.mode === 'every') o.cooldownMinutes = Math.max(0, num(c.cooldownMinutes, 60));
  }
  if (num(c.maxFires)) o.maxFires = Math.max(1, num(c.maxFires));
  return o;
}
const FREQS = ['minutes', 'hourly', 'daily', 'weekdays', 'weekly', 'monthly'];
export function normalizeSchedule(s = {}) {
  const time = /^\d{1,2}:\d{2}$/.test(s.time || '') ? s.time.padStart(5, '0') : '09:00';
  let freq = pick(s.freq, FREQS, null);
  // older boards: {everyMinutes} or {time, days}
  if (!freq) {
    if (s.everyMinutes) return { freq: 'minutes', every: Math.max(1, Math.min(44640, num(s.everyMinutes, 1440))) };
    const days = Array.isArray(s.days) ? s.days.map(Number) : null;
    if (!days || days.length === 7) freq = 'daily';
    else if (days.join(',') === '1,2,3,4,5') freq = 'weekdays';
    else if (days.length === 1) return { freq: 'weekly', weekday: days[0], time };
    else return { freq: 'daily', time, days: days.filter((d) => d >= 0 && d <= 6) };
  }
  if (freq === 'minutes') return { freq, every: Math.max(1, Math.min(44640, num(s.every ?? s.everyMinutes, 15))) };
  if (freq === 'hourly') return { freq, minute: Math.max(0, Math.min(59, num(s.minute, 0))) };
  if (freq === 'weekly') return { freq, weekday: Math.max(0, Math.min(6, num(s.weekday, 1))), time };
  if (freq === 'monthly') return { freq, monthday: Math.max(1, Math.min(31, num(s.monthday, 1))), time };
  return { freq, time };
}

export function normalizeAction(c = {}) {
  const kind = known(c.kind, ['trade', 'follow', 'option', 'close', 'close_all', 'notify'], 'trade', 'action');
  const o = { kind };
  if (kind === 'notify') { o.url = webUrl(c.url); o.message = str(c.message, 1000); return o; }
  if (kind === 'close_all') {
    o.scope = pick(c.scope, ['board', 'account'], 'board');
    o.filter = pick(c.filter, ['all', 'long', 'short', 'options'], 'all');
    if (c.accountId) o.accountId = str(c.accountId, 40);
    return o;
  }
  if (kind === 'option') {
    o.asset = str(c.asset || 'SPY', 20);
    if (c.market) o.market = pick(c.market, ['crypto', 'stock', 'index'], undefined);
    if (c.accountId) o.accountId = str(c.accountId, 40);
    o.right = pick(c.right, ['call', 'put'], 'call');
    o.expiryDays = Math.max(0, Math.min(800, num(c.expiryDays, 30)));
    if (c.expiry && /^\d{4}-\d{2}-\d{2}$/.test(c.expiry)) o.expiry = c.expiry;
    o.strikeMode = pick(c.strikeMode, ['atm', 'otm', 'itm', 'fixed', 'delta'], 'atm');
    if (o.strikeMode !== 'atm') o.strikeValue = num(c.strikeValue, o.strikeMode === 'delta' ? 0.3 : 5);
    const amt = c.amount || {};
    o.amount = { type: pick(amt.type, ['usd', 'contracts'], 'usd'), value: Math.max(0, num(amt.value, 500)) };
    o.stopLossPct = num(c.stopLossPct) != null ? Math.min(100, Math.abs(num(c.stopLossPct))) : null;
    o.takeProfitPct = num(c.takeProfitPct) != null ? Math.abs(num(c.takeProfitPct)) : null;
    o.closeDaysBeforeExpiry = num(c.closeDaysBeforeExpiry) != null ? Math.max(0, num(c.closeDaysBeforeExpiry)) : 1;
    return o;
  }
  if (kind === 'follow') {
    // trades whatever call the connected signal found: coin, direction and (optionally) his levels from the post
    if (c.accountId) o.accountId = str(c.accountId, 40);
    const amt = c.amount || {};
    o.amount = { type: pick(amt.type, ['usd', 'pct'], 'usd'), value: Math.max(0, num(amt.value, num(c.usd, 100))) };
    o.instrument = pick(c.instrument, ['futures', 'spot'], 'futures');
    o.leverage = o.instrument === 'spot' ? 1 : Math.min(125, Math.max(1, num(c.leverage, 1)));
    o.useCallLeverage = c.useCallLeverage === true;
    o.useCallLevels = c.useCallLevels !== false;
    o.stopLossPct = num(c.stopLossPct) != null ? Math.abs(num(c.stopLossPct)) : null;
    o.takeProfitPct = num(c.takeProfitPct) != null ? Math.abs(num(c.takeProfitPct)) : null;
    o.sides = (Array.isArray(c.sides) ? c.sides : ['long', 'short']).filter((x) => ['long', 'short'].includes(x));
    if (!o.sides.length) o.sides = ['long', 'short'];
    if (o.instrument === 'spot') o.sides = ['long'];
    o.onOpposite = pick(c.onOpposite, ['flip', 'close', 'ignore'], 'flip');
    o.followCloses = c.followCloses !== false;
    o.followUpdates = c.followUpdates !== false;
    o.waitForEntry = c.waitForEntry !== false;
    o.entryWaitHours = Math.min(168, Math.max(0.25, num(c.entryWaitHours, 24)));
    o.maxChasePct = Math.min(50, Math.max(0, num(c.maxChasePct, 2)));
    o.maxOpenPositions = Math.min(50, Math.max(1, num(c.maxOpenPositions, 5)));
    return o;
  }
  o.asset = str(c.asset || 'BTC', 20);
  if (c.market) o.market = pick(c.market, ['crypto', 'stock', 'forex', 'commodity', 'index'], undefined);
  if (c.accountId) o.accountId = str(c.accountId, 40);
  if (kind === 'close') { o.side = pick(c.side, ['long', 'short', 'any'], 'any'); o.fraction = Math.min(100, Math.max(1, num(c.fraction, 100))); return o; }
  o.side = pick(c.side, ['long', 'short', 'buy', 'sell'], 'long');
  const amt = c.amount || {};
  o.amount = { type: pick(amt.type, o.side === 'sell' ? ['usd', 'pct', 'all'] : ['usd', 'pct'], 'usd'), value: Math.max(0, num(amt.value, num(c.usd, 100))) };
  o.leverage = ['buy', 'sell'].includes(o.side) ? 1 : Math.min(125, Math.max(1, num(c.leverage, 1)));
  o.stopLossPct = num(c.stopLossPct) != null ? Math.abs(num(c.stopLossPct)) : null;
  o.takeProfitPct = num(c.takeProfitPct) != null ? Math.abs(num(c.takeProfitPct)) : null;
  o.trailingStopPct = num(c.trailingStopPct) != null ? Math.abs(num(c.trailingStopPct)) : null;
  o.takeProfitSteps = Array.isArray(c.takeProfitSteps) ? c.takeProfitSteps.map((s) => ({ pct: Math.abs(num(s.pct, 5)), sizePct: Math.min(100, Math.max(1, num(s.sizePct, 50))) })).slice(0, 6) : [];
  return o;
}

const NORM = { signal: normalizeSignal, trigger: normalizeTrigger, action: normalizeAction };

export function normalizeNode(n, old) {
  const type = pick(n.type, ['signal', 'trigger', 'action'], null);
  if (!type) throw new Error('node type must be signal, trigger or action');
  const config = NORM[type]({ ...(old?.config || {}), ...(n.config || {}) });
  if (config.asset) resolveAsset(config.asset, config.market); // throws on empty
  const sameConfig = old && JSON.stringify(old.config) === JSON.stringify(config);
  // how often it checks (or how old a post may be) is not what it watches: keep the posts already seen
  const PACING = ['everySeconds', 'maxAgeMinutes'];
  const strip = (c) => Object.fromEntries(Object.entries(c || {}).filter(([k]) => !PACING.includes(k)));
  const samePacing = old && !sameConfig && JSON.stringify(strip(old.config)) === JSON.stringify(strip(config));
  return {
    id: /^[a-z0-9_-]{1,40}$/i.test(n.id || '') ? n.id : uid(type[0] + '_'),
    type,
    title: str(n.title, 160) || autoTitle(type, config),
    x: num(n.x, old?.x ?? null), y: num(n.y, old?.y ?? null),
    config,
    state: sameConfig ? old.state || {} : samePacing ? { ...(old.state || {}), nextCheck: 0 } : { ...(old?.state?.inbox ? { inbox: old.state.inbox } : {}) }
  };
}

// Replace a board's nodes/edges with a proposal (from the AI or the editor), keeping
// state and positions of nodes that did not change.
export function applyGraph(board, graph) {
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  const rename = new Map();
  const nodes = (graph.nodes || []).slice(0, 60).map((n) => { const out = normalizeNode(n, byId.get(n.id)); if (n.id != null && out.id !== n.id) rename.set(String(n.id), out.id); return out; });
  const seenIds = new Set();
  for (const n of nodes) { if (seenIds.has(n.id)) { const id = uid(n.type[0] + '_'); n.id = id; } seenIds.add(n.id); }
  const ids = new Set(nodes.map((n) => n.id));
  const type = new Map(nodes.map((n) => [n.id, n.type]));
  const ok = (a, b) => (type.get(a) === 'signal' && type.get(b) === 'trigger') || (type.get(a) === 'trigger' && type.get(b) === 'action');
  const seen = new Set();
  const edges = [];
  for (const raw of graph.edges || []) {
    const e = { from: rename.get(String(raw.from)) || raw.from, to: rename.get(String(raw.to)) || raw.to };
    if (!ids.has(e.from) || !ids.has(e.to) || !ok(e.from, e.to)) continue;
    const k = e.from + '>' + e.to;
    if (seen.has(k)) continue;
    seen.add(k);
    edges.push({ id: 'e_' + e.from + '_' + e.to, from: e.from, to: e.to });
  }
  board.nodes = nodes;
  board.edges = edges;
  layout(board);
  return board;
}

// Columns: signals | triggers | actions, rows follow the edges
export function layout(board, force = false) {
  const col = { signal: 380, trigger: 820, action: 1260 }; // x = 40, 480, 920: room for the links between cards
  const W = { signal: 290, trigger: 350, action: 330 };
  void W;
  const placed = board.nodes.filter((n) => !force && n.x != null && n.y != null);
  const free = board.nodes.filter((n) => force || n.x == null || n.y == null);
  if (!free.length) return board;
  const rowOf = new Map();
  let row = 0;
  for (const t of board.nodes.filter((n) => n.type === 'trigger')) {
    const ins = board.edges.filter((e) => e.to === t.id).map((e) => e.from);
    const outs = board.edges.filter((e) => e.from === t.id).map((e) => e.to);
    const start = row;
    rowOf.set(t.id, start);
    ins.forEach((s, i) => { if (!rowOf.has(s)) rowOf.set(s, start + i); });
    outs.forEach((a, i) => { if (!rowOf.has(a)) rowOf.set(a, start + i); });
    row = start + Math.max(1, ins.length, outs.length);
  }
  const used = { signal: new Set(), trigger: new Set(), action: new Set() };
  for (const n of placed) used[n.type].add(Math.round((n.y - 200) / 300));
  for (const n of free) {
    let r = rowOf.get(n.id) ?? 0;
    while (used[n.type].has(r)) r++;
    used[n.type].add(r);
    n.x = col[n.type] - 340;
    n.y = 200 + r * (n.type === 'action' ? 470 : 300);
  }
  // keep actions (tall cards) from overlapping
  const acts = board.nodes.filter((n) => n.type === 'action').sort((a, b) => a.y - b.y);
  for (let i = 1; i < acts.length; i++) if (acts[i].x === acts[i - 1].x && acts[i].y < acts[i - 1].y + 450) acts[i].y = acts[i - 1].y + 450;
  return board;
}

const sideWord = { long: 'Long', short: 'Short', buy: 'Buy', sell: 'Sell' };
export function autoTitle(type, c) {
  if (type === 'signal') {
    switch (c.kind) {
      case 'price': return `${assetName(c.asset)} ${c.op.replace('_', ' ')} ${c.value}`;
      case 'change': return `${c.asset} ${c.direction === 'down' ? 'drops' : c.direction === 'up' ? 'rises' : 'moves'} ${c.pct}% in ${c.window}`;
      case 'indicator': return c.indicator === 'rsi' ? `${c.asset} RSI ${c.op} ${c.value} (${c.timeframe})` : `${c.asset} ${c.indicator.toUpperCase().replace('_', ' ')} (${c.timeframe})`;
      case 'x': return c.mode === 'calls' ? `Trade calls from @${c.handle}` : c.statement || `New post from @${c.handle}`;
      case 'telegram': return c.mode === 'calls' ? `Trade calls on t.me/${c.channel}` : c.statement || `New post on t.me/${c.channel}`;
      case 'news': return c.mode === 'calls' ? 'Trade calls in the news' : c.statement || ((c.keywords || []).length ? `News: ${c.keywords.join(', ')}` : c.query ? `News about ${c.query}` : 'News article');
      case 'rss': return c.mode === 'calls' ? 'Trade calls in the feed' : c.statement || 'New item in feed';
      case 'webhook': return c.mode === 'calls' ? 'Trade calls sent to the webhook' : c.statement || 'Webhook received';
      case 'time': return 'At ' + new Date(c.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
      case 'earnings': return c.condition === 'beat' ? `${c.symbol} beats earnings estimates` : c.condition === 'miss' ? `${c.symbol} misses earnings estimates` : c.condition === 'statement' ? c.statement || `${c.symbol} earnings` : `${c.symbol} reports earnings`;
      case 'earnings_call': return c.statement || `${c.symbol} earnings call`;
      case 'instagram': return c.mode === 'calls' ? `Trade calls from @${c.handle} on Instagram` : c.statement || `New Instagram post from @${c.handle}`;
      case 'odds': return `${c.question || 'Market'}: ${c.outcome} ${c.op.replace('_', ' ')} ${c.pct}%`;
    }
  }
  if (type === 'trigger') return c.mode === 'schedule' ? 'On a schedule' : c.when === 'after' ? 'Only after a time' : c.when === 'before' ? 'Only before a time' : c.when === 'between' ? 'Between two times' : c.mode === 'every' ? 'Every time this is true' : 'Once, when this is true';
  if (c.kind === 'notify') return 'Send a notification';
  if (c.kind === 'follow') return 'Follow the call';
  if (c.kind === 'option') return `Buy ${assetName(c.asset)} ${c.right}`;
  if (c.kind === 'close_all') return c.scope === 'account' ? 'Close everything on the account' : 'Close all positions';
  if (c.kind === 'close') return `Close ${c.asset} position`;
  return `${sideWord[c.side]} ${assetName(c.asset)}`;
}

export function newBoard(name = 'New board') {
  return { id: uid('b_'), name, status: 'off', accountId: 'paper', createdAt: Date.now(), updatedAt: Date.now(), nodes: [], edges: [], chat: [] };
}

// Compact text of a board for the AI (no runtime state)
export const KEPT_URL = '(saved address, kept as is)';
export function boardForAI(board) {
  const safe = (c) => { const o = { ...c }; if (o.kind === 'notify' && o.url) o.url = KEPT_URL; if (o.kind === 'webhook') delete o.token; return o; };
  return JSON.stringify({ name: board.name, status: board.status, nodes: board.nodes.map((n) => ({ id: n.id, type: n.type, title: n.title, config: safe(n.config) })), edges: board.edges.map((e) => ({ from: e.from, to: e.to })) });
}

// a web address written in a block: http(s) only, no user:password@ (checked again, with DNS, when it is fetched)
function webUrl(v) {
  const t = String(v ?? '').trim().slice(0, 1000);
  if (!t) return '';
  parseUrl(t);
  return t;
}

// a kind the app does not know is refused (an AI or a request cannot slip in something else; OWASP ASI05)
function known(v, list, dflt, what) {
  if (v == null || v === '') return dflt;
  if (!list.includes(v)) { const e = new Error(`Unknown ${what} kind "${String(v).slice(0, 40)}"`); e.status = 400; throw e; }
  return v;
}
