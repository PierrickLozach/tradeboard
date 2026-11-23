import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, SecretBox } from '../server/store.js';
import { Engine, scheduleDue } from '../server/engine.js';
import { applyGraph, newBoard } from '../server/board.js';
import { evaluateSignal, parseFeed } from '../server/signals/index.js';
import { resolveAsset, rsi, sma, ema } from '../server/market/index.js';

class FakeMarket {
  constructor(prices) { this.prices = prices; this.candleData = {}; }
  async price(a) { const s = typeof a === 'string' ? a : a.symbol; if (this.prices[s] == null) throw new Error('no price ' + s); return { price: this.prices[s], change24h: 0 }; }
  async candles(a, { limit = 50 } = {}) { const s = typeof a === 'string' ? a : a.symbol; const c = this.candleData[s] || Array.from({ length: limit }, (_, i) => this.prices[s] * (1 + i / 1000)); return c.map((v, i) => ({ t: Date.now() - (c.length - i) * 6e4, o: v, h: v, l: v, c: v })); }
}
function setup(prices = { BTC: 60000, ETH: 2000 }, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-'));
  const store = new Store(dir);
  const box = new SecretBox(dir);
  const market = new FakeMarket(prices);
  let now = opts.now ?? Date.parse('2026-11-23T10:00:00Z');
  const engine = new Engine({ store, box, market, now: () => now, fetchImpl: opts.fetchImpl || fetch });
  const board = newBoard('t');
  store.data.boards.push(board);
  board.status = 'on';
  return { store, engine, market, board, setNow: (t) => (now = t), advance: (ms) => (now += ms) };
}
const graph = (actionCfg, sigCfg = { kind: 'price', asset: 'BTC', op: 'above', value: 50000 }, trigCfg = { mode: 'once' }) => ({
  nodes: [{ id: 's', type: 'signal', config: sigCfg }, { id: 't', type: 'trigger', config: trigCfg }, { id: 'a', type: 'action', config: actionCfg }],
  edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }]
});

test('long at 5x on paper: margin, quantity, stop price, then stop loss closes it', async () => {
  const { engine, market, board, store } = setup();
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 1000 }, leverage: 5, stopLossPct: 5 }));
  await engine.tick();
  const p = store.data.positions[0];
  assert.equal(p.side, 'long');
  assert.equal(p.margin, 1000);
  assert.ok(Math.abs(p.qty - (1000 * 5) / 60000) < 1e-9);
  assert.equal(p.stopLossPrice, 57000);
  assert.equal(board.nodes.find((n) => n.id === 't').state.status, 'done');
  // fires once only
  await engine.tick();
  assert.equal(store.data.positions.length, 1);
  market.prices.BTC = 56900;
  await engine.tick();
  assert.equal(p.status, 'closed');
  assert.equal(p.closeReason, 'Stop loss');
  assert.ok(p.pnl < -(3100 * p.initialQty) && p.pnl > -(3100 * p.initialQty) - 3, 'pnl ≈ −$258 minus the 0.05% fee: ' + p.pnl);
  const cash = store.data.paper.paper.cash;
  assert.ok(cash < 10000 - 263 && cash > 10000 - 275, 'cash reflects loss and fees: ' + cash);
});

test('take profit in steps closes half then the rest; short side works', async () => {
  const { engine, market, board, store } = setup();
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'short', amount: { type: 'usd', value: 500 }, leverage: 2, takeProfitSteps: [{ pct: 5, sizePct: 50 }, { pct: 10, sizePct: 50 }] }));
  await engine.tick();
  const p = store.data.positions[0];
  assert.equal(p.tpSteps[0].price, 57000);
  market.prices.BTC = 56900; await engine.tick();
  assert.equal(p.status, 'open');
  assert.ok(Math.abs(p.qty - p.initialQty / 2) < 1e-9);
  market.prices.BTC = 53900; await engine.tick();
  assert.equal(p.status, 'closed');
  assert.ok(p.pnl > 0);
});

