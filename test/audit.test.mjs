import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Audit, trace, withTrace, redact, redactUrl, toCsv } from '../server/audit.js';
import { Store, SecretBox } from '../server/store.js';
import { Engine } from '../server/engine.js';
import { applyGraph, newBoard } from '../server/board.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tb-audit-'));
class FakeMarket { constructor(p) { this.p = p; } async price(a) { return { price: this.p[a.symbol ?? a] }; } async candles() { return []; } }

test('redaction: secret fields, URL parameters and long texts never reach the trail', () => {
  const r = redact({ apiKey: 'AKIA123', secret: 's', passphrase: 'p', authorization: 'Bearer x', xBearerToken: 't', instagramSessionId: 'c', nested: { password: 'pw', ok: 'fine' }, url: 'https://api.example.com/x?api_key=SECRET&q=btc', liveTrading: true, text: 'a'.repeat(5000) });
  assert.equal(r.apiKey, '••••'); assert.equal(r.secret, '••••'); assert.equal(r.passphrase, '••••'); assert.equal(r.authorization, '••••'); assert.equal(r.xBearerToken, '••••'); assert.equal(r.instagramSessionId, '••••'); assert.equal(r.nested.password, '••••');
  assert.equal(r.nested.ok, 'fine');
  assert.equal(r.liveTrading, true, 'booleans are kept (they are not secrets)');
  assert.match(r.url, /api_key=%E2%80%A2/); assert.doesNotMatch(r.url, /SECRET/);
  assert.match(r.text, /more characters\)$/);
  assert.equal(redactUrl('https://u:p@h.com/a?token=1&x=2'), 'https://%E2%80%A2%E2%80%A2%E2%80%A2%E2%80%A2@h.com/a?token=%E2%80%A2%E2%80%A2%E2%80%A2%E2%80%A2&x=2');
});

test('store: one file per day, newest first, filters, older pages, pruning, CSV', () => {
  const dir = tmp();
  let t = Date.parse('2026-11-20T10:00:00');
  const a = new Audit({ dir, now: () => t });
  a.record({ type: 'check', level: 'debug', boardId: 'b1', nodeId: 's', title: 'nothing new' });
  t += 60000; a.record({ type: 'decision', level: 'event', boardId: 'b1', nodeId: 'a', title: 'Order: Long BTC', data: { apiKey: 'K' } });
  t = Date.parse('2026-11-21T09:00:00'); a.record({ type: 'ai', level: 'info', boardId: 'b2', title: 'AI found 1 trade call', run: 'r1' });
  a.flush();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-11-20.jsonl', '2026-11-21.jsonl']);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '2026-11-20.jsonl'), 'utf8'), /"K"/, 'no secret on disk');
  const all = a.query({ level: 'debug' });
  assert.deepEqual(all.map((e) => e.title), ['AI found 1 trade call', 'Order: Long BTC', 'nothing new'], 'newest first, across days');
  assert.deepEqual(a.query({ level: 'event' }).map((e) => e.title), ['Order: Long BTC'], 'minimum level');
  assert.equal(a.query({ level: 'debug', boardId: 'b1' }).length, 2);
  assert.equal(a.query({ level: 'debug', nodeId: 's' }).length, 1);
  assert.equal(a.query({ level: 'debug', run: 'r1' }).length, 1);
  assert.equal(a.query({ level: 'debug', types: ['ai', 'check'] }).length, 2);
  assert.equal(a.query({ level: 'debug', q: 'long btc' }).length, 1);
  assert.deepEqual(a.query({ level: 'debug', before: all[0].at }).map((e) => e.title), ['Order: Long BTC', 'nothing new'], 'older page');
  const csv = toCsv(a.query({ level: 'debug' }));
  assert.match(csv.split('\n')[0], /^time,level,type,board,block,run,title,text,ms,data$/);
  assert.equal(csv.trim().split('\n').length, 4);
  const old = path.join(dir, '2020-01-01.jsonl'); fs.writeFileSync(old, '{}\n');
  a.days = 36500;
  a.prune();
  assert.ok(fs.existsSync(path.join(dir, '2026-11-20.jsonl.gz')) && !fs.existsSync(path.join(dir, '2026-11-20.jsonl')), 'finished days are compressed');
  assert.deepEqual(a.query({ level: 'debug' }).map((e) => e.title), ['AI found 1 trade call', 'Order: Long BTC', 'nothing new'], 'and still read');
  t = Date.parse('2026-11-20T23:59:00'); a.record({ type: 'check', level: 'debug', title: 'late line' }); a.flush();
  assert.equal(a.query({ level: 'debug', q: 'late line' }).length, 1, 'a line written after compression is read too');
  a.days = 30;
  a.prune();
  assert.ok(!fs.existsSync(old) && !fs.existsSync(old + '.gz'), 'files older than the kept days are deleted');
});

