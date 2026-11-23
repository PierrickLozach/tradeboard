import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, SecretBox } from '../server/store.js';
import { Engine, scheduleDue, lastSlot, nextSlot } from '../server/engine.js';
import { applyGraph, newBoard, normalizeTrigger, normalizeSchedule } from '../server/board.js';
import { PaperBroker, AlpacaBroker, IbkrBroker, CcxtBroker } from '../server/brokers/index.js';
import { outletItems } from '../server/signals/more.js';
import { PriceSources } from '../server/market/sources.js';

class FakeMarket {
  constructor(prices) { this.prices = prices; }
  async price(a) { const s = typeof a === 'string' ? a : a.symbol; if (this.prices[s] == null) throw new Error('no price'); return { price: this.prices[s] }; }
  async candles() { return []; }
}
// a catalog with one option chain and one prediction market, values changed by the tests
class FakeCatalog {
  constructor() {
    this.chance = 0.4; this.closedOdds = false;
    this.chain = [
      { id: 'AAPL261218C00350000', expiry: '2026-12-18', right: 'call', strike: 350, bid: 9.8, ask: 10, multiplier: 100, delta: 0.45 },
      { id: 'AAPL261218C00360000', expiry: '2026-12-18', right: 'call', strike: 360, bid: 5.8, ask: 6, multiplier: 100, delta: 0.3 },
      { id: 'AAPL261218P00330000', expiry: '2026-12-18', right: 'put', strike: 330, bid: 4.8, ask: 5, multiplier: 100, delta: -0.3 }
    ];
    this.filings = []; this.history = []; this.releaseText = 'NVIDIA announces record revenue of $57 billion and raises its outlook.';
  }
  async pickOption(a, { right, strikeMode, strikeValue }) {
    const list = this.chain.filter((c) => c.right === right);
    const target = strikeMode === 'otm' ? 345 * (1 + (right === 'call' ? 1 : -1) * strikeValue / 100) : 345;
    return { ...list.sort((x, y) => Math.abs(x.strike - target) - Math.abs(y.strike - target))[0], underlyingPrice: 345, source: 'test' };
  }
  async optionQuote(a, id) { const c = this.chain.find((x) => x.id === id); return c ? { ...c, mid: (c.bid + c.ask) / 2, underlyingPrice: 345 } : null; }
  async oddsNow() { return { chance: this.chance, closed: this.closedOdds }; }
  async nextEarnings() { return { date: '2026-11-25', time: 'After the close', epsForecast: 2.5 }; }
  async earningsFilings() { return this.filings; }
  async filingText(f) { return { url: 'https://sec.example/' + f.id, text: this.releaseText }; }
  async earningsHistory() { return this.history; }
  async transcripts() { return this.calls || []; }
  async transcriptText() { return 'Operator: welcome. CEO: demand for Blackwell is far above supply.'; }
}

function setup({ prices = { AAPL: 345, BTC: 60000, ETH: 2000 }, now = Date.parse('2026-11-23T10:00:00Z') } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-more-'));
  const store = new Store(dir);
  const catalog = new FakeCatalog();
  let t = now;
  const engine = new Engine({ store, box: new SecretBox(dir), market: new FakeMarket(prices), catalog, now: () => t });
  const board = newBoard('more');
  store.data.boards.push(board);
  board.status = 'on';
  return { store, engine, catalog, board, market: engine.market, setNow: (x) => (t = x), advance: (ms) => (t += ms) };
}
const chain = (signal, trigger, action) => ({ nodes: [signal && { id: 's', type: 'signal', config: signal }, { id: 't', type: 'trigger', config: trigger }, { id: 'a', type: 'action', config: action }].filter(Boolean), edges: [signal && { from: 's', to: 't' }, { from: 't', to: 'a' }].filter(Boolean) });
const open = (store) => store.data.positions.filter((p) => p.status === 'open');

// ------------------------------------------------------------------ triggers
test('trigger "any time" with no signal acts once as soon as the board runs', async () => {
  const { engine, store, board } = setup();
  applyGraph(board, chain(null, { when: 'anytime' }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 100 } }));
  await engine.tick(); await engine.tick();
  assert.equal(store.data.positions.length, 1);
  assert.equal(board.nodes.find((n) => n.id === 't').state.status, 'done');
});