test('trailing stop follows the price up', async () => {
  const { engine, market, board, store } = setup();
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 100 }, leverage: 1, trailingStopPct: 10 }));
  await engine.tick();
  const p = store.data.positions[0];
  market.prices.BTC = 70000; await engine.tick();
  assert.equal(p.stopLossPrice, 63000);
  market.prices.BTC = 62000; await engine.tick();
  assert.equal(p.status, 'closed');
  assert.ok(p.pnl > 0);
});

test('paper liquidation at 10x when the loss eats the margin', async () => {
  const { engine, market, board, store } = setup();
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 100 }, leverage: 10 }));
  await engine.tick();
  market.prices.BTC = 53900; await engine.tick();
  assert.equal(store.data.positions[0].closeReason, 'Liquidated');
});

test('buy then sell spot, % of balance amounts', async () => {
  const { engine, board, store } = setup();
  applyGraph(board, { nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'ETH', op: 'above', value: 1 } }, { id: 't', type: 'trigger', config: {} }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'pct', value: 10 } } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  await engine.tick();
  const p = store.data.positions[0];
  assert.equal(p.margin, 1000);
  assert.equal(p.leverage, 1);
  const sell = board.nodes.find((n) => n.id === 'a');
  sell.config = { ...sell.config, side: 'sell', amount: { type: 'usd', value: 400 } };
  const r = await engine.runAction(board, sell);
  assert.ok(r.ok, r.error);
  assert.ok(Math.abs(store.data.paper.paper.positions[0].qty - 0.3) < 1e-9);
});

test('"every" trigger re-fires on each rising edge, respecting the cooldown', async () => {
  const { engine, market, board, store, advance } = setup();
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }, { kind: 'price', asset: 'BTC', op: 'above', value: 61000 }, { mode: 'every', cooldownMinutes: 30 }));
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  market.prices.BTC = 62000; await engine.tick(); assert.equal(store.data.positions.length, 1);
  await engine.tick(); assert.equal(store.data.positions.length, 1, 'still true: no re-fire');
  market.prices.BTC = 60000; await engine.tick();
  market.prices.BTC = 62000; advance(10 * 60000); await engine.tick(); assert.equal(store.data.positions.length, 1, 'cooldown');
  market.prices.BTC = 60000; await engine.tick();
  market.prices.BTC = 62000; advance(31 * 60000); await engine.tick(); assert.equal(store.data.positions.length, 2);
});

test('schedule trigger without signals (DCA every day)', async () => {
  const { engine, board, store, advance } = setup();
  applyGraph(board, { nodes: [{ id: 't', type: 'trigger', config: { mode: 'schedule', schedule: { everyMinutes: 1440 } } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'usd', value: 25 } } }], edges: [{ from: 't', to: 'a' }] });
  await engine.tick(); assert.equal(store.data.positions.length, 0, 'starts at the next slot after Start, like Blink');
  advance(24 * 3600000); await engine.tick(); assert.equal(store.data.positions.length, 1);
  advance(3600000); await engine.tick(); assert.equal(store.data.positions.length, 1);
  advance(23 * 3600000); await engine.tick(); assert.equal(store.data.positions.length, 2);
});

test('scheduleDue at a time of day, on chosen days', () => {
  const mon9 = new Date(2026, 10, 23, 9, 0, 0).getTime(); // Monday 23 Nov 2026, 09:00 local
  const s = { time: '09:00', days: [1, 2, 3, 4, 5] };
  assert.equal(scheduleDue(s, 0, mon9 - 60000), false, 'Sunday slot not in days');
  assert.equal(scheduleDue(s, 0, mon9 + 60000), true);
  assert.equal(scheduleDue(s, mon9 + 60000, mon9 + 120000), false, 'already done today');
  assert.equal(scheduleDue({ time: '09:00' }, 0, mon9 + 7 * 3600000), false, 'too late (more than 6 h)');
});

test('time-only trigger fires once when "from" is reached', async () => {
  const { engine, board, store, setNow } = setup();
  applyGraph(board, { nodes: [{ id: 't', type: 'trigger', config: { from: '2026-11-23T12:00:00Z' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } } }], edges: [{ from: 't', to: 'a' }] });
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  setNow(Date.parse('2026-11-23T12:00:01Z')); await engine.tick(); await engine.tick();
  assert.equal(store.data.positions.length, 1);
});

