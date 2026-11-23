// Backtest: replays a board over a past window with the live engine itself, on a simulated
// clock, historical prices and the posts published at the time, with paper money.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Engine, PAPER_ACCOUNT } from '../engine.js';
import { emptyDb } from '../store.js';
import { resolveAsset } from '../market/index.js';
import { candleHistory, postHistory, oddsHistory, TF_MS, HistoryError } from './history.js';
import { describeCall } from '../signals/calls.js';
import { Audit, withTrace, trace } from '../audit.js';
import { checkEvery, everyLabel } from '../intervals.js';

const TEXT = ['x', 'telegram', 'rss', 'news', 'webhook', 'instagram'];
const WINDOW_MS = { '15m': 9e5, '1h': 36e5, '4h': 144e5, '24h': 864e5, '7d': 6048e5, '30d': 2592e6 };
export const baseTimeframe = (spanMs) => (spanMs <= 2.5 * 864e5 ? '1m' : spanMs <= 15 * 864e5 ? '5m' : spanMs <= 61 * 864e5 ? '15m' : '1h');

// ------------------------------------------------------------------ market at a simulated time
export class HistoricalMarket {
  constructor({ from, to, baseTf, fetchImpl = fetch, preferExchange = 'binance', loader = candleHistory, minuteLoader }) {
    Object.assign(this, { from, to, baseTf, fetchImpl, preferExchange, loader });
    this.minuteLoader = minuteLoader !== undefined ? minuteLoader : loader === candleHistory ? candleHistory : null;
    this.now = from;
    this.series = new Map(); // key -> Promise<{candles, source, tf}>
    this.ready = new Map(); // key -> resolved
    this.sources = new Set();
    this.agg = new Map();
  }
  key(a, tf) { return `${a.market}:${a.symbol}:${tf}`; }
  load(asset, tf = this.baseTf, warmMs = 0) {
    const a = typeof asset === 'string' ? resolveAsset(asset) : asset;
    const k = this.key(a, tf);
    const have = this.ready.get(k);
    if (have && have.from <= this.from - warmMs) return Promise.resolve(have);
    if (!this.series.has(k) || warmMs) {
      const from = this.from - warmMs;
      this.series.set(k, this.loader(a, from, this.to, tf, { fetchImpl: this.fetchImpl, preferExchange: this.preferExchange }).then((r) => {
        const v = { ...r, from, tfMs: TF_MS[r.tf] || TF_MS[tf] };
        this.ready.set(k, v);
        this.sources.add(`${a.symbol}: ${r.source}${r.tf !== tf ? ` (${r.tf} candles)` : ''}`);
        return v;
      }));
    }
    return this.series.get(k);
  }
  static idx(c, t) { // last candle with c.t <= t
    let lo = 0, hi = c.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (c[m].t <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }
  // the last price known at time t (never a later one): the close of the last finished candle
  priceIn(s, t) {
    const c = s.candles;
    if (!c.length) throw new HistoryError('no candles');
    const i = HistoricalMarket.idx(c, t);
    if (i < 0) return c[0].o;
    const k = c[i];
    if (t >= k.t + s.tfMs) return k.c;
    return i > 0 && c[i - 1].t + s.tfMs <= t ? c[i - 1].c : k.o;
  }
  // between two candles (an order placed after a post), crypto and commodity prices come from the 1-minute candle
  async minutePrice(a, t) {
    if (this.baseTf === '1m' || !['crypto', 'commodity'].includes(a.market) || !this.minuteLoader) return null;
    const m = Math.floor(t / 6e4) * 6e4;
    const k = `${a.market}:${a.symbol}:${m}`;
    this.minutes ||= new Map();
    if (!this.minutes.has(k)) this.minutes.set(k, this.minuteLoader(a, m - 6e4, m, '1m', { fetchImpl: this.fetchImpl, preferExchange: this.preferExchange }).then((r) => r.candles.at(-1)?.c ?? null).catch(() => null));
    return this.minutes.get(k);
  }
  async price(asset) {
    const a = typeof asset === 'string' ? resolveAsset(asset) : asset;
    const s = await this.load(a);
    const fine = this.now % s.tfMs ? await this.minutePrice(a, this.now) : null;
    const p = fine ?? this.priceIn(s, this.now);
    const d = this.priceIn(s, this.now - 864e5);
    return { price: p, change24h: d ? ((p - d) / d) * 100 : null, source: s.source, at: this.now };
  }
  // closed candles up to now (+ the forming one), at the asked timeframe when it was loaded, else built from the base candles
  async candles(asset, { timeframe, limit = 200 } = {}) {
    const a = typeof asset === 'string' ? resolveAsset(asset) : asset;
    const tf = timeframe || this.baseTf;
    let s = this.ready.get(this.key(a, tf));
    if (!s) {
      const base = await this.load(a);
      s = this.aggregate(a, base, tf);
    }
    const c = s.candles;
    const i = HistoricalMarket.idx(c, this.now);
    if (i < 0) return [];
    const out = c.slice(Math.max(0, i + 1 - limit), i + 1);
    const last = out.at(-1);
    if (this.now < last.t + s.tfMs) out[out.length - 1] = { ...last, c: this.priceIn(s, this.now) };
    return out;
  }
  aggregate(a, base, tf) {
    const ms = TF_MS[tf] || base.tfMs;
    if (ms <= base.tfMs) return base;
    const k = this.key(a, tf) + ':agg';
    if (this.agg.has(k)) return this.agg.get(k);
    const out = [];
    for (const x of base.candles) {
      const t = Math.floor(x.t / ms) * ms;
      const last = out.at(-1);
      if (last && last.t === t) { last.h = Math.max(last.h, x.h); last.l = Math.min(last.l, x.l); last.c = x.c; last.v = (last.v || 0) + (x.v || 0); }
      else out.push({ t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v });
    }
    const v = { candles: out, source: base.source, tf, tfMs: ms };
    this.agg.set(k, v);
    return v;
  }
  // the base candle that ended exactly now, for stops on highs and lows; none for a position opened inside it
  bar(asset, openedAt) {
    const a = typeof asset === 'string' ? resolveAsset(asset) : asset;
    const s = this.ready.get(this.key(a, this.baseTf));
    if (!s) return null;
    const i = HistoricalMarket.idx(s.candles, this.now - s.tfMs);
    const k = s.candles[i];
    if (!k || k.t + s.tfMs !== this.now || (openedAt && openedAt > k.t)) return null;
    return k;
  }
  first(asset) { const s = this.ready.get(this.key(asset, this.baseTf)); return s?.candles.find((c) => c.t >= this.from); }
  last(asset) { const s = this.ready.get(this.key(asset, this.baseTf)); return s?.candles.at(-1); }
}

// ------------------------------------------------------------------ company data and odds as known at the time
class TimeCatalog {
  constructor(real, clock, odds) { this.real = real; this.clock = clock; this.odds = odds; }
  get now() { return this.clock.t; }
  async earningsFilings(sym) { return (await this.real.earningsFilings(sym)).filter((f) => f.at <= this.now); }
  filingText(f) { return this.real.filingText(f); }
  async earningsHistory(sym) { return (await this.real.earningsHistory(sym)).filter((r) => r.date <= this.now); }
  async nextEarnings() { return null; }
  // a transcript is counted as available at the end of its publication day
  async transcripts(sym) { return (await this.real.transcripts(sym)).filter((t) => t.at + 12 * 3600000 <= this.now); }
  transcriptText(t) { return this.real.transcriptText(t); }
  async oddsNow({ marketId, outcome = 'Yes', venue }) {
    const pts = this.odds.get(`${venue}:${marketId}:${outcome}`) || [];
    const i = HistoricalMarket.idx(pts, this.now);
    if (i < 0) throw new Error('no odds yet at this time');
    return { chance: pts[i].p, closed: false };
  }
  async pickOption() { throw new Error('Options cannot be backtested: there is no free history of option prices'); }
  async optionQuote() { return null; }
  async optionChain() { throw new Error('Options cannot be backtested'); }
}

// ------------------------------------------------------------------ the run
export async function runBacktest({ board, days = 30, from, to, startBalance = 10000, latencySeconds, maxPosts = 400, label = '', perTrade = null, offline = false, changes = null, main, cacheDir, fetchImpl = fetch, onProgress = () => {}, loader, postsLoader = postHistory, oddsLoader = oddsHistory }) {
  latencySeconds = latencySeconds ?? defaultLatency(board, main.settings);
  to = Math.min(Number(to) || Date.now(), Date.now());
  from = Number(from) || to - Math.max(1, Number(days) || 30) * 864e5;
  if (!(to - from >= 3600000)) throw new HistoryError('The period must be at least an hour');
  if (to - from > 366 * 864e5) throw new HistoryError('The period can be at most a year');
  const baseTf = baseTimeframe(to - from);
  const tfMs = TF_MS[baseTf];
  from = Math.floor(from / tfMs) * tfMs;
  const notes = [];
  const progress = (phase, p) => onProgress({ phase, progress: p });

  // ---- a copy of the board on paper
  const b = structuredClone(board);
  b.status = 'on'; b.accountId = 'paper'; b.chat = [];
  let liveAccounts = 0;
  for (const n of b.nodes) {
    n.state = {};
    if (n.type === 'action' && n.config.accountId && n.config.accountId !== 'paper') { liveAccounts++; n.config.accountId = null; }
  }
  if (board.accountId && board.accountId !== 'paper' || liveAccounts) notes.push('Trades are simulated on paper money, whatever account the board uses');
  if (!b.nodes.some((n) => n.type === 'action')) throw new HistoryError('The board has no action to test');

  const clock = { t: from };
  // past prices do not change: kept on disk, so running the same period again downloads nothing
  const real = loader || candleHistory;
  const saved = cacheDir ? diskCandles(real, path.join(cacheDir, 'candles')) : real;
  const market = new HistoricalMarket({ from, to, baseTf, fetchImpl, preferExchange: main.settings.marketExchange, loader: saved, minuteLoader: real === candleHistory ? saved : null });
  const db = emptyDb();
  db.settings = { ...structuredClone(main.settings), liveTrading: false, secrets: {} };
  db.boards = [b];
  db.paper = { paper: { cash: startBalance, positions: [], options: [], realized: 0 } };
  const store = { data: db, save() {}, flush() {} };
  const odds = new Map();
  const catalog = new TimeCatalog(main.catalog, clock, odds);
  const engine = new Engine({ store, box: main.box, market, catalog, fetchImpl: async () => new Response('{}'), now: () => clock.t });
  engine.dryRun = true;
  engine.lastSync = Infinity;

  // ---- what the board needs from the past
  const posts = new Map(); // signal id -> items oldest first
  const events = new Set();
  const latency = Math.max(0, Number(latencySeconds) || 0) * 1000;
  let xCost = 0, postsFetched = 0;
  const signals = b.nodes.filter((n) => n.type === 'signal');
  for (const [i, s] of signals.entries()) {
    const c = s.config;
    progress(`Collecting what “${s.title}” saw`, 0.05 + (0.25 * i) / Math.max(1, signals.length));
    if (TEXT.includes(c.kind)) {
      const h = await postsLoader(c, from, to, { fetchImpl, blockFetch: main.blockFetch?.(), x: main.xSource(), cacheDir, maxPosts, offline, onProgress: (m) => progress(m, 0.1) });
      posts.set(s.id, h.items);
      notes.push(...h.notes);
      xCost += h.cost; postsFetched += h.fetched;
      for (const it of h.items) events.add(Math.min(to, it.at + latency));
    } else if (c.kind === 'odds') {
      if (!c.marketId) throw new HistoryError(`“${s.title}” has no market chosen`);
      odds.set(`${c.venue}:${c.marketId}:${c.outcome || 'Yes'}`, await oddsLoader(c, from - 864e5, to, { fetchImpl }));
    } else if (['price', 'change', 'indicator'].includes(c.kind)) {
      const a = resolveAsset(c.asset, c.market);
      const warm = c.kind === 'change' ? WINDOW_MS[c.window] || 864e5 : 0;
      await market.load(a, baseTf, warm);
      if (c.kind === 'indicator') {
        const tf = c.timeframe || '1h';
        const n = Math.max(c.period || 14, c.slow || 0) * 3 + 5;
        await market.load(a, tf, n * (TF_MS[tf] || 36e5));
      }
    } else if (c.kind === 'earnings' || c.kind === 'earnings_call') {
      // filings and transcripts come from the live catalog, cut at the simulated time
      if (c.kind === 'earnings') { const f = await main.catalog.earningsFilings(c.symbol).catch(() => []); for (const x of f) if (x.at >= from && x.at <= to) events.add(x.at + latency); }
      else { const tr = await main.catalog.transcripts(c.symbol).catch(() => []); for (const x of tr) if (x.at >= from && x.at <= to) events.add(x.at + 12 * 3600000); }
    } else if (c.kind === 'time') {
      const at = Date.parse(c.at);
      if (at >= from && at <= to) events.add(at);
    }
  }
  for (const a of b.nodes.filter((n) => n.type === 'action' && n.config.asset && ['trade', 'close'].includes(n.config.kind))) await market.load(resolveAsset(a.config.asset, a.config.market));
  if (b.nodes.some((n) => n.config.kind === 'option')) notes.push('Option actions are skipped: there is no free history of option prices');

  // ---- the AI reads every post once, in parallel (the replay then reads from its cache)
  const toRead = [];
  for (const s of signals) {
    const c = s.config;
    const items = (posts.get(s.id) || []).filter((it) => !c.keywords?.length || c.keywords.every((k) => String(k).toLowerCase().split('|').some((x) => it.text.toLowerCase().includes(x.trim()))));
    for (const it of items) toRead.push(c.mode === 'calls' ? () => main.extract(it, c) : c.statement ? () => main.judge(c.statement, it) : null);
  }
  let reused = 0, fresh = 0;
  for (const s of signals) {
    const c = s.config;
    if (!(c.mode === 'calls' || c.statement)) continue;
    for (const it of posts.get(s.id) || []) { if (main.readingKnown?.(it, c)) reused++; else fresh++; }
  }
  const jobs = toRead.filter(Boolean);
  let done = 0, aiErrors = 0;
  const worker = async () => { while (jobs.length) { const j = jobs.shift(); try { await withTrace({ silent: true }, j); } catch { aiErrors++; } done++; progress(fresh ? `The AI is reading the posts (${done}/${toRead.filter(Boolean).length}${reused ? `, ${reused} read before` : ''})` : `Reusing the AI’s earlier readings (${done}/${toRead.filter(Boolean).length})`, 0.3 + 0.4 * (done / Math.max(1, toRead.filter(Boolean).length))); } };
  if (jobs.length) await Promise.all(Array.from({ length: 4 }, worker));
  if (aiErrors) notes.push(`The AI could not read ${aiErrors} post(s); they count as no call`);
  if (reused + fresh) notes.push(fresh ? `AI: ${fresh} post(s) read now${reused ? `, ${reused} reading(s) reused from earlier runs` : ''}` : `AI: all ${reused} reading(s) reused from earlier runs, nothing read again`);

  // the replay answers from memory: same signals code, posts published up to the simulated time
  const ctx = {
    market, catalog, fetch: async () => new Response('{}'), now: from,
    judge: (st, it) => main.judge(st, it), extract: (it, c) => main.extract(it, c),
    history: (node, now) => { const list = posts.get(node.id) || []; const i = HistoricalMarket.idx(list.map((x) => ({ t: x.at + latency })), now); return i < 0 ? [] : list.slice(Math.max(0, i - 99), i + 1).reverse(); }
  };
  engine.signalCtx = () => ({ ...ctx, now: clock.t });

  // ---- the replay
  const times = [];
  for (let t = from; t <= to; t += tfMs) times.push(t);
  for (const e of events) if (e > from && e <= to && e % tfMs) times.push(e);
  times.sort((x, y) => x - y);
  const equity = [];
  const paper = () => engine.broker('paper');
  const every = Math.max(1, Math.floor(times.length / 600));
  // the audit trail of the replay, in simulated time: checks that found something, AI reads, trigger decisions, orders
  const audit = new Audit({ now: () => clock.t, memoryMax: 6000, accept: (ev) => ev.level !== 'debug' && !['request', 'position'].includes(ev.type) });
  await withTrace({ audit, source: 'backtest', boardId: board.id }, async () => {
    clock.t = from;
    trace({ type: 'system', level: 'info', title: `Backtest from ${new Date(from).toISOString().slice(0, 16).replace('T', ' ')} to ${new Date(to).toISOString().slice(0, 16).replace('T', ' ')} UTC`, text: `${label ? label + ' · ' : ''}$${startBalance} paper · ${baseTf} candles · orders ${latency / 1000} s after each post`, data: { posts: [...posts.values()].reduce((s2, l) => s2 + l.length, 0), postsFetched, xCost: Math.round(xCost * 100) / 100, prices: [...market.sources] } });
    for (let i = 0; i < times.length; i++) {
      clock.t = market.now = times[i];
      await engine.tick();
      if (i % every === 0 || i === times.length - 1) {
        if (times[i] % tfMs === 0 || i === times.length - 1) equity.push([times[i], (await paper().balance()).total]);
      }
      if (i % 200 === 0) { progress(`Replaying ${new Date(times[i]).toISOString().slice(0, 16).replace('T', ' ')} UTC`, 0.7 + 0.28 * (i / times.length)); await new Promise((r) => setImmediate(r)); }
    }
  });
  clock.t = market.now = to;

  // ---- results
  const end = (await withTrace({ audit, source: 'backtest' }, () => paper().balance())).total;
  const trades = [];
  for (const p of db.positions) {
    const play = db.plays.find((x) => x.positionId === p.id && x.type === 'order');
    const exitPx = p.status === 'open' ? (await market.price(p.asset).catch(() => ({ price: p.mark }))).price : p.exitPrice;
    const dir = p.side === 'long' ? 1 : -1;
    const fee = p.entry * p.initialQty * 0.0005;
    const pnl = p.status === 'open' ? (p.realized || 0) + dir * (exitPx - p.entry) * p.qty - fee : (p.pnl || 0) - fee;
    const post = p.source?.post || play?.evidence;
    trades.push({ asset: p.asset.symbol, market: p.asset.market, kind: p.kind || 'trade', side: p.side, leverage: p.leverage, margin: p.margin, entry: p.entry, exit: exitPx, openedAt: p.openedAt, closedAt: p.closedAt || null, open: p.status === 'open', reason: p.status === 'open' ? 'Still open at the end' : p.closeReason, pnl: round2(pnl), pnlPct: p.margin ? round2((pnl / p.margin) * 100) : null, call: p.source?.call, post: post ? { text: String(post.text || '').slice(0, 280), url: post.url, at: post.at } : null });
  }
  trades.sort((x, y) => x.openedAt - y.openedAt);
  const closed = trades.filter((t) => !t.open);
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  let peak = startBalance, mdd = 0;
  for (const [, v] of equity) { peak = Math.max(peak, v); mdd = Math.max(mdd, peak ? (peak - v) / peak : 0); }
  // buy & hold of the asset traded the most (or the first one watched)
  const counts = {};
  for (const t of trades) counts[t.asset] = (counts[t.asset] || 0) + 1;
  const mainSym = Object.entries(counts).sort((x, y) => y[1] - x[1])[0]?.[0] || signals.map((s) => s.config.asset).find(Boolean) || null;
  let benchmark = null;
  if (mainSym) {
    const a = resolveAsset(mainSym, trades.find((t) => t.asset === mainSym)?.market);
    try {
      await market.load(a);
      const f = market.first(a), l = market.last(a);
      if (f && l) {
        const s = market.ready.get(market.key(a, baseTf));
        benchmark = { asset: a.symbol, from: f.o, to: l.c, returnPct: round2(((l.c - f.o) / f.o) * 100), curve: equity.map(([t]) => [t, round2(startBalance * (market.priceIn(s, t) / f.o))]) };
      }
    } catch {}
  }
  const plays = db.plays;
  const calls = plays.filter((p) => p.type === 'call').map((p) => ({ at: p.at, text: p.text, post: p.evidence ? { text: String(p.evidence.text || '').slice(0, 280), url: p.evidence.url, at: p.evidence.at } : null }));
  const skipped = plays.filter((p) => ['skipped', 'blocked', 'error'].includes(p.type)).map((p) => ({ at: p.at, type: p.type, title: p.title, text: p.text }));
  const pnl = end - startBalance;
  const retPct = (pnl / startBalance) * 100;
  const postsRead = [...posts.values()].reduce((s, l) => s + l.length, 0);
  const summary = {
    startBalance, endBalance: round2(end), pnl: round2(pnl), returnPct: round2(retPct), trades: trades.length, closedTrades: closed.length, openAtEnd: trades.length - closed.length,
    wins: wins.length, losses: losses.length, winRate: trades.length ? round2((wins.length / trades.length) * 100) : null,
    avgWin: wins.length ? round2(wins.reduce((s, t) => s + t.pnl, 0) / wins.length) : null, avgLoss: losses.length ? round2(losses.reduce((s, t) => s + t.pnl, 0) / losses.length) : null,
    profitFactor: losses.reduce((s, t) => s - t.pnl, 0) > 0 ? round2(wins.reduce((s, t) => s + t.pnl, 0) / losses.reduce((s, t) => s - t.pnl, 0)) : wins.length ? null : null,
    avgMargin: trades.length ? round2(trades.reduce((x, t) => x + (t.margin || 0), 0) / trades.length) : null, maxMargin: trades.length ? Math.max(...trades.map((t) => t.margin || 0)) : null,
    maxDrawdownPct: round2(mdd * 100), best: trades.length ? Math.max(...trades.map((t) => t.pnl)) : null, worst: trades.length ? Math.min(...trades.map((t) => t.pnl)) : null,
    benchmark: benchmark ? { asset: benchmark.asset, returnPct: benchmark.returnPct } : null, postsRead, calls: calls.length, skipped: skipped.length, liquidations: trades.filter((t) => t.reason === 'Liquidated').length
  };
  summary.verdict = verdict(summary, (to - from) / 864e5);
  notes.unshift(`Prices: ${[...market.sources].join('; ') || 'none needed'}. Replayed on ${baseTf} candles; stops and targets are checked on each candle’s high and low${baseTf === '1m' ? '' : ', orders after a post are filled at that minute’s crypto price'}.`);
  if (postsRead) notes.push(`${postsRead} post(s) in the window${postsFetched ? `, ${postsFetched} newly read${xCost ? ` (≈ $${xCost.toFixed(2)} of X/twitterapi.io credit)` : ''}` : ''}. Orders are placed ${latencySeconds} s after each post (time to see it and read it).`);
  notes.push('Fees: 0.05% per order. Fills at the candle price, no slippage or funding rates beyond that.');
  return {
    id: 'bt_' + crypto.randomBytes(5).toString('hex'), boardId: board.id, boardName: board.name, at: Date.now(),
    params: { from, to, days: round2((to - from) / 864e5), startBalance, latencySeconds, maxPosts, timeframe: baseTf, label, perTrade: perTrade || boardAmount(b), changes: changes?.length ? changes : null, offline: !!offline, readsReused: reused, readsNew: fresh },
    summary, audit: audit.all(), auditCount: audit.seq, equity: equity.map(([t, v]) => [t, round2(v)]), benchmark: benchmark?.curve || null, trades: trades.slice(0, 500), calls: calls.slice(0, 300), skipped: skipped.slice(0, 300), notes: [...new Set(notes)]
  };
}

function verdict(s, days) {
  const d = Math.round(days);
  if (!s.trades) return { tone: 'neutral', text: `No trade in ${d} days: the board never acted${s.postsRead ? ` on the ${s.postsRead} post(s) it read` : ''}.` };
  const bh = s.benchmark ? ` ${s.benchmark.asset} buy & hold: ${s.benchmark.returnPct >= 0 ? '+' : ''}${s.benchmark.returnPct}%.` : '';
  const beat = s.benchmark ? s.returnPct > s.benchmark.returnPct : null;
  const few = s.trades < 10 ? ` Only ${s.trades} trade${s.trades > 1 ? 's' : ''}: too few to call it a reliable edge.` : '';
  if (s.pnl > 0) return { tone: 'good', text: `Profitable: ${fmt$(s.pnl)} (${s.returnPct >= 0 ? '+' : ''}${s.returnPct}%) in ${d} days, ${s.winRate}% of trades won, worst drawdown −${s.maxDrawdownPct}%.${bh}${beat === false ? ' Holding would have done better.' : beat ? ' It beat holding.' : ''}${few}` };
  return { tone: 'bad', text: `Lost money: ${fmt$(s.pnl)} (${s.returnPct}%) in ${d} days, ${s.winRate}% of trades won, worst drawdown −${s.maxDrawdownPct}%${s.liquidations ? `, ${s.liquidations} liquidation${s.liquidations > 1 ? 's' : ''}` : ''}.${bh}${few}` };
}
const round2 = (n) => Math.round(n * 100) / 100;
const fmt$ = (n) => (n >= 0 ? '+' : '−') + '$' + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
export { describeCall };

// on average a post is seen half a check interval after it is published, plus about 30 s to read it and place the order
export function defaultLatency(board, settings = {}) {
  const every = board.nodes.filter((n) => n.type === 'signal').map((n) => checkEvery(n.config, settings)).filter(Boolean);
  return every.length ? Math.round(Math.max(...every) / 2) + 30 : 60;
}
export { everyLabel };

// what the board itself puts into a trade (for the summary when the backtest keeps it)
function boardAmount(b) {
  const a = b.nodes.find((n) => n.type === 'action' && (n.config.kind === 'follow' || (n.config.kind === 'trade' && n.config.side !== 'sell')));
  return a?.config.amount ? { ...a.config.amount, fromBoard: true } : null;
}

// a candle request answered from disk when the same one was made before (same asset, timeframe, start, end)
export function diskCandles(loader, dir) {
  return async (asset, from, to, tf, opts) => {
    const key = crypto.createHash('sha1').update(JSON.stringify([asset.market, asset.symbol, tf, Math.floor(from), Math.floor(to), opts?.preferExchange || ''])).digest('hex');
    const file = path.join(dir, key.slice(0, 2), key + '.json');
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const r = await loader(asset, from, to, tf, opts);
    if (r?.candles?.length && to <= Date.now()) {
      try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, JSON.stringify(r), { mode: 0o600 }); } catch {}
    }
    return r;
  };
}