test('"only after" waits for its time; "only before" stops acting after it', async () => {
  const s = setup();
  applyGraph(s.board, chain({ kind: 'price', asset: 'BTC', op: 'above', value: 1 }, { when: 'after', from: '2026-11-23T12:00:00Z' }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }));
  await s.engine.tick(); assert.equal(s.store.data.positions.length, 0);
  s.setNow(Date.parse('2026-11-23T12:00:30Z')); await s.engine.tick(); assert.equal(s.store.data.positions.length, 1);
  const b = setup();
  applyGraph(b.board, chain({ kind: 'price', asset: 'BTC', op: 'above', value: 70000 }, { when: 'before', until: '2026-11-23T11:00:00Z', mode: 'every', cooldownMinutes: 0 }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }));
  await b.engine.tick(); assert.equal(b.store.data.positions.length, 0);
  b.setNow(Date.parse('2026-11-23T11:30:00Z')); b.market.prices.BTC = 71000; await b.engine.tick();
  assert.equal(b.store.data.positions.length, 0, 'too late');
  assert.equal(b.board.nodes.find((n) => n.id === 't').state.status, 'expired');
});

test('schedule "every week on Monday 09:00" starts at the next Monday after Start', async () => {
  const mon = new Date(2026, 10, 23, 10, 0).getTime(); // Monday 10:00 local
  const s = setup({ now: mon });
  applyGraph(s.board, chain(null, { when: 'schedule', schedule: { freq: 'weekly', weekday: 1, time: '09:00' } }, { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'usd', value: 50 } }));
  await s.engine.tick();
  assert.equal(s.store.data.positions.length, 0, 'today 09:00 was before Start');
  s.setNow(mon + 6 * 864e5 + 22 * 3600000); await s.engine.tick(); // Sunday night
  assert.equal(s.store.data.positions.length, 0);
  s.setNow(new Date(2026, 10, 30, 9, 0, 20).getTime()); await s.engine.tick();
  assert.equal(s.store.data.positions.length, 1);
  await s.engine.tick();
  assert.equal(s.store.data.positions.length, 1, 'once per slot');
  s.setNow(new Date(2026, 11, 7, 9, 1).getTime()); await s.engine.tick();
  assert.equal(s.store.data.positions.length, 2);
});

test('schedule maths: hourly, weekdays, monthly on the 31st, every 15 minutes', () => {
  const t = new Date(2026, 10, 27, 18, 40).getTime(); // Friday 18:40
  assert.equal(new Date(lastSlot(normalizeSchedule({ freq: 'hourly', minute: 30 }), t)).getMinutes(), 30);
  assert.equal(new Date(nextSlot({ freq: 'weekdays', time: '08:00' }, t)).getDay(), 1, 'next weekday after Friday evening is Monday');
  assert.equal(new Date(nextSlot({ freq: 'monthly', monthday: 31, time: '08:00' }, t)).getDate(), 30, 'November has 30 days');
  assert.equal(scheduleDue({ freq: 'minutes', every: 15 }, t - 14 * 60000, t), false);
  assert.equal(scheduleDue({ freq: 'minutes', every: 15 }, t - 15 * 60000, t), true);
  assert.deepEqual(normalizeTrigger({ mode: 'schedule', schedule: { time: '09:00', days: [1, 2, 3, 4, 5] } }).schedule, { freq: 'weekdays', time: '09:00' });
  assert.equal(normalizeTrigger({ from: '2026-12-01T00:00:00Z' }).when, 'after');
});

// ------------------------------------------------------------------ signals
test('prediction-market odds: fires when the chance crosses above the level', async () => {
  const { engine, store, board, catalog } = setup();
  applyGraph(board, chain({ kind: 'odds', venue: 'polymarket', marketId: '123', question: 'Fed cuts in December?', outcome: 'Yes', op: 'crosses_above', pct: 60 }, { when: 'anytime' }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }));
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  catalog.chance = 0.65; await engine.tick();
  assert.equal(store.data.positions.length, 1);
  assert.equal(board.nodes.find((n) => n.id === 's').state.chance, 0.65);
});

