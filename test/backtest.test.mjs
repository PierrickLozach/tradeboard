import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, SecretBox } from '../server/store.js';
import { Engine } from '../server/engine.js';
import { applyGraph, newBoard } from '../server/board.js';
import { cleanCalls } from '../server/signals/calls.js';
import { runBacktest, HistoricalMarket, baseTimeframe } from '../server/backtest/index.js';

const H = 36e5;
const T0 = Date.UTC(2026, 9, 1); // 1 Oct 2026, a fixed past window
// synthetic 1h candles: a price path given as [hour, open, high, low, close]
function series(path, tf = '1h') {
  return path.map(([h, o, hi, lo, c]) => ({ t: T0 + h * H, o, h: hi, l: lo, c, v: 1 }));
}
function flat(n, px) { return Array.from({ length: n }, (_, i) => [i, px, px, px, px]); }

function mainEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-bt-'));
  const store = new Store(dir);
  const e = new Engine({ store, box: new SecretBox(dir), market: {}, catalog: {} });
  e.xSource = () => ({});
  return { e, dir };
}
const loaderFrom = (bySymbol) => async (asset, from, to, tf) => ({ candles: bySymbol[asset.symbol] || [], source: 'test', tf: '1h' });

function boardOf(graph) { const b = newBoard('bt'); applyGraph(b, graph); return b; }