test('"all" logic needs every signal; "any" one of them', async () => {
  const { engine, market, board, store } = setup();
  const g = { nodes: [{ id: 's1', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'above', value: 59000 } }, { id: 's2', type: 'signal', config: { kind: 'price', asset: 'ETH', op: 'above', value: 2500 } }, { id: 't', type: 'trigger', config: { logic: 'all' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } } }], edges: [{ from: 's1', to: 't' }, { from: 's2', to: 't' }, { from: 't', to: 'a' }] };
  applyGraph(board, g);
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  market.prices.ETH = 2600; await engine.tick(); assert.equal(store.data.positions.length, 1);
  g.nodes[2].config.logic = 'any'; g.nodes[0].config.value = 99999; market.prices.ETH = 1000;
  applyGraph(board, g); // config changed -> state reset, trigger re-armed
  await engine.tick(); assert.equal(store.data.positions.length, 1);
  market.prices.ETH = 3000; await engine.tick(); assert.equal(store.data.positions.length, 2);
});

test('text signal: first check only learns old posts, a new matching post fires, the AI verdict decides', async () => {
  let items = [{ id: '1', text: 'GM everyone' }, { id: '2', text: 'Going long BTC here, targets 70k' }];
  const { engine, board, store } = setup();
  engine.signalCtx = () => ({ market: engine.market, now: Date.now(), fetch: async () => new Response(`<rss><channel>${items.map((i) => `<item><guid>${i.id}</guid><title>${i.text}</title></item>`).join('')}</channel></rss>`), judge: async (statement, item) => ({ match: /long btc/i.test(item.text) && /long/.test(statement), reason: 'test' }) });
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 100 }, leverage: 5 }, { kind: 'rss', url: 'https://example.com/feed', statement: 'recommends going long BTC' }, { mode: 'every', cooldownMinutes: 0 }));
  await engine.tick();
  assert.equal(store.data.positions.length, 0, 'old posts never trade');
  const sig = board.nodes.find((n) => n.id === 's');
  sig.state.nextCheck = 0;
  items = [{ id: '3', text: 'Short ETH now' }, ...items];
  await engine.tick();
  assert.equal(store.data.positions.length, 0);
  sig.state.nextCheck = 0;
  items = [{ id: '4', text: 'Long BTC again, 5x' }, ...items];
  await engine.tick();
  assert.equal(store.data.positions.length, 1);
  assert.match(sig.state.lastMatch.text, /Long BTC again/);
});

test('webhook signal with keywords, no AI needed', async () => {
  const { engine, board, store } = setup();
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } }, { kind: 'webhook', keywords: ['buy'] }, { mode: 'every', cooldownMinutes: 0 }));
  const sig = board.nodes.find((n) => n.id === 's');
  sig.state.inbox = [{ id: 'h1', text: '{"action":"sell"}' }];
  await engine.tick(); assert.equal(store.data.positions.length, 0);
  sig.state.inbox = [{ id: 'h2', text: '{"action":"buy"}' }];
  await engine.tick(); assert.equal(store.data.positions.length, 1);
});

test('live account is blocked while live trading is off, and by the per-order limit', async () => {
  const { engine, board, store } = setup();
  store.data.accounts.push({ id: 'acc_live', name: 'Fake exchange', platform: 'ccxt', config: { exchange: 'binance' }, secrets: null, updatedAt: 1 });
  const orders = [];
  engine.brokers.set('acc_live:1', { live: true, balance: async () => ({ free: 1e6 }), open: async (o) => { orders.push(o); return { qty: 1, price: 60000, orderId: 'x', nativeStops: true }; } });
  board.accountId = 'acc_live';
  applyGraph(board, graph({ kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 6000 }, leverage: 3, stopLossPct: 2 }));
  await engine.tick();
  assert.equal(orders.length, 0);
  assert.match(store.data.plays.at(-1).text, /Live trading is off/);
  store.data.settings.liveTrading = true;
  const a = board.nodes.find((n) => n.id === 'a');
  let r = await engine.runAction(board, a);
  assert.match(r.error, /above the \$5000 limit/);
  a.config.amount.value = 1000;
  r = await engine.runAction(board, a);
  assert.ok(r.ok);
  assert.equal(orders[0].stopLossPrice, 58800);
  assert.equal(orders[0].leverage, 3);
  assert.equal(store.data.positions[0].native, true);
});