test('earnings: learns the old filings, fires on a new SEC release when EPS beats', async () => {
  const { engine, store, board, catalog, advance } = setup();
  catalog.filings = [{ id: 'old', at: Date.parse('2026-08-27T20:00:00Z') }];
  applyGraph(board, chain({ kind: 'earnings', symbol: 'NVDA', condition: 'beat' }, { when: 'anytime' }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }));
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  const sig = board.nodes.find((n) => n.id === 's');
  assert.equal(sig.state.nextReport.date, '2026-11-25');
  // the release arrives, EPS numbers not yet in the database → waits, then fires once they are
  advance(120000); sig.state.nextCheck = 0;
  catalog.filings = [{ id: 'new', at: Date.parse('2026-11-23T10:01:00Z') }, ...catalog.filings];
  engine.judge = async () => ({ match: false, reason: 'no EPS figure' });
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  catalog.history = [{ date: Date.parse('2026-11-23T10:01:00Z'), eps: 2.68, consensus: 2.47, surprisePct: 8.5 }];
  advance(120000); sig.state.nextCheck = 0;
  await engine.tick();
  assert.equal(store.data.positions.length, 1);
  assert.match(sig.state.lastMatch.reason, /EPS 2.68 vs 2.47 expected \(\+8.5%\)/);
});

test('earnings "says that…" asks the AI about the press release; earnings call reads the transcript', async () => {
  const s = setup();
  s.catalog.filings = [];
  applyGraph(s.board, chain({ kind: 'earnings', symbol: 'NVDA', condition: 'statement', statement: 'raises its outlook' }, { when: 'anytime' }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }));
  const seen = [];
  s.engine.judge = async (st, item) => { seen.push([st, item.text]); return { match: /raises its outlook/.test(item.text), reason: 'says it' }; };
  await s.engine.tick();
  s.catalog.filings = [{ id: 'q3', at: Date.parse('2026-11-23T10:00:00Z') }];
  s.board.nodes.find((n) => n.id === 's').state.nextCheck = 0;
  await s.engine.tick();
  assert.equal(s.store.data.positions.length, 1);
  assert.deepEqual(seen[0], ['raises its outlook', 'NVIDIA announces record revenue of $57 billion and raises its outlook.']);
  const c = setup();
  c.catalog.calls = [];
  applyGraph(c.board, chain({ kind: 'earnings_call', symbol: 'NVDA', statement: 'demand far above supply' }, { when: 'anytime' }, { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }));
  c.engine.judge = async (st, item) => ({ match: /far above supply/.test(item.text), reason: 'CEO said so' });
  await c.engine.tick();
  c.catalog.calls = [{ id: 'call-q3', url: 'https://fool.example/t', at: Date.now(), title: 'nvidia q3 call' }];
  c.board.nodes.find((n) => n.id === 's').state.nextCheck = 0;
  await c.engine.tick();
  assert.equal(c.store.data.positions.length, 1);
});

