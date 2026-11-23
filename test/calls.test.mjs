import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, SecretBox } from '../server/store.js';
import { Engine, entryReady } from '../server/engine.js';
import { applyGraph, newBoard, normalizeSignal } from '../server/board.js';
import { cleanCalls, sanitizeLevels, describeCall } from '../server/signals/calls.js';
import { parseTelegram, xItems } from '../server/signals/sources.js';

class FakeMarket {
  constructor(prices) { this.prices = prices; }
  async price(a) { const s = typeof a === 'string' ? a : a.symbol; if (this.prices[s] == null) throw new Error('no price ' + s); return { price: this.prices[s] }; }
  async candles() { return []; }
}

// A board "follow @trader's calls at 5x, $1000 per trade", with a fake feed and a fake call reader
function setup({ prices = { BTC: 60000, ETH: 2000, SOL: 140 }, follow = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-calls-'));
  const store = new Store(dir);
  const engine = new Engine({ store, box: new SecretBox(dir), market: new FakeMarket(prices), now: () => now });
  let now = Date.parse('2026-11-23T10:00:00Z');
  const feed = [{ id: 'old', text: 'GM, old post', at: now - 60000 }];
  const readings = new Map(); // post text -> calls
  engine.signalCtx = () => ({
    market: engine.market, now,
    fetch: async () => new Response(`<rss><channel>${feed.map((i) => `<item><guid>${i.id}</guid><title>${i.text}</title><pubDate>${new Date(i.at).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`),
    extract: async (item, cfg) => ({ calls: cleanCalls({ calls: readings.get(item.text) || [] }, cfg), reason: 'test' })
  });
  const board = newBoard('follow');
  store.data.boards.push(board);
  board.status = 'on';
  applyGraph(board, {
    nodes: [
      { id: 's', type: 'signal', config: { kind: 'rss', url: 'https://example.com/feed', mode: 'calls' } },
      { id: 't', type: 'trigger', config: { mode: 'every' } },
      { id: 'a', type: 'action', config: { kind: 'follow', amount: { type: 'usd', value: 1000 }, leverage: 5, stopLossPct: 5, ...follow } }
    ],
    edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }]
  });
  const sig = board.nodes.find((n) => n.id === 's');
  const post = async (text, calls) => {
    now += 60000;
    feed.unshift({ id: 'p' + feed.length, text, at: now - 1000 });
    readings.set(text, calls);
    sig.state.nextCheck = 0;
    await engine.tick();
  };
  return { engine, store, board, post, market: engine.market, plays: () => store.data.plays.map((p) => `${p.type}: ${p.text}`), advance: (ms) => (now += ms) };
}
const open = (store) => store.data.positions.filter((p) => p.status === 'open');

test('first check learns the old posts, then a new "long BTC" post opens a 5x long with HIS stop and targets', async () => {
  const { engine, store, post } = setup();
  await engine.tick();
  assert.equal(store.data.positions.length, 0, 'old posts never trade');
  await post('Long $BTC here, SL 58.5k, TP 63k / 66k', [{ asset: 'BTC', action: 'long', stopLoss: 58500, takeProfits: [63000, 66000], confidence: 0.95 }]);
  const [p] = open(store);
  assert.equal(p.side, 'long');
  assert.equal(p.leverage, 5);
  assert.equal(p.margin, 1000);
  assert.equal(p.stopLossPrice, 58500);
  assert.deepEqual(p.tpSteps.map((s) => [s.price, s.sizePct]), [[63000, 50], [66000, 100]]);
  assert.match(store.data.plays.find((x) => x.type === 'call').text, /Long BTC · stop 58,500 · targets 63,000 \/ 66,000/);
});

test('no stop in the post → the fallback stop; a stop beyond liquidation at 5x is replaced', async () => {
  const { store, post, engine } = setup();
  await engine.tick();
  await post('Longing ETH now', [{ asset: 'ETH', action: 'long', confidence: 0.9 }]);
  assert.equal(open(store)[0].stopLossPrice, 1900, '−5% of 2000');
  await post('Long SOL, stop 100', [{ asset: 'SOL', action: 'long', stopLoss: 100, confidence: 0.9 }]);
  const sol = open(store).find((p) => p.asset.symbol === 'SOL');
  assert.equal(sol.stopLossPrice, 133, '28% away is past 1/5 = 20%: −5% used instead');
  assert.match(store.data.plays.find((x) => x.type === 'order' && /SOL/.test(x.text)).text, /beyond liquidation/);
});

test('he closes → position closed; a partial close closes that share', async () => {
  const { store, post, engine, market } = setup();
  await engine.tick();
  await post('Long BTC', [{ asset: 'BTC', action: 'long', confidence: 0.9 }]);
  market.prices.BTC = 61000;
  await post('Taking half off BTC', [{ asset: 'BTC', action: 'close', closePct: 50, confidence: 0.9 }]);
  const p = store.data.positions[0];
  assert.ok(Math.abs(p.qty - p.initialQty / 2) < 1e-9);
  await post('Out of BTC, booked', [{ asset: 'BTC', action: 'close', closePct: 100, confidence: 0.9 }]);
  assert.equal(p.status, 'closed');
  assert.ok(p.pnl > 0);
});

test('"move stop to 60.5k" and "stop to entry" move the stop of the open position', async () => {
  const { store, post, engine, market } = setup();
  await engine.tick();
  await post('Long BTC', [{ asset: 'BTC', action: 'long', confidence: 0.9 }]);
  market.prices.BTC = 62000;
  await post('Moving my BTC stop to 60.5k', [{ asset: 'BTC', action: 'update', stopLoss: 60500, confidence: 0.9 }]);
  const p = open(store)[0];
  assert.equal(p.stopLossPrice, 60500);
  await post('BTC stop to breakeven', [{ asset: 'BTC', action: 'update', breakeven: true, confidence: 0.9 }]);
  assert.equal(p.stopLossPrice, p.entry);
  await post('BTC stop at 63k', [{ asset: 'BTC', action: 'update', stopLoss: 63000, confidence: 0.9 }]);
  assert.equal(p.stopLossPrice, p.entry, 'a long stop above the price is refused');
});

test('an opposite call flips the position; the same call twice does not double it', async () => {
  const { store, post, engine } = setup();
  await engine.tick();
  await post('Long BTC', [{ asset: 'BTC', action: 'long', confidence: 0.9 }]);
  await post('Long BTC again, adding', [{ asset: 'BTC', action: 'long', confidence: 0.9 }]);
  assert.equal(open(store).length, 1);
  assert.ok(store.data.plays.some((x) => x.type === 'skipped' && /already long BTC/.test(x.text)));
  await post('Flipping short BTC', [{ asset: 'BTC', action: 'short', confidence: 0.9 }]);
  assert.deepEqual(open(store).map((p) => p.side), ['short']);
  assert.match(store.data.positions[0].closeReason, /Opposite call/);
});

test('"long if it reclaims 62k" waits, then opens when the price gets there; "buy the dip" waits below', async () => {
  const { store, post, engine, market } = setup();
  await engine.tick();
  await post('Long BTC if 62k breaks', [{ asset: 'BTC', action: 'long', entry: 62000, condition: 'above', stopLoss: 60800, confidence: 0.9 }]);
  assert.equal(open(store).length, 0);
  assert.equal(store.data.pending.filter((w) => w.status === 'waiting').length, 1);
  market.prices.BTC = 61900; await engine.tick();
  assert.equal(open(store).length, 0);
  market.prices.BTC = 62050; await engine.tick();
  assert.equal(open(store).length, 1);
  assert.equal(open(store)[0].stopLossPrice, 60800);
  await post('Bidding ETH at 1900', [{ asset: 'ETH', action: 'long', entry: 1900, condition: 'below', confidence: 0.9 }]);
  assert.equal(open(store).length, 1);
  market.prices.ETH = 1899; await engine.tick();
  assert.equal(open(store).length, 2);
});

test('entry zone: does not chase more than 2% past his entry; waiting expires', async () => {
  const { store, post, engine, advance } = setup();
  await engine.tick();
  await post('Long BTC at 58k', [{ asset: 'BTC', action: 'long', entry: 58000, confidence: 0.9 }]);
  assert.equal(open(store).length, 0, '60000 is 3.4% above 58000');
  advance(25 * 3600000); await engine.tick();
  assert.equal(store.data.pending[0].status, 'expired');
  assert.ok(store.data.plays.some((x) => /never reached his entry/.test(x.text)));
  assert.equal(entryReady({ entry: 59000 }, 'long', 60000, 2), true, '1.7% past: fine');
  assert.equal(entryReady({ entry: 61000 }, 'short', 60000, 2), true);
  assert.equal(entryReady({ entry: 62000 }, 'short', 60000, 2), false);
});

test('a close call cancels a waiting entry; shorts can be turned off; spot follows buys only', async () => {
  const { store, post, engine } = setup({ follow: { sides: ['long'] } });
  await engine.tick();
  await post('Long BTC above 65k', [{ asset: 'BTC', action: 'long', entry: 65000, condition: 'above', confidence: 0.9 }]);
  await post('Forget the BTC setup, closing it', [{ asset: 'BTC', action: 'close', confidence: 0.9 }]);
  assert.equal(store.data.pending[0].status, 'cancelled');
  await post('Short ETH', [{ asset: 'ETH', action: 'short', confidence: 0.9 }]);
  assert.equal(open(store).length, 0);
  assert.ok(store.data.plays.some((x) => x.type === 'skipped' && /only follows long/.test(x.text)));
  const s2 = setup({ follow: { instrument: 'spot', leverage: 5 } });
  await s2.engine.tick();
  await s2.post('Buying ETH', [{ asset: 'ETH', action: 'long', confidence: 0.9 }]);
  assert.equal(open(s2.store)[0].leverage, 1);
});

test('several calls in one post are all followed; max open positions is respected', async () => {
  const { store, post, engine } = setup({ follow: { maxOpenPositions: 2 } });
  await engine.tick();
  await post('Long BTC, ETH and SOL', [{ asset: 'BTC', action: 'long', confidence: 0.9 }, { asset: 'ETH', action: 'long', confidence: 0.9 }, { asset: 'SOL', action: 'long', confidence: 0.9 }]);
  assert.deepEqual(open(store).map((p) => p.asset.symbol), ['BTC', 'ETH']);
  assert.ok(store.data.plays.some((x) => /limit 2/.test(x.text)));
});

test('posts older than 2 hours are never acted on (source was down)', async () => {
  const { store, engine, board } = setup();
  await engine.tick();
  const sig = board.nodes.find((n) => n.id === 's');
  sig.state.nextCheck = 0;
  // inject a stale post directly through the feed
  const ctx = engine.signalCtx();
  const orig = ctx.fetch;
  engine.signalCtx = () => ({ ...ctx, fetch: async () => new Response(`<rss><channel><item><guid>stale</guid><title>Long BTC</title><pubDate>${new Date(ctx.now - 3 * 3600000).toUTCString()}</pubDate></item></channel></rss>`), extract: async () => ({ calls: [{ asset: 'BTC', action: 'long', confidence: 1, takeProfits: [] }] }) });
  await engine.tick();
  assert.equal(store.data.positions.length, 0);
  void orig;
});

test('live account: follow is blocked while live trading is off, and capped by the safety limits', async () => {
  const { store, post, engine, board } = setup({ follow: { useCallLeverage: true, leverage: 3 } });
  store.data.accounts.push({ id: 'acc_b', name: 'BloFin', platform: 'ccxt', config: { exchange: 'blofin' }, secrets: null, updatedAt: 1 });
  const orders = [];
  engine.brokers.set('acc_b:1', { live: true, balance: async () => ({ free: 1e6 }), open: async (o) => { orders.push(o); return { qty: 0.1, price: 60000, nativeStops: true }; } });
  board.accountId = 'acc_b';
  await engine.tick();
  await post('Long BTC 50x', [{ asset: 'BTC', action: 'long', leverage: 50, confidence: 0.9 }]);
  assert.equal(orders.length, 0);
  assert.ok(store.data.plays.some((x) => x.type === 'blocked'));
  store.data.settings.liveTrading = true;
  store.data.settings.maxLeverage = 10;
  await post('Long ETH 50x', [{ asset: 'ETH', action: 'long', leverage: 50, confidence: 0.9 }]);
  assert.equal(orders[0].leverage, 10, 'his 50x capped at the 10x safety limit');
});

test('cleanCalls: filters, confidence, assets list, junk, flip in one post', () => {
  const raw = { calls: [
    { asset: '$btc', action: 'long', confidence: 0.9, stopLoss: '58,000', takeProfits: ['63000', 'x'] },
    { asset: 'ETH', action: 'short', confidence: 0.4 },
    { asset: 'DROP TABLE', action: 'long', confidence: 1 },
    { asset: 'SOL', action: 'moon', confidence: 1 },
    { asset: 'BTCUSDT', action: 'short', confidence: 0.9 },
    { asset: 'XRP', action: 'update', confidence: 0.9 }
  ] };
  const out = cleanCalls(raw);
  assert.deepEqual(out.map((c) => `${c.action} ${c.asset}`), ['short BTC'], 'long then short BTC in one post → the short only; low confidence, junk, empty update dropped');
  assert.deepEqual(cleanCalls(raw, { assets: ['ETH'], minConfidence: 0.3 }).map((c) => c.asset), ['ETH']);
  assert.equal(cleanCalls({ calls: [{ asset: 'BTC', action: 'long', stopLoss: '58,000', takeProfits: ['63000', 'x'], confidence: 0.9 }] })[0].stopLoss, 58000);
  assert.deepEqual(cleanCalls(null), []);
});

test('sanitizeLevels drops levels on the wrong side or absurdly far', () => {
  const r = sanitizeLevels({ stopLoss: 62000, takeProfits: [65000, 59000, 900000] }, 'long', 60000);
  assert.equal(r.stopLoss, null);
  assert.deepEqual(r.takeProfits, [65000]);
  const s = sanitizeLevels({ stopLoss: 61000, takeProfits: [55000, 58000] }, 'short', 60000);
  assert.equal(s.stopLoss, 61000);
  assert.deepEqual(s.takeProfits, [58000, 55000], 'nearest target first');
  assert.equal(describeCall({ asset: 'SOL', action: 'long', entry: 150, condition: 'above', stopLoss: 142, takeProfits: [] }), 'Long SOL · above 150 · stop 142');
});

test('X official API: user lookup once, then only posts since the last id; replies to others dropped', async () => {
  const urls = [];
  const fetch = async (u) => {
    urls.push(String(u));
    if (String(u).includes('/users/by/username/')) return new Response(JSON.stringify({ data: { id: '42' } }));
    return new Response(JSON.stringify({ data: [
      { id: '3', text: 'Long BTC', created_at: '2026-11-23T10:00:00Z' },
      { id: '2', text: '@someone thanks!', created_at: '2026-11-23T09:59:00Z', in_reply_to_user_id: '7' },
      { id: '1', text: 'Thread: TP1 hit', created_at: '2026-11-23T09:58:00Z', in_reply_to_user_id: '42' }
    ], meta: { newest_id: '3' } }));
  };
  const st = {};
  const items = await xItems({ handle: 'DrProfitCrypto' }, st, { fetch, x: { bearerToken: 'T' } });
  assert.deepEqual(items.map((i) => i.id), ['x3', 'x1']);
  assert.equal(st.sinceId, '3');
  await xItems({ handle: 'DrProfitCrypto' }, st, { fetch, x: { bearerToken: 'T' } });
  assert.match(urls.at(-1), /since_id=3/);
  assert.equal(urls.filter((u) => u.includes('/users/by/')).length, 1);
});

test('twitterapi.io: first page by user, then a cheap search since the last post', async () => {
  const urls = [];
  const fetch = async (u, o) => {
    urls.push([String(u), o.headers['x-api-key']]);
    if (String(u).includes('last_tweets')) return new Response(JSON.stringify({ status: 'success', data: { tweets: [{ id: '9', text: 'old', createdAt: 'Mon Nov 23 09:00:00 +0000 2026' }, { id: '8', text: 'RT', isRetweet: true, createdAt: 'Mon Nov 23 08:00:00 +0000 2026' }] } }));
    return new Response(JSON.stringify({ tweets: [{ id: '10', text: 'Short ETH', createdAt: 'Mon Nov 23 09:05:00 +0000 2026' }] }));
  };
  const st = {};
  const first = await xItems({ handle: 'DrProfitCrypto' }, st, { fetch, x: { twitterapiKey: 'K' } });
  assert.deepEqual(first.map((i) => i.id), ['x9'], 'retweets dropped');
  const next = await xItems({ handle: 'DrProfitCrypto' }, st, { fetch, x: { twitterapiKey: 'K' } });
  assert.deepEqual(next.map((i) => i.text), ['Short ETH']);
  const q = decodeURIComponent(new URL(urls.at(-1)[0]).searchParams.get('query'));
  assert.match(q, /^from:DrProfitCrypto since_time:\d+/);
  assert.equal(urls.at(-1)[1], 'K');
  await assert.rejects(xItems({ handle: 'a' }, {}, { fetch, x: {} }), /Reading X needs a source/);
});

test('Telegram public channel page is parsed into posts, newest first', () => {
  const html = `<div class="tgme_channel_info"></div>
  <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="calls/100"><div class="tgme_widget_message_text js-message_text" dir="auto">Long <b>BTC</b> &#036;61k<br/>SL 59k</div><time datetime="2026-11-23T09:00:00+00:00" class="time">09:00</time></div></div>
  <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="calls/101"><div class="tgme_widget_message_text js-message_text" dir="auto">TP1 hit &amp; closed</div><time datetime="2026-11-23T10:00:00+00:00" class="time">10:00</time></div></div>`;
  const items = parseTelegram(html, 'calls');
  assert.deepEqual(items.map((i) => i.id), ['tgcalls/101', 'tgcalls/100']);
  assert.equal(items[1].text, 'Long BTC $61k\nSL 59k');
  assert.equal(items[0].text, 'TP1 hit & closed');
  assert.equal(items[0].url, 'https://t.me/calls/101');
});

test('board: an X signal without a statement reads trade calls; with one, it stays a yes/no statement', () => {
  assert.equal(normalizeSignal({ kind: 'x', handle: '@DrProfitCrypto' }).mode, 'calls');
  assert.equal(normalizeSignal({ kind: 'x', handle: 'a', statement: 'he buys DOGE' }).mode, 'statement');
  assert.equal(normalizeSignal({ kind: 'telegram', channel: 'https://t.me/s/my_calls' }).channel, 'my_calls');
});