test('notify action posts JSON to the webhook', async () => {
  const calls = [];
  const { engine, board } = setup(undefined, { fetchImpl: async (u, o) => { calls.push({ u, body: JSON.parse(o.body) }); return new Response('ok'); } });
  applyGraph(board, graph({ kind: 'notify', url: 'https://hooks.example/x', message: 'BTC is up' }));
  await engine.tick();
  assert.equal(calls.length, 1);
  assert.match(calls[0].body.text, /BTC is up/);
});

test('indicators and price signals', async () => {
  assert.equal(sma([1, 2, 3, 4], 2), 3.5);
  assert.ok(Math.abs(ema([1, 2, 3, 4, 5], 3) - 4) < 1e-9);
  assert.equal(rsi(Array.from({ length: 30 }, (_, i) => i), 14), 100);
  const up = Array.from({ length: 30 }, (_, i) => 100 + (i % 2 ? 1 : -1) * 0.5);
  const r = rsi(up, 14); assert.ok(r > 40 && r < 60);
  const m = new FakeMarket({ BTC: 100 });
  const node = { config: { kind: 'price', asset: 'BTC', op: 'crosses_above', value: 105 }, state: {} };
  assert.equal((await evaluateSignal(node, { market: m })).value, false);
  m.prices.BTC = 110;
  const v = await evaluateSignal(node, { market: m });
  assert.equal(v.value, true); assert.equal(v.event, true);
  assert.equal((await evaluateSignal(node, { market: m })).value, false, 'a cross happens once');
});

test('resolveAsset', () => {
  assert.deepEqual(resolveAsset('bitcoin'), { symbol: 'BTC', market: 'crypto' });
  assert.deepEqual(resolveAsset('$sol'), { symbol: 'SOL', market: 'crypto' });
  assert.deepEqual(resolveAsset('BTCUSDT'), { symbol: 'BTC', market: 'crypto' });
  assert.deepEqual(resolveAsset('eurusd'), { symbol: 'EUR/USD', market: 'forex' });
  assert.deepEqual(resolveAsset('gold'), { symbol: 'GC=F', market: 'commodity' });
  assert.deepEqual(resolveAsset('nvda'), { symbol: 'NVDA', market: 'stock' });
  assert.deepEqual(resolveAsset('cac40'), { symbol: '^FCHI', market: 'index' });
});

test('feed parser: RSS and Atom, entities, CDATA', () => {
  const rss = parseFeed('<rss><channel><item><title><![CDATA[BTC &amp; ETH up]]></title><link>https://a/1</link><guid>g1</guid><pubDate>Mon, 23 Nov 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;Big&amp;nbsp;day&lt;/p&gt;</description></item></channel></rss>');
  assert.equal(rss[0].id, 'g1');
  assert.equal(rss[0].text, 'BTC & ETH up — Big day');
  assert.equal(rss[0].at, Date.parse('2026-11-23T10:00:00Z'));
  const atom = parseFeed('<feed><entry><id>e1</id><title>Hello</title><link href="https://b/2"/><updated>2026-11-23T10:00:00Z</updated></entry></feed>');
  assert.equal(atom[0].url, 'https://b/2');
  assert.equal(atom[0].text, 'Hello');
});

test('applyGraph keeps short ids and their links, drops invalid links, dedupes ids', () => {
  const b = newBoard();
  applyGraph(b, { nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', value: 1 } }, { id: 't', type: 'trigger' }, { id: 'a', type: 'action', config: { asset: 'BTC' } }, { id: 'bad id!', type: 'action', config: { asset: 'ETH' } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }, { from: 's', to: 'a' }, { from: 't', to: 'bad id!' }] });
  assert.deepEqual(b.edges.map((e) => e.from + '>' + e.to).slice(0, 2), ['s>t', 't>a']);
  assert.equal(b.edges.length, 3, 'signal→action dropped, renamed id kept its link');
  assert.ok(b.nodes.every((n) => n.x != null && n.y != null));
});