test('news from chosen outlets: feeds + Google News, deduplicated, every keyword required', async () => {
  const urls = [];
  const rss = (items) => `<rss><channel>${items.map(([t, d]) => `<item><title>${t}</title><guid>${t}</guid><pubDate>${new Date(Date.parse('2026-11-23T09:00:00Z') + d).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
  const fetch = async (u) => {
    urls.push(String(u));
    if (String(u).includes('bloomberg.com/markets')) return new Response(rss([['Jensen Huang steps down as Nvidia CEO', 1000], ['Oil rises', 0]]));
    if (String(u).includes('news.google.com') && String(u).includes('reuters')) return new Response(rss([['Jensen Huang steps down as Nvidia CEO - Reuters', 2000], ['Jensen Huang visits Taipei - Reuters', 0]]));
    return new Response(rss([]));
  };
  const items = await outletItems({ outlets: ['bloomberg', 'reuters'], keywords: ['Jensen Huang', 'steps down'] }, { fetch });
  assert.deepEqual(items.map((i) => i.text), ['Jensen Huang steps down as Nvidia CEO']);
  assert.ok(urls.some((u) => decodeURIComponent(u).includes('"Jensen Huang" "steps down" site:reuters.com')));
  assert.ok(!urls.some((u) => u.includes('cnbc')), 'only the outlets ticked');
});

test('X with several accounts: one signal reads all of them (official API, one state per account)', async () => {
  const { xItems } = await import('../server/signals/sources.js');
  const fetch = async (u) => {
    const s = String(u);
    if (s.includes('/users/by/username/a')) return new Response(JSON.stringify({ data: { id: '1' } }));
    if (s.includes('/users/by/username/b')) return new Response(JSON.stringify({ data: { id: '2' } }));
    if (s.includes('/users/1/')) return new Response(JSON.stringify({ data: [{ id: '10', text: 'from a', created_at: '2026-11-23T10:00:00Z' }], meta: { newest_id: '10' } }));
    return new Response(JSON.stringify({ data: [{ id: '20', text: 'from b', created_at: '2026-11-23T10:01:00Z' }], meta: { newest_id: '20' } }));
  };
  const st = {};
  const items = await xItems({ handles: ['a', 'b'] }, st, { fetch, x: { bearerToken: 'T' } });
  assert.deepEqual(items.map((i) => i.author), ['@b', '@a']);
  assert.equal(st.per.a.sinceId, '10');
  assert.equal(st.per.b.sinceId, '20');
});

test('Instagram: posts read with the session cookie; a refused session says what to do', async () => {
  const { instagramItems } = await import('../server/signals/more.js');
  let cookie;
  const ok = async (u, o) => { cookie = o.headers.cookie; return new Response(JSON.stringify({ data: { user: { edge_owner_to_timeline_media: { edges: [{ node: { id: '9', shortcode: 'ABC', taken_at_timestamp: 1795400000, edge_media_to_caption: { edges: [{ node: { text: 'Launching today 🚀' } }] } } }] } } } })); };
  const items = await instagramItems({ handles: ['nasa'] }, {}, { fetch: ok, instagram: { sessionId: 'S123' } });
  assert.equal(cookie, 'sessionid=S123');
  assert.equal(items[0].text, 'Launching today 🚀');
  assert.equal(items[0].url, 'https://www.instagram.com/p/ABC/');
  await assert.rejects(instagramItems({ handles: ['nasa'] }, {}, { fetch: async () => new Response('', { status: 401 }), instagram: { sessionId: 'x' } }), /sessionid/);
  await assert.rejects(instagramItems({ handles: ['nasa'] }, {}, { fetch: ok, instagram: {} }), /Instagram session or an RSS bridge/);
});

// ------------------------------------------------------------------ actions
test('buy then sell everything, and sell half of the holding', async () => {
  const { engine, store, board } = setup();
  applyGraph(board, chain(null, { when: 'anytime' }, { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'usd', value: 400 } }));
  await engine.tick();
  const a = board.nodes.find((n) => n.id === 'a');
  a.config = { ...a.config, side: 'sell', amount: { type: 'pct', value: 50 } };
  await engine.runAction(board, a);
  assert.ok(Math.abs(store.data.paper.paper.positions[0].qty - 0.1) < 1e-9);
  assert.ok(Math.abs(open(store)[0].qty - 0.1) < 1e-9, 'board record follows');
  a.config = { ...a.config, amount: { type: 'all', value: 100 } };
  await engine.runAction(board, a);
  assert.equal(store.data.paper.paper.positions.length, 0);
  assert.equal(open(store).length, 0);
});

test('option: buys the right contract for the cash, take profit on the premium, paper cash adds up', async () => {
  const { engine, store, board, catalog } = setup();
  applyGraph(board, chain(null, { when: 'anytime' }, { kind: 'option', asset: 'AAPL', right: 'call', expiryDays: 25, strikeMode: 'otm', strikeValue: 5, amount: { type: 'usd', value: 1300 }, takeProfitPct: 50, stopLossPct: 50 }));
  await engine.tick();
  const p = open(store)[0];
  assert.equal(p.kind, 'option');
  assert.equal(p.contract.id, 'AAPL261218C00360000', '5% OTM of 345 ≈ 362 → the 360 strike');
  assert.equal(p.qty, 2, '$1300 / $600 per contract = 2');
  assert.equal(p.entry, 6);
  assert.ok(Math.abs(store.data.paper.paper.cash - (10000 - 1200 - 1.3)) < 1e-9, 'premium + $0.65 per contract');
  catalog.chain[1].bid = 9.1; catalog.chain[1].ask = 9.3;
  await engine.tick();
  assert.equal(p.status, 'closed');
  assert.equal(p.closeReason, 'Take profit (premium)');
  assert.ok(Math.abs(p.pnl - ((9.1 - 6) * 200 - 1.3)) < 1e-6, 'sold at the bid: +$618.70');
});