test('price strategy: buys the dip, stop fills at the stop level on the low wick, no look-ahead', async () => {
  const { e, dir } = mainEngine();
  // 20 days span → 15m base tf asked, our loader answers 1h candles
  const path0 = flat(480, 100);
  path0[100] = [100, 100, 100, 94, 95];     // closes below 96 → the signal is true at 101:00
  path0[101] = [101, 95, 96, 95, 95.5];
  path0[120] = [120, 95.5, 96, 89, 92];      // low 89 < stop 90.25 (−5% of 95)
  for (let i = 121; i < 480; i++) path0[i] = [i, 92, 92, 92, 92];
  const board = boardOf({ nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'below', value: 96 } }, { id: 't', type: 'trigger', config: { when: 'anytime', mode: 'once' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 2, amount: { type: 'usd', value: 1000 }, stopLossPct: 5 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  const r = await runBacktest({ board, from: T0, to: T0 + 20 * 864e5, main: e, cacheDir: dir, loader: loaderFrom({ BTC: series(path0) }) });
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.equal(t.entry, 95, 'entered at the close of the candle that broke below 96, not before');
  assert.equal(t.reason, 'Stop loss');
  assert.ok(Math.abs(t.exit - 90.25) < 1e-9, 'filled at the stop level, not at the candle close');
  // loss: 2x on $1000 → qty 2000/95; (90.25 − 95) × qty − fees
  const qty = 2000 / 95;
  assert.ok(Math.abs(t.pnl - ((90.25 - 95) * qty - 2000 * 0.0005 - 90.25 * qty * 0.0005)) < 0.02, `pnl ${t.pnl}`);
  assert.ok(Math.abs(r.summary.pnl - t.pnl) < 0.05, 'equity change = the trade');
  assert.equal(r.summary.verdict.tone, 'bad');
  assert.equal(r.summary.benchmark.asset, 'BTC');
  assert.equal(r.summary.benchmark.returnPct, -8, 'BTC 100 → 92');
});

test('a gap through the stop fills at the open (worse than the stop), and liquidation happens on the wick at high leverage', async () => {
  const { e, dir } = mainEngine();
  const p = flat(100, 100);
  p[2] = [2, 100, 100, 100, 100];
  p[10] = [10, 80, 81, 79, 80]; // opens 20% lower
  for (let i = 11; i < 100; i++) p[i] = [i, 80, 80, 80, 80];
  const board = boardOf({ nodes: [{ id: 't', type: 'trigger', config: { when: 'anytime' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 1, amount: { type: 'usd', value: 500 }, stopLossPct: 5 } }], edges: [{ from: 't', to: 'a' }] });
  const r = await runBacktest({ board, from: T0, to: T0 + 99 * H, main: e, cacheDir: dir, loader: loaderFrom({ BTC: series(p) }) });
  assert.equal(r.trades[0].exit, 80, 'gap: filled at the open');
  const b2 = boardOf({ nodes: [{ id: 't', type: 'trigger', config: { when: 'anytime' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 10, amount: { type: 'usd', value: 500 } } }], edges: [{ from: 't', to: 'a' }] });
  const q = flat(100, 100); q[5] = [5, 100, 100, 89, 99]; // a 11% wick down, back up
  const r2 = await runBacktest({ board: b2, from: T0, to: T0 + 99 * H, main: e, cacheDir: dir, loader: loaderFrom({ BTC: series(q) }) });
  assert.equal(r2.trades[0].reason, 'Liquidated');
  assert.equal(r2.summary.liquidations, 1);
});

test('follow his calls: posts replayed at their time + reaction delay, AI read once, his targets used, his close followed', async () => {
  const { e, dir } = mainEngine();
  const p = flat(240, 100);
  for (let i = 30; i < 60; i++) p[i] = [i, 100 + (i - 30), 101 + (i - 30), 100 + (i - 30), 101 + (i - 30)];
  for (let i = 60; i < 240; i++) p[i] = [i, 130, 130, 130, 130];
  const posts = [
    { id: 'p1', text: 'GM, nice weekend', at: T0 + 10 * H + 600000 },
    { id: 'p2', text: 'Long BTC here, target 120', at: T0 + 30 * H + 1200000 }, // 30:20
    { id: 'p3', text: 'Closing my BTC long', at: T0 + 70 * H }
  ];
  const reads = [];
  const cache = new Map();
  e.extract = async (item, cfg) => { if (cache.has(item.id)) return cache.get(item.id); reads.push(item.id); const v = { calls: cleanCalls({ calls: /Long BTC/.test(item.text) ? [{ asset: 'BTC', action: 'long', takeProfits: [140], confidence: 0.9 }] : /Closing/.test(item.text) ? [{ asset: 'BTC', action: 'close', closePct: 100, confidence: 0.9 }] : [] }, cfg) }; cache.set(item.id, v); return v; };
  const board = boardOf({ nodes: [{ id: 's', type: 'signal', config: { kind: 'x', handle: 'trader', mode: 'calls' } }, { id: 't', type: 'trigger', config: { when: 'anytime', mode: 'every' } }, { id: 'a', type: 'action', config: { kind: 'follow', amount: { type: 'usd', value: 1000 }, leverage: 3, stopLossPct: 10 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  const r = await runBacktest({ board, from: T0, to: T0 + 200 * H, main: e, cacheDir: dir, latencySeconds: 60, loader: loaderFrom({ BTC: series(p) }), postsLoader: async () => ({ items: posts, notes: [], cost: 0.015, fetched: 3 }) });
  assert.deepEqual(reads.sort(), ['p1', 'p2', 'p3'], 'each post read by the AI once (the replay answers from the cache)');
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.equal(t.openedAt, T0 + 30 * H + 1260000, 'post time + 60 s');
  assert.equal(t.entry, 100, 'price known at 30:21 = the open of the 30:00 candle (the previous close), never a later price');
  assert.equal(t.reason, 'He closed (Close BTC)');
  assert.equal(t.exit, 130);
  assert.match(t.post.text, /Long BTC here/);
  assert.equal(r.summary.postsRead, 3);
  assert.equal(r.summary.calls, 2);
  assert.ok(r.notes.some((n) => /3 newly read \(≈ \$0\.0[12] of X/.test(n)), r.notes.join(" / "));
});

test('a weekly schedule (DCA) replays every Monday; notifications are not sent; options are skipped with a note', async () => {
  const { e, dir } = mainEngine();
  const days = 28;
  const p = Array.from({ length: days * 24 }, (_, i) => [i, 100 + i / 24, 100 + i / 24, 100 + i / 24, 100 + i / 24]);
  let sent = 0;
  const realFetch = global.fetch;
  global.fetch = async () => { sent++; return new Response('{}'); };
  try {
    const board = boardOf({ nodes: [
      { id: 't', type: 'trigger', config: { when: 'schedule', schedule: { freq: 'weekly', weekday: 1, time: '09:00' } } },
      { id: 'a', type: 'action', config: { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'usd', value: 100 } } },
      { id: 'n', type: 'action', config: { kind: 'notify', url: 'https://hooks.example/x', message: 'bought' } },
      { id: 'o', type: 'action', config: { kind: 'option', asset: 'SPY', right: 'call', amount: { type: 'usd', value: 500 } } }
    ], edges: [{ from: 't', to: 'a' }, { from: 't', to: 'n' }, { from: 't', to: 'o' }] });
    const r = await runBacktest({ board, from: T0, to: T0 + days * 864e5, main: e, cacheDir: dir, loader: loaderFrom({ ETH: series(p) }) });
    const mondays = Array.from({ length: days }, (_, d) => new Date(T0 + d * 864e5)).filter((d) => d.getDay() === 1).length;
    assert.ok(Math.abs(r.trades.length - mondays) <= 1, `${r.trades.length} buys for ${mondays} Mondays`);
    assert.ok(r.trades.every((t) => t.margin === 100 && t.leverage === 1));
    assert.equal(sent, 0, 'no notification left the computer');
    assert.ok(r.notes.some((n) => /Option actions are skipped/.test(n)));
    assert.ok(r.skipped.some((s) => /Options cannot be backtested/.test(s.text)));
  } finally { global.fetch = realFetch; }
});

test('prediction-market odds signal replays the odds history', async () => {
  const { e, dir } = mainEngine();
  const board = boardOf({ nodes: [{ id: 's', type: 'signal', config: { kind: 'odds', venue: 'polymarket', marketId: '1', question: 'Fed cut?', outcome: 'Yes', op: 'crosses_above', pct: 60 } }, { id: 't', type: 'trigger', config: { when: 'anytime' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 100 } } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  const odds = [{ t: T0, p: 0.4 }, { t: T0 + 20 * H, p: 0.55 }, { t: T0 + 40 * H, p: 0.65 }, { t: T0 + 60 * H, p: 0.7 }];
  const r = await runBacktest({ board, from: T0, to: T0 + 80 * H, main: e, cacheDir: dir, loader: loaderFrom({ BTC: series(flat(80, 100)) }), oddsLoader: async () => odds });
  assert.equal(r.trades.length, 1);
  assert.equal(r.trades[0].openedAt, T0 + 40 * H, 'bought when the chance crossed 60%');
});

test('no trade → neutral verdict; live accounts are simulated on paper; limits on the period', async () => {
  const { e, dir } = mainEngine();
  const board = boardOf({ nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'above', value: 1e9 } }, { id: 't', type: 'trigger', config: {} }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 100 }, accountId: 'acc_live' } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  const r = await runBacktest({ board, from: T0, to: T0 + 48 * H, main: e, cacheDir: dir, loader: loaderFrom({ BTC: series(flat(48, 100)) }) });
  assert.equal(r.summary.verdict.tone, 'neutral');
  assert.ok(r.notes.some((n) => /simulated on paper/.test(n)));
  await assert.rejects(runBacktest({ board, from: T0, to: T0 + 60000, main: e, cacheDir: dir }), /at least an hour/);
  assert.equal(baseTimeframe(864e5), '1m'); assert.equal(baseTimeframe(7 * 864e5), '5m'); assert.equal(baseTimeframe(30 * 864e5), '15m'); assert.equal(baseTimeframe(90 * 864e5), '1h');
});

test('historical market: candles never include the future, aggregation to a larger timeframe', async () => {
  const m = new HistoricalMarket({ from: T0, to: T0 + 10 * H, baseTf: '1h', loader: loaderFrom({ BTC: series([[0, 1, 2, 0.5, 1.5], [1, 1.5, 3, 1, 2], [2, 2, 4, 1.8, 3], [3, 3, 3, 3, 3]]) }) });
  m.now = T0 + 2 * H + 1800000; // inside the third candle
  const c = await m.candles('BTC', { timeframe: '1h', limit: 10 });
  assert.equal(c.length, 3);
  assert.equal(c.at(-1).c, 2, 'the forming candle shows the price known now, not its future close');
  assert.equal((await m.price('BTC')).price, 2);
  const c2 = await m.candles('BTC', { timeframe: '4h', limit: 10 });
  assert.equal(c2.length, 1);
  m.now = T0 + 3 * H;
  assert.deepEqual(m.bar('BTC'), { t: T0 + 2 * H, o: 2, h: 4, l: 1.8, c: 3, v: 1 });
  assert.equal(m.bar('BTC', T0 + 2 * H + 1), null, 'no high/low from before the position was opened');
});

test('post cache: only the minutes not read yet are fetched again', async () => {
  const { gaps } = await import('../server/backtest/history.js');
  assert.deepEqual(gaps([], 0, 100000), [[0, 100000]]);
  assert.deepEqual(gaps([[0, 90000]], 0, 100000), [[90000, 100000]], 'a later end: only the end');
  assert.deepEqual(gaps([[50000, 100000]], 0, 100000), [[0, 50000]], 'an earlier start: only the start');
  assert.deepEqual(gaps([[0, 100000]], 10000, 90000), [], 'inside: nothing');
  assert.deepEqual(gaps([[20000, 40000], [60000, 80000]], 0, 100000), [[0, 20000], [40000, 60000], [80000, 100000]]);
});

test('what-if backtest: settings changed on a copy, the board itself untouched', async () => {
  const { createApp } = await import('../server/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-bt-api-'));
  process.env.TB_TEST_HISTORY = '1';
  const tb = createApp({ dataDir: dir, startEngine: false });
  delete process.env.TB_TEST_HISTORY;
  const srv = tb.app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  const B = `http://127.0.0.1:${srv.address().port}`;
  const j = async (m, p, b) => (await fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json();
  try {
    const b = await j('POST', '/api/boards', {});
    await j('PUT', `/api/boards/${b.id}/graph`, { nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'below', value: 70000 } }, { id: 't', type: 'trigger', config: { when: 'anytime' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 5, amount: { type: 'usd', value: 100 }, stopLossPct: 5 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
    const job = await j('POST', `/api/boards/${b.id}/backtest`, { days: 3, changes: [{ id: 'a', config: { leverage: 10 } }] });
    let st;
    for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); st = await j('GET', '/api/backtest-jobs/' + job.id); if (st.status !== 'running') break; }
    assert.equal(st.status, 'done', st.error);
    const r = await j('GET', '/api/backtests/' + st.resultId);
    assert.equal(r.params.label, '10×');
    assert.ok(r.trades.length > 0 && r.trades.every((t) => t.leverage === 10));
    const after = await j('GET', '/api/boards/' + b.id);
    assert.equal(after.nodes.find((n) => n.id === 'a').config.leverage, 5, 'the board keeps its leverage');
    const bad = await fetch(`${B}/api/boards/${b.id}/backtest`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ days: 3, changes: [{ id: 'nope', config: {} }] }) });
    assert.equal(bad.status, 400);
  } finally { srv.close(); tb.shutdown(); }
});

test('per trade as % of the cash: the first trade uses that share of the starting capital, later ones compound', async () => {
  const { e, dir } = mainEngine();
  // three long calls in a row on a rising then falling price; each is closed by "his" close before the next
  const p = flat(240, 100);
  for (let i = 20; i < 60; i++) p[i] = [i, 100 + (i - 20) * 0.5, 100 + (i - 20) * 0.5, 100 + (i - 20) * 0.5, 100 + (i - 20) * 0.5]; // 100 → 120
  for (let i = 60; i < 240; i++) p[i] = [i, 120, 120, 120, 120];
  const H = 36e5;
  const posts = [
    { id: 'p1', text: 'Long BTC', at: T0 + 10 * H },
    { id: 'p2', text: 'Closing BTC', at: T0 + 60 * H },
    { id: 'p3', text: 'Long BTC again', at: T0 + 80 * H },
    { id: 'p4', text: 'Closing BTC', at: T0 + 100 * H }
  ];
  e.extract = async (item, cfg) => ({ calls: cleanCalls({ calls: /Long BTC/.test(item.text) ? [{ asset: 'BTC', action: 'long', confidence: 0.9 }] : [{ asset: 'BTC', action: 'close', closePct: 100, confidence: 0.9 }] }, cfg) });
  const board = boardOf({ nodes: [{ id: 's', type: 'signal', config: { kind: 'x', handle: 'trader', mode: 'calls' } }, { id: 't', type: 'trigger', config: { when: 'anytime', mode: 'every' } }, { id: 'a', type: 'action', config: { kind: 'follow', amount: { type: 'pct', value: 10 }, leverage: 2, stopLossPct: 50 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  const r = await runBacktest({ board, from: T0, to: T0 + 200 * H, main: e, cacheDir: dir, startBalance: 20000, latencySeconds: 0, loader: loaderFrom({ BTC: series(p) }), postsLoader: async () => ({ items: posts, notes: [], cost: 0, fetched: 0 }) });
  assert.equal(r.trades.length, 2);
  assert.equal(r.trades[0].margin, 2000, '10% of $20,000');
  // the first trade won: the cash grew, so the second trade is 10% of a bigger balance
  assert.ok(r.trades[0].pnl > 0);
  const cashAfterFirst = 20000 + r.trades[0].pnl;
  assert.ok(Math.abs(r.trades[1].margin - Math.floor(cashAfterFirst * 0.1 * 100) / 100) < 0.02, `${r.trades[1].margin} ≈ 10% of ${cashAfterFirst}`);
  assert.equal(r.summary.avgMargin, Math.round(((r.trades[0].margin + r.trades[1].margin) / 2) * 100) / 100);
  assert.deepEqual(r.params.perTrade, { type: 'pct', value: 10, fromBoard: true }, 'the board’s own sizing is shown with the result');
});

test('backtest API: starting capital and per trade (% or $) apply to a copy; the board keeps its $100', async () => {
  const { createApp } = await import('../server/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-bt-api-'));
  process.env.TB_TEST_HISTORY = '1';
  const tb = createApp({ dataDir: dir, startEngine: false });
  delete process.env.TB_TEST_HISTORY;
  const srv = tb.app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  const B = `http://127.0.0.1:${srv.address().port}`;
  const j = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json() }; };
  const run = async (b, body) => { const job = (await j('POST', `/api/boards/${b.id}/backtest`, body)).body; let st; for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); st = (await j('GET', '/api/backtest-jobs/' + job.id)).body; if (st.status !== 'running') break; } assert.equal(st.status, 'done', st.error); return (await j('GET', '/api/backtests/' + st.resultId)).body; };
  try {
    const b = (await j('POST', '/api/boards', {})).body;
    await j('PUT', `/api/boards/${b.id}/graph`, { nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'below', value: 70000 } }, { id: 't', type: 'trigger', config: { when: 'anytime' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 10, amount: { type: 'usd', value: 100 }, stopLossPct: 5 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
    const pct = await run(b, { days: 3, startBalance: 10000, perTrade: { type: 'pct', value: 25 } });
    assert.equal(pct.trades[0].margin, 2500, '25% of $10,000');
    assert.equal(pct.params.label, '');
    assert.deepEqual(pct.params.perTrade, { type: 'pct', value: 25 });
    const usd = await run(b, { days: 3, startBalance: 50000, perTrade: { type: 'usd', value: 1500 } });
    assert.equal(usd.trades[0].margin, 1500);
    assert.equal(usd.params.startBalance, 50000);
    const same = await run(b, { days: 3, startBalance: 10000 });
    assert.equal(same.trades[0].margin, 100, 'without a per-trade setting: the board’s own amount');
    assert.equal(same.params.perTrade.fromBoard, true);
    const after = (await j('GET', '/api/boards/' + b.id)).body;
    assert.deepEqual(after.nodes.find((n) => n.id === 'a').config.amount, { type: 'usd', value: 100 }, 'the board itself keeps $100');
    assert.equal((await j('POST', `/api/boards/${b.id}/backtest`, { days: 3, perTrade: { type: 'pct', value: 150 } })).status, 400);
    assert.equal((await j('POST', `/api/boards/${b.id}/backtest`, { days: 3, perTrade: { type: 'usd', value: 0 } })).status, 400);
  } finally { srv.close(); tb.shutdown(); }
});

test('re-run without re-reading: the AI readings survive a restart; offline uses only the saved posts, makes no X request, and says which days are missing', async () => {
  const { postHistory } = await import('../server/backtest/history.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-reads-'));
  const readsFile = path.join(dir, 'cache', 'ai-reads.json');
  // a fake OpenAI-compatible provider that counts the AI calls
  let aiCalls = 0;
  const fetchImpl = async (url) => { if (String(url).includes('/chat/completions')) { aiCalls++; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ calls: [{ asset: 'BTC', action: 'long', confidence: 0.9 }], reason: 'long' }) } }] })); } return new Response('{}'); };
  const mk = () => { const store = new Store(dir); if (!store.data.providers.length) { store.data.providers.push({ id: 'ai1', name: 'Test', type: 'openai', model: 'm1', config: {}, secrets: new SecretBox(dir).seal({ apiKey: 'k' }) }); store.data.settings.defaultProviderId = 'ai1'; } return new Engine({ store, box: new SecretBox(dir), market: {}, fetchImpl, readsFile }); };
  const item = { id: 'x1', text: 'Long BTC here', at: T0 };
  const cfg = { mode: 'calls', assets: ['BTC'] };
  const e1 = mk();
  assert.equal(e1.readingKnown(item, cfg), false);
  await e1.extract(item, cfg);
  assert.equal(aiCalls, 1);
  e1.saveReads();
  e1.store.flush();
  const e2 = mk(); // after a restart
  assert.equal(e2.readingKnown(item, cfg), true, 'the reading came back from disk');
  const v = await e2.extract(item, cfg);
  assert.equal(aiCalls, 1, 'not read again');
  assert.equal(v.calls[0].action, 'long');
  // another reading model: read again
  e2.store.data.providers[0].model = 'm2';
  assert.equal(e2.readingKnown(item, cfg), false, 'switching models reads the posts again');

  // posts saved for 10 days; an offline run over 12 days: no request, a note about the 2 missing days
  const cacheDir = path.join(dir, 'history');
  fs.mkdirSync(cacheDir, { recursive: true });
  const D = 864e5;
  fs.writeFileSync(path.join(cacheDir, 'x-xapi-trader.json'), JSON.stringify({ posts: { x1: { id: 'x1', text: 'Long BTC', at: T0 + 2 * D, author: '@trader' }, x2: { id: 'x2', text: 'Close', at: T0 + 5 * D, author: '@trader' } }, ranges: [[T0, T0 + 10 * D]] }));
  let xCalls = 0;
  const noNet = async () => { xCalls++; throw new Error('no network in this test'); };
  const r = await postHistory({ kind: 'x', handle: 'trader', mode: 'calls' }, T0, T0 + 12 * D, { fetchImpl: noNet, x: {}, cacheDir, offline: true });
  assert.equal(xCalls, 0, 'no X request');
  assert.deepEqual(r.items.map((x) => x.id), ['x1', 'x2']);
  assert.ok(r.notes.some((n) => /only the posts already downloaded.*2 day\(s\).*missing/.test(n)), r.notes.join(' / '));
  assert.equal(r.cost, 0);
  // online, the same request would need a key
  await assert.rejects(postHistory({ kind: 'x', handle: 'trader', mode: 'calls' }, T0, T0 + 12 * D, { fetchImpl: noNet, x: {}, cacheDir }), /needs an X API bearer token/);
});

test('candles are kept on disk: the same request is not downloaded twice', async () => {
  const { diskCandles } = await import('../server/backtest/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-candles-'));
  let calls = 0;
  const loader = async (a, from, to, tf) => { calls++; return { candles: [{ t: from, o: 1, h: 2, l: 0.5, c: 1.5 }], source: 'test', tf }; };
  const c = diskCandles(loader, dir);
  const a = { market: 'crypto', symbol: 'BTC' };
  const r1 = await c(a, T0, T0 + 36e5, '1h', {});
  const r2 = await diskCandles(loader, dir)(a, T0, T0 + 36e5, '1h', {}); // another run, after a restart
  assert.equal(calls, 1);
  assert.deepEqual(r2, r1);
  await c(a, T0, T0 + 72e5, '1h', {});
  assert.equal(calls, 2, 'another period is downloaded');
});