test('context: board, run and block follow the work through awaits; another audit can take over (backtests); silent', async () => {
  const main = new Audit().makeDefault();
  const other = new Audit();
  await withTrace({ boardId: 'b', run: 'r' }, async () => {
    await new Promise((r) => setTimeout(r, 5));
    await withTrace({ nodeId: 'n' }, async () => { await null; trace({ type: 'check', title: 'x' }); });
    trace({ type: 'run', title: 'y' });
  });
  const [y, x] = main.all().slice(-2).reverse();
  assert.equal(x.boardId, 'b'); assert.equal(x.run, 'r'); assert.equal(x.nodeId, 'n');
  assert.equal(y.nodeId, undefined);
  await withTrace({ audit: other, source: 'backtest' }, async () => trace({ type: 'ai', title: 'z' }));
  assert.equal(other.all()[0].source, 'backtest');
  assert.ok(!main.all().some((e) => e.title === 'z'));
  await withTrace({ silent: true }, async () => trace({ type: 'ai', title: 'hidden' }));
  assert.ok(!main.all().some((e) => e.title === 'hidden'));
});

test('engine: a run records the check (with the post the AI read), the AI answer, the trigger decision, the broker order and the outcome', async () => {
  const dir = tmp();
  const audit = new Audit({ dir: path.join(dir, 'audit') }).makeDefault();
  const store = new Store(dir);
  const calls = [];
  // a fake OpenAI-compatible provider: the engine's real AI path, prompt and answer
  const fetchImpl = async (url, opts) => {
    calls.push(String(url));
    if (String(url).includes('/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ calls: [{ asset: 'BTC', action: 'long', stopLoss: 58000, takeProfits: [66000], confidence: 0.9, quote: 'Long BTC here' }], reason: 'explicit long' }) } }], usage: { prompt_tokens: 812, completion_tokens: 64 } }));
    return new Response('{}');
  };
  store.data.providers.push({ id: 'ai1', name: 'Test AI', type: 'openai', model: 'gpt-test', config: {}, secrets: new SecretBox(dir).seal({ apiKey: 'sk-secret-value' }) });
  store.data.settings.defaultProviderId = 'ai1';
  const engine = new Engine({ store, box: new SecretBox(dir), market: new FakeMarket({ BTC: 60000 }), fetchImpl });
  const b = newBoard('trail'); b.status = 'on'; store.data.boards.push(b);
  applyGraph(b, { nodes: [{ id: 's', type: 'signal', config: { kind: 'webhook', mode: 'calls' } }, { id: 't', type: 'trigger', config: { when: 'anytime', mode: 'every' } }, { id: 'a', type: 'action', config: { kind: 'follow', amount: { type: 'usd', value: 100 }, leverage: 5 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  await engine.tick(); // nothing yet
  b.nodes[0].state.inbox = [{ id: 'h1', text: 'Long BTC here, stop 58k, target 66k', at: Date.now(), author: 'webhook' }];
  await engine.tick();
  audit.flush();
  const ev = audit.query({ level: 'debug', boardId: b.id });
  const one = (type, pred = () => true) => ev.find((e) => e.type === type && pred(e));
  const ai = one('ai');
  assert.ok(ai, 'the AI read is recorded');
  assert.equal(ai.data.model, 'gpt-test');
  assert.deepEqual(ai.data.usage, { in: 812, out: 64 });
  assert.match(ai.data.post.text, /Long BTC here/);
  assert.match(ai.data.answer, /explicit long/);
  assert.equal(ai.nodeId, 's');
  const check = one('check', (e) => e.level === 'event');
  assert.match(check.title, /1 trade call/);
  assert.equal(check.data.items[0].match, true);
  const trig = one('trigger', (e) => e.level === 'event');
  assert.equal(trig.text, 'A new trade call arrived');
  const quiet = one('trigger', (e) => e.level === 'debug');
  assert.match(quiet.text, /not true/, 'and why it did not act the first time');
  const order = one('broker', (e) => e.data.call === 'open');
  assert.equal(order.nodeId, 'a');
  assert.equal(order.data.request.asset, 'BTC'); assert.equal(order.data.request.leverage, 5); assert.equal(order.data.request.usd, 100);
  assert.ok(order.data.response.qty > 0);
  assert.ok(one('decision', (e) => e.data.play === 'order'), 'the outcome');
  const run = one('run', (e) => e.level === 'info');
  assert.ok(run.run && ev.filter((e) => e.run === run.run).length >= 4, 'everything of that check cycle shares its run id');
  const raw = fs.readdirSync(path.join(dir, 'audit')).map((f) => fs.readFileSync(path.join(dir, 'audit', f), 'utf8')).join('');
  assert.doesNotMatch(raw, /sk-secret-value/, 'the AI key never reaches the trail');
});

test('broker proxy keeps private methods working (ccxt adapter) and records a refusal', async () => {
  const { CcxtBroker } = await import('../server/brokers/index.js');
  const { tracedBroker } = await import('../server/engine.js');
  const audit = new Audit().makeDefault();
  const ex = { id: 'blofin', has: { setLeverage: true }, options: {}, markets: { 'BTC/USDT:USDT': { symbol: 'BTC/USDT:USDT', base: 'BTC', quote: 'USDT', contractSize: 0.001, swap: true, linear: true, contract: true, active: true } }, loadMarkets: async () => {}, market: (s) => ex.markets[s], amountToPrecision: (s, a) => String(a), priceToPrecision: (s, p) => String(p), setLeverage: async () => {}, setMarginMode: async () => {}, fetchTicker: async () => ({ last: 60000 }), createOrder: async () => { throw new Error('insufficient margin'); } };
  const inner = new CcxtBroker({ config: { exchange: 'blofin', defaultType: 'swap' }, secrets: {} }, { exchangeFactory: () => ex });
  const b = tracedBroker(inner, { id: 'acc1', name: 'BloFin', platform: 'ccxt' });
  assert.equal(b.live, inner.live, 'plain properties pass through');
  await withTrace({ boardId: 'bX', nodeId: 'a1' }, () => assert.rejects(b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', usd: 100, leverage: 5 }), /insufficient margin/));
  const refused = audit.all().find((e) => e.type === 'broker' && e.level === 'error');
  assert.ok(refused, 'the refused order is in the trail');
  assert.equal(refused.boardId, 'bX'); assert.equal(refused.nodeId, 'a1');
  assert.equal(refused.data.request.asset, 'BTC'); assert.equal(refused.data.request.leverage, 5);
  assert.match(refused.text, /insufficient margin/);
});

test('API: your changes are recorded with before/after; secrets saved in Settings are named, never written; filters and CSV export', async () => {
  const { createApp } = await import('../server/index.js');
  const dir = tmp();
  const tb = createApp({ dataDir: dir, startEngine: false });
  const srv = tb.app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  const B = `http://127.0.0.1:${srv.address().port}`;
  const j = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return r.headers.get('content-type')?.includes('json') ? r.json() : r.text(); };
  try {
    const b = await j('POST', '/api/boards', { name: 'Audit me' });
    await j('PUT', `/api/boards/${b.id}/graph`, { nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'above', value: 1 } }, { id: 't', type: 'trigger', config: {} }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 5, amount: { type: 'usd', value: 100 } } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
    await j('PATCH', `/api/boards/${b.id}/nodes/a`, { config: { leverage: 10 } });
    await j('PATCH', `/api/boards/${b.id}/nodes/a`, { x: 10, y: 20 }); // moving a block is not a change
    await j('PATCH', '/api/settings', { xBearerToken: 'AAAA-very-secret', maxLeverage: 15 });
    await j('PATCH', `/api/boards/${b.id}`, { name: 'Audit me 2' });
    tb.audit.flush();
    const { events } = await j('GET', `/api/audit?level=info&types=config`);
    const titles = events.map((e) => e.title);
    assert.ok(titles.includes('Board created'));
    const lev = events.find((e) => e.title.startsWith('Block changed'));
    assert.equal(lev.nodeId, 'a');
    assert.deepEqual(lev.data.changes.leverage, { from: 5, to: 10 });
    assert.match(lev.text, /leverage: 5 → 10/);
    assert.equal(lev.source, 'you');
    assert.equal(events.filter((e) => e.title.startsWith('Block changed')).length, 1, 'moving the block was not recorded');
    const set = events.find((e) => e.title === 'Settings changed');
    assert.deepEqual(set.data.changes.maxLeverage, { from: set.data.changes.maxLeverage.from, to: 15 });
    assert.deepEqual(set.data.newlySaved, ['xBearerToken']);
    assert.ok(titles.includes('Board renamed'));
    const files = fs.readdirSync(path.join(dir, 'audit')).map((f) => fs.readFileSync(path.join(dir, 'audit', f), 'utf8')).join('');
    assert.doesNotMatch(files, /very-secret/, 'the token itself is never written');
    const onlyBoard = await j('GET', `/api/audit?level=info&board=${b.id}&node=a`);
    assert.ok(onlyBoard.events.length >= 1 && onlyBoard.events.every((e) => e.nodeId === 'a'));
    const csv = await j('GET', `/api/audit/export?level=info&format=csv&board=${b.id}`);
    assert.match(csv, /^time,level,type,board,block,run,title,text,ms,data\n/);
    assert.match(csv, /Block changed/);
  } finally { srv.close(); tb.shutdown(); }
});

test('backtest: its own trail, in simulated time, kept with the result', async () => {
  const { runBacktest } = await import('../server/backtest/index.js');
  const main = new Audit().makeDefault();
  const dir = tmp();
  const store = new Store(dir);
  const e = new Engine({ store, box: new SecretBox(dir), market: {}, catalog: {} });
  e.xSource = () => ({});
  const T0 = Date.UTC(2026, 9, 1), H = 36e5;
  const candles = Array.from({ length: 72 }, (_, i) => ({ t: T0 + i * H, o: 100, h: 101, l: 99, c: i > 30 ? 90 : 100 }));
  const board = newBoard('bt'); applyGraph(board, { nodes: [{ id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'below', value: 95 } }, { id: 't', type: 'trigger', config: { when: 'anytime' } }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 100 } } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  const before = main.all().length;
  const r = await runBacktest({ board, from: T0, to: T0 + 71 * H, main: e, cacheDir: dir, loader: async () => ({ candles, source: 'test', tf: '1h' }) });
  assert.ok(r.audit.length >= 4);
  const order = r.audit.find((x) => x.type === 'broker' && x.data.call === 'open');
  assert.ok(order, 'the paper order is in the backtest trail');
  assert.equal(order.at, T0 + 32 * H, 'at the simulated time it happened: when candle 31 (close 90) had closed, not before');
  assert.deepEqual(r.audit.filter((x) => x.source !== 'backtest').map((x) => x.type + ':' + x.title + ':' + x.source), []);
  assert.ok(r.audit.some((x) => x.type === 'trigger' && x.level === 'event'));
  assert.ok(!r.audit.some((x) => x.level === 'debug'), 'only what matters (no routine checks) is kept');
  assert.equal(main.all().length, before, 'nothing of the backtest leaks into the live trail');
});

test('a failing source: one error, quieter repeats, then "working again" as a decision', async () => {
  const audit = new Audit().makeDefault();
  const dir = tmp();
  const store = new Store(dir);
  let up = false;
  const engine = new Engine({ store, box: new SecretBox(dir), market: new FakeMarket({ BTC: 60000 }), fetchImpl: async () => { if (!up) throw new Error('connection timed out (UND_ERR_CONNECT_TIMEOUT), also after a retry'); return new Response('<rss><channel></channel></rss>'); } });
  const b = newBoard('net'); b.status = 'on'; store.data.boards.push(b);
  applyGraph(b, { nodes: [{ id: 's', type: 'signal', config: { kind: 'rss', url: 'https://example.com/feed', statement: 'x' } }, { id: 't', type: 'trigger', config: {} }, { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'buy', amount: { type: 'usd', value: 10 } } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  for (let i = 0; i < 4; i++) { b.nodes[0].state.nextCheck = 0; await engine.tick(); }
  await engine.tick(); // not due yet: skipped, must not clear the failure
  up = true; b.nodes[0].state.nextCheck = 0; await engine.tick();
  const checks = audit.all().filter((e) => e.type === 'check');
  assert.deepEqual(checks.map((e) => e.level).slice(0, 5), ['warn', 'info', 'error', 'info', 'event']);
  assert.match(checks[0].title, /network hiccup, will retry/);
  assert.match(checks[2].title, /network down: 3 checks in a row/);
  assert.match(checks[3].title, /still failing \(4 checks in a row\)/);
  assert.equal(store.data.plays.filter((p) => p.type === 'error').length, 1, 'Plays shows one error, when it repeats, not each hiccup');
  const back = checks.find((e) => /working again/.test(e.title));
  assert.ok(back, 'recovery recorded');
  assert.match(back.text, /after 4 failed checks/);
  assert.ok(audit.query({ level: 'event' }).some((e) => /working again/.test(e.title)), 'visible in the Decisions view');
});

test('start after a stop that did not close: recorded with how long nothing was checked; a clean stop is recorded too', async () => {
  const { createApp } = await import('../server/index.js');
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'audit'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'audit', '.alive'), String(Date.now() - 12 * 60000));
  const tb = createApp({ dataDir: dir, startEngine: true });
  tb.engine.stop();
  const ev = tb.audit.all();
  const gap = ev.find((e) => e.title === 'Tradeboard had stopped without closing');
  assert.ok(gap); assert.equal(gap.level, 'warn'); assert.equal(gap.data.downMinutes, 12);
  assert.ok(ev.some((e) => e.title === 'Tradeboard started' && e.level === 'event'));
  tb.shutdown();
  assert.ok(!fs.existsSync(path.join(dir, 'audit', '.alive')), 'a clean stop removes the heartbeat');
  assert.ok(tb.audit.all().some((e) => e.title === 'Tradeboard stopped' && e.level === 'event'));
});

test('network: one retry on a fresh connection after a connection failure; answers are never retried; readable errors', async () => {
  const { resilientFetch } = await import('../server/net.js');
  let n = 0;
  const flaky = async () => { n++; if (n === 1) { const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }); throw e; } return new Response('ok'); };
  const r = await resilientFetch(flaky, { pauseMs: 1 })('https://x.example/');
  assert.equal(await r.text(), 'ok'); assert.equal(n, 2);
  let m = 0;
  const down = async () => { m++; const e = new TypeError('fetch failed'); e.cause = Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }); throw e; };
  await assert.rejects(resilientFetch(down, { pauseMs: 1 })('https://x.example/'), /host not found \(DNS\) \(ENOTFOUND\), also after a retry/);
  assert.equal(m, 2);
  let k = 0;
  const err500 = async () => { k++; return new Response('no', { status: 500 }); };
  assert.equal((await resilientFetch(err500, { pauseMs: 1 })('https://x.example/')).status, 500);
  assert.equal(k, 1, 'an answer is never retried (an order must not be sent twice)');
});

test('check interval: 5 min by default, the app default and each signal can change it, and changing it keeps the posts already seen', async () => {
  const { checkEvery } = await import('../server/intervals.js');
  const { normalizeNode } = await import('../server/board.js');
  const { defaultLatency } = await import('../server/backtest/index.js');
  assert.equal(checkEvery({ kind: 'x' }, {}), 300);
  assert.equal(checkEvery({ kind: 'x' }, { checkEverySeconds: 900 }), 900);
  assert.equal(checkEvery({ kind: 'x', everySeconds: 60 }, { checkEverySeconds: 900 }), 60);
  assert.equal(checkEvery({ kind: 'price' }, {}), null, 'prices are checked at every tick');
  const old = normalizeNode({ id: 's', type: 'signal', config: { kind: 'x', handle: 'a', mode: 'calls', everySeconds: 30 } });
  old.state = { seen: ['x1', 'x2'], primed: true, sinceId: '2', nextCheck: Date.now() + 99999 };
  const paced = normalizeNode({ id: 's', type: 'signal', config: { everySeconds: 300 } }, old);
  assert.deepEqual(paced.state.seen, ['x1', 'x2']); assert.equal(paced.state.sinceId, '2'); assert.equal(paced.state.primed, true);
  assert.equal(paced.state.nextCheck, 0, 'the new pace starts now');
  const other = normalizeNode({ id: 's', type: 'signal', config: { handle: 'b' } }, paced);
  assert.equal(other.state.seen, undefined, 'another account starts fresh');
  const b = { nodes: [{ type: 'signal', config: { kind: 'x' } }] };
  assert.equal(defaultLatency(b, {}), 180, 'half of 5 min + 30 s');
  assert.equal(defaultLatency({ nodes: [{ type: 'signal', config: { kind: 'price' } }] }, {}), 60);
  // the engine waits the interval between two checks
  const dir = tmp();
  const store = new Store(dir);
  let calls = 0, t = Date.now();
  const engine = new Engine({ store, box: new SecretBox(dir), market: new FakeMarket({ BTC: 1 }), now: () => t, fetchImpl: async () => { calls++; return new Response('<rss><channel></channel></rss>'); } });
  const bd = newBoard('pace'); bd.status = 'on'; store.data.boards.push(bd);
  applyGraph(bd, { nodes: [{ id: 's', type: 'signal', config: { kind: 'rss', url: 'https://e.example/f', statement: 'x' } }, { id: 't', type: 'trigger', config: {} }, { id: 'a', type: 'action', config: { kind: 'notify', url: 'https://h.example' } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] });
  await engine.tick(); t += 60000; await engine.tick(); t += 239000; await engine.tick();
  assert.equal(calls, 1, 'not checked again before 5 min');
  t += 2000; await engine.tick();
  assert.equal(calls, 2, 'checked again after 5 min');
});