test('option: too little cash for one contract is skipped, and it is sold before expiry', async () => {
  const s = setup();
  applyGraph(s.board, chain(null, { when: 'anytime' }, { kind: 'option', asset: 'AAPL', right: 'put', amount: { type: 'usd', value: 300 } }));
  await s.engine.tick();
  assert.equal(s.store.data.positions.length, 0);
  assert.ok(s.store.data.plays.some((x) => x.type === 'skipped' && /less than one contract/.test(x.text)));
  const e = setup({ now: Date.parse('2026-12-18T02:00:00Z') });
  applyGraph(e.board, chain(null, { when: 'anytime' }, { kind: 'option', asset: 'AAPL', right: 'call', amount: { type: 'contracts', value: 1 }, closeDaysBeforeExpiry: 1 }));
  await e.engine.tick();
  assert.equal(e.store.data.positions[0].status, 'closed');
  assert.match(e.store.data.positions[0].closeReason, /before expiry/);
});

test('option expiring with no quote settles at intrinsic value (paper)', async () => {
  const s = setup();
  applyGraph(s.board, chain(null, { when: 'anytime' }, { kind: 'option', asset: 'AAPL', right: 'call', amount: { type: 'contracts', value: 1 }, closeDaysBeforeExpiry: 0 }));
  await s.engine.tick();
  const p = open(s.store)[0];
  s.catalog.chain = [];
  s.setNow(Date.parse('2026-12-19T12:00:00Z'));
  s.market.prices.AAPL = 370;
  await s.engine.tick();
  assert.equal(p.status, 'closed');
  assert.equal(p.closeReason, 'Expired in the money');
  assert.equal(p.exitPrice, 20, 'AAPL 370 − strike 350');
});

test('close all: this board only by default; options filter; account scope closes everything', async () => {
  const { engine, store, board } = setup();
  const other = newBoard('other'); other.status = 'on'; store.data.boards.push(other);
  applyGraph(other, chain(null, { when: 'anytime' }, { kind: 'trade', asset: 'BTC', side: 'long', leverage: 2, amount: { type: 'usd', value: 100 } }));
  applyGraph(board, { nodes: [
    { id: 't', type: 'trigger', config: { when: 'anytime' } },
    { id: 'a1', type: 'action', config: { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'usd', value: 100 } } },
    { id: 'a2', type: 'action', config: { kind: 'option', asset: 'AAPL', right: 'call', amount: { type: 'contracts', value: 1 } } },
    { id: 'c', type: 'action', config: { kind: 'close_all', filter: 'options' } }
  ], edges: [{ from: 't', to: 'a1' }, { from: 't', to: 'a2' }] });
  await engine.tick();
  assert.equal(open(store).length, 3);
  const c = board.nodes.find((n) => n.id === 'c');
  await engine.runAction(board, c);
  assert.deepEqual(open(store).map((p) => p.asset.symbol).sort(), ['BTC', 'ETH']);
  c.config.filter = 'all';
  await engine.runAction(board, c);
  assert.deepEqual(open(store).map((p) => p.asset.symbol), ['BTC'], 'the other board keeps its position');
  c.config.scope = 'account';
  await engine.runAction(board, c);
  assert.equal(open(store).length, 0);
  assert.equal(store.data.paper.paper.positions.length, 0);
});

test('brokers: Alpaca option order uses the OCC symbol; IBKR looks the contract up; ccxt finds the option market', async () => {
  const calls = [];
  const f = async (u, o = {}) => { calls.push({ u: String(u), body: o.body ? JSON.parse(o.body) : null, m: o.method }); return new Response(JSON.stringify(String(u).includes('secdef/search') ? [{ conid: 265598 }] : String(u).includes('secdef/info') ? [{ conid: 777, maturityDate: '20261218' }] : String(u).includes('/orders') && String(u).includes('iserver') ? [{ order_id: '9' }] : { id: 'o1', filled_avg_price: '6.1' })); };
  const contract = { id: 'AAPL261218C00360000', expiry: '2026-12-18', strike: 360, right: 'call', ask: 6, multiplier: 100 };
  const al = new AlpacaBroker({ config: { paper: true }, secrets: { apiKey: 'k', secret: 's' } }, { fetchImpl: f, market: {} });
  const r = await al.openOption({ contract, qty: 2 });
  assert.deepEqual(calls[0].body, { symbol: 'AAPL261218C00360000', qty: '2', side: 'buy', type: 'market', time_in_force: 'day' });
  assert.equal(r.price, 6.1);
  const ib = new IbkrBroker({ config: { gatewayUrl: 'http://127.0.0.1:5000', accountId: 'DU1', insecureTls: false } }, { fetchImpl: f, market: {} });
  const r2 = await ib.openOption({ underlying: { symbol: 'AAPL', market: 'stock' }, contract, qty: 1 });
  assert.match(calls.find((c) => c.u?.includes('secdef/info')).u, /conid=265598&sectype=OPT&month=DEC26&strike=360&right=C/);
  assert.equal(calls.find((c) => c.u?.includes('/iserver/account/') && c.u.endsWith('/orders')).body.orders[0].conid, 777);
  assert.equal(r2.venueConid, 777);
  const ex = { markets: { 'BTC/USD:BTC-261218-60000-C': { symbol: 'BTC/USD:BTC-261218-60000-C', option: true, base: 'BTC', strike: 60000, optionType: 'call', expiry: Date.parse('2026-12-18T08:00:00Z'), contractSize: 1 } }, loadMarkets: async () => {}, amountToPrecision: (s, a) => String(a), createOrder: async (...a) => { calls.push({ ccxt: a }); return { id: 'd1' }; } };
  const cx = new CcxtBroker({ config: { exchange: 'deribit' }, secrets: {} }, { exchangeFactory: () => ex });
  const r3 = await cx.openOption({ underlying: { symbol: 'BTC', market: 'crypto' }, contract: { expiry: '2026-12-18', strike: 60000, right: 'call', ask: 2900 }, qty: 0.5 });
  assert.equal(r3.venueSymbol, 'BTC/USD:BTC-261218-60000-C');
  assert.deepEqual(calls.at(-1).ccxt.slice(0, 4), ['BTC/USD:BTC-261218-60000-C', 'market', 'buy', 0.5]);
});

test('price sources: Yahoo 429 pauses Yahoo and falls back to Nasdaq for stocks, CBOE for indexes, ECB for forex', async () => {
  const hits = [];
  const fetch = async (u) => {
    const s = String(u); hits.push(s);
    if (s.includes('yahoo')) return new Response('Too Many Requests', { status: 429 });
    if (s.includes('nasdaq.com/api/quote/AAPL/info')) return new Response(JSON.stringify({ data: { companyName: 'Apple', primaryData: { lastSalePrice: '$347.32', netChange: '+4.76' } } }));
    if (s.includes('cboe.com') && s.includes('quotes/_SPX')) return new Response(JSON.stringify({ data: { current_price: 6910.39, prev_day_close: 6900 } }));
    if (s.includes('frankfurter')) return new Response(JSON.stringify({ rates: { '2026-11-20': { USD: 1.098 }, '2026-11-23': { USD: 1.099 } } }));
    return new Response('{}', { status: 404 });
  };
  const ps = new PriceSources(fetch);
  const a = await ps.quote({ symbol: 'AAPL', market: 'stock' }, { light: true });
  assert.equal(a.price, 347.32); assert.equal(a.source, 'nasdaq');
  assert.ok(ps.yahooPausedUntil > Date.now());
  const n = hits.filter((h) => h.includes('yahoo')).length;
  const i = await ps.quote({ symbol: '^GSPC', market: 'index' }, { light: true });
  assert.equal(i.price, 6910.39);
  assert.equal(hits.filter((h) => h.includes('yahoo')).length, n, 'Yahoo is not asked again while paused');
  const fx = await ps.quote({ symbol: 'EUR/USD', market: 'forex' }, { light: true });
  assert.equal(fx.price, 1.099);
});
