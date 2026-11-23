import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CcxtBroker, AlpacaBroker, OandaBroker, IbkrBroker, ccxtExchanges, makeBroker } from '../server/brokers/index.js';

// Minimal stand-in for a ccxt exchange
function fakeExchange({ attach = true } = {}) {
  const ex = {
    calls: [],
    has: { setLeverage: true, setMarginMode: true, fetchPositions: true },
    markets: {
      'BTC/USDT': { symbol: 'BTC/USDT', base: 'BTC', active: true, contract: false },
      'BTC/USDT:USDT': { symbol: 'BTC/USDT:USDT', base: 'BTC', active: true, contract: true, contractSize: 0.001 }
    },
    loadMarkets: async () => ex.markets,
    fetchTicker: async () => ({ last: 50000 }),
    amountToPrecision: (s, a) => String(Math.floor(a)),
    priceToPrecision: (s, p) => String(Math.round(p * 10) / 10),
    setLeverage: async (l, s) => ex.calls.push(['setLeverage', l, s]),
    setMarginMode: async (m, s) => ex.calls.push(['setMarginMode', m, s]),
    createOrder: async (symbol, type, side, amount, price, params = {}) => {
      ex.calls.push(['createOrder', symbol, type, side, amount, params]);
      if (!attach && params.stopLoss) throw new Error('stopLoss not supported');
      return { id: 'o' + ex.calls.length, filled: amount, average: 50010 };
    },
    fetchPositions: async () => [{ symbol: 'BTC/USDT:USDT', side: 'long', contracts: 100, contractSize: 0.001, entryPrice: 50000, markPrice: 51000, unrealizedPnl: 100 }],
    fetchBalance: async () => ({ total: { USDT: 1234 }, free: { USDT: 1000, BTC: 0.5 } })
  };
  return ex;
}

test('ccxt: $1000 long at 5x → perpetual, leverage set, contracts from contract size, stops attached', async () => {
  const ex = fakeExchange();
  const b = new CcxtBroker({ config: { exchange: 'bybit', defaultType: 'swap', marginMode: 'isolated' }, secrets: { apiKey: 'k', secret: 's' } }, { exchangeFactory: () => ex });
  const f = await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', usd: 1000, leverage: 5, stopLossPrice: 47500, takeProfitPrice: 55000 });
  assert.deepEqual(ex.calls[0], ['setMarginMode', 'isolated', 'BTC/USDT:USDT']);
  assert.deepEqual(ex.calls[1], ['setLeverage', 5, 'BTC/USDT:USDT']);
  const o = ex.calls[2];
  assert.equal(o[3], 'buy');
  assert.equal(o[4], 100, '$5000 / $50000 = 0.1 BTC = 100 contracts of 0.001');
  assert.deepEqual(o[5].stopLoss, { triggerPrice: 47500 });
  assert.deepEqual(o[5].takeProfit, { triggerPrice: 55000 });
  assert.equal(f.nativeStops, true);
  assert.ok(Math.abs(f.qty - 0.1) < 1e-12);
  assert.equal(b.live, true);
});

test('ccxt: when attached stops are refused, places a separate reduce-only stop', async () => {
  const ex = fakeExchange({ attach: false });
  const b = new CcxtBroker({ config: { exchange: 'binanceusdm', defaultType: 'swap' }, secrets: {} }, { exchangeFactory: () => ex });
  const f = await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'short', usd: 500, leverage: 2, stopLossPrice: 52500 });
  const orders = ex.calls.filter((c) => c[0] === 'createOrder');
  assert.equal(orders.length, 3);
  assert.equal(orders[1][3], 'sell');
  assert.deepEqual(orders[2][5], { stopLossPrice: 52500, reduceOnly: true });
  assert.equal(orders[2][3], 'buy');
  assert.equal(f.nativeStops, 'sl');
  assert.ok(f.notes.some((n) => /attached stops refused/.test(n)));
});

test('ccxt: spot buy at 1x uses the spot market; close sells free balance', async () => {
  const ex = fakeExchange();
  ex.amountToPrecision = (s, a) => String(Math.floor(a * 1e6) / 1e6);
  const b = new CcxtBroker({ config: { exchange: 'kraken' }, secrets: {} }, { exchangeFactory: () => ex });
  await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', spot: true, usd: 100, leverage: 1 });
  assert.equal(ex.calls[0][1], 'BTC/USDT');
  assert.equal(ex.calls[0][4], 0.002);
  delete ex.markets['BTC/USDT:USDT'];
  const c = await b.close({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', qty: 0.1 });
  assert.equal(c.qty, 0.1);
  assert.deepEqual(ex.calls.at(-1).slice(1, 5), ['BTC/USDT', 'market', 'sell', 0.1]);
});

test('ccxt: close a futures position with a reduce-only order', async () => {
  const ex = fakeExchange();
  const b = new CcxtBroker({ config: { exchange: 'okx' }, secrets: {} }, { exchangeFactory: () => ex });
  const r = await b.close({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long' });
  assert.deepEqual(ex.calls.at(-1), ['createOrder', 'BTC/USDT:USDT', 'market', 'sell', 100, { reduceOnly: true, marginMode: 'isolated' }], 'OKX gets the margin mode on every order');
  assert.equal(r.qty, 0.1);
});

test('ccxt refuses non-crypto assets, and a testnet account is not live', async () => {
  const b = new CcxtBroker({ config: { exchange: 'binance', sandbox: false }, secrets: {} }, { exchangeFactory: () => fakeExchange() });
  await assert.rejects(b.open({ asset: { symbol: 'AAPL', market: 'stock' }, side: 'long', usd: 10 }), /only trades crypto/);
  const t = new CcxtBroker({ config: { exchange: 'binance', sandbox: true }, secrets: {} }, { exchangeFactory: () => ({ ...fakeExchange(), setSandboxMode: () => {} }) });
  assert.equal(t.live, false);
});

test('ccxt exchange list: 100+ exchanges, popular first, credentials read from ccxt', () => {
  const list = ccxtExchanges();
  assert.ok(list.length > 90);
  assert.ok(list[0].popular);
  for (const id of ['binance', 'bybit', 'okx', 'coinbase', 'kraken', 'blofin', 'hyperliquid', 'bitget', 'kucoin']) assert.ok(list.some((e) => e.id === id && e.popular), id);
  assert.ok(list.find((e) => e.id === 'okx').credentials.includes('password'), 'OKX needs a passphrase');
  assert.ok(list.find((e) => e.id === 'hyperliquid').credentials.includes('privateKey'));
});

function mockFetch(handler) {
  const calls = [];
  const f = async (url, o = {}) => { const c = { url: String(url), method: o.method || 'GET', headers: o.headers || {}, body: o.body ? JSON.parse(o.body) : null }; calls.push(c); const [s, j] = handler(c); return new Response(JSON.stringify(j), { status: s }); };
  f.calls = calls;
  return f;
}
const market = { price: async () => ({ price: 200 }) };

test('Alpaca: bracket order with whole shares when stop and take profit are set; notional otherwise', async () => {
  const f = mockFetch(() => [200, { id: 'ord1', qty: '5', filled_avg_price: '200.5' }]);
  const b = new AlpacaBroker({ config: { paper: true }, secrets: { apiKey: 'AK', secret: 'SK' } }, { market, fetchImpl: f });
  assert.equal(b.live, false);
  await b.open({ asset: { symbol: 'AAPL', market: 'stock' }, side: 'long', usd: 1000, stopLossPrice: 190, takeProfitPrice: 220 });
  const c = f.calls[0];
  assert.equal(c.url, 'https://paper-api.alpaca.markets/v2/orders');
  assert.equal(c.headers['APCA-API-KEY-ID'], 'AK');
  assert.deepEqual(c.body, { symbol: 'AAPL', side: 'buy', type: 'market', time_in_force: 'day', qty: '5', order_class: 'bracket', stop_loss: { stop_price: '190.00' }, take_profit: { limit_price: '220.00' } });
  await b.open({ asset: { symbol: 'NVDA', market: 'stock' }, side: 'long', usd: 50 });
  assert.equal(f.calls[1].body.notional, '50.00');
  await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', usd: 50 });
  assert.equal(f.calls[2].body.symbol, 'BTC/USD');
  assert.equal(f.calls[2].body.time_in_force, 'gtc');
  await assert.rejects(b.open({ asset: { symbol: 'EUR/USD', market: 'forex' }, side: 'long', usd: 50 }), /US stocks/);
});

test('OANDA: units from notional, sign for short, stop and take profit on fill', async () => {
  const f = mockFetch((c) => (c.url.includes('/pricing') ? [200, { prices: [{ bids: [{ price: '1.0998' }], asks: [{ price: '1.1002' }] }] }] : [201, { orderFillTransaction: { id: '77', price: '1.1001' } }]));
  const b = new OandaBroker({ config: { accountId: '101-1', practice: true }, secrets: { token: 'T' } }, { fetchImpl: f });
  const r = await b.open({ asset: { symbol: 'EUR/USD', market: 'forex' }, side: 'short', usd: 1100, leverage: 10, stopLossPrice: 1.11, takeProfitPrice: 1.09 });
  const o = f.calls[1];
  assert.equal(o.url, 'https://api-fxpractice.oanda.com/v3/accounts/101-1/orders');
  assert.equal(o.headers.authorization, 'Bearer T');
  assert.equal(o.body.order.instrument, 'EUR_USD');
  assert.equal(o.body.order.units, '-10000');
  assert.deepEqual(o.body.order.stopLossOnFill, { price: '1.11000' });
  assert.equal(r.price, 1.1001);
  assert.equal(new OandaBroker({ config: { accountId: 'x', practice: false }, secrets: {} }).live, true);
  assert.equal(b.instr({ symbol: 'GC=F', market: 'commodity' }), 'XAU_USD');
});

test('IBKR: contract lookup, market order, confirms the warning prompts', async () => {
  const f = mockFetch((c) => {
    if (c.url.includes('/secdef/search')) return [200, [{ conid: 265598, symbol: 'AAPL' }]];
    if (c.url.endsWith('/orders')) return [200, [{ id: 'reply-1', message: ['You are about to submit an order'] }]];
    if (c.url.includes('/reply/')) return [200, [{ order_id: '555', order_status: 'Submitted' }]];
    return [404, {}];
  });
  const b = new IbkrBroker({ config: { gatewayUrl: 'http://127.0.0.1:5000', accountId: 'DU123', insecureTls: false } }, { market, fetchImpl: f });
  assert.equal(b.live, false, 'DU accounts are paper');
  const r = await b.open({ asset: { symbol: 'AAPL', market: 'stock' }, side: 'long', usd: 1000, stopLossPrice: 190 });
  assert.equal(r.orderId, '555');
  assert.equal(r.qty, 5);
  const order = f.calls.find((c) => c.url.endsWith('/orders')).body.orders;
  assert.equal(order[0].conid, 265598);
  assert.equal(order[0].side, 'BUY');
  assert.equal(order[1].orderType, 'STP');
  assert.equal(order[1].side, 'SELL');
  assert.deepEqual(f.calls.find((c) => c.url.includes('/reply/')).body, { confirmed: true });
});

test('makeBroker rejects unknown platforms', () => {
  assert.throws(() => makeBroker({ platform: 'nope' }, {}), /Unknown platform/);
});

test('BloFin: margin mode sent with leverage and every order, broker id dropped when the key refuses it', async () => {
  const ex = fakeExchange();
  ex.name = 'BloFin';
  const levCalls = [];
  ex.setLeverage = async (l, s, p) => levCalls.push([l, s, p]);
  ex.setMarginMode = async () => { throw new Error('must not be called for BloFin'); };
  let refused = 0;
  const orig = ex.createOrder;
  ex.createOrder = async (...a) => { if (a[5].brokerId === undefined && refused++ === 0) throw new Error('blofin {"code":"152011","msg":"Transaction API Key does not support brokerId"}'); return orig(...a); };
  const b = new CcxtBroker({ config: { exchange: 'blofin', defaultType: 'swap', marginMode: 'isolated' }, secrets: { apiKey: 'k', secret: 's', password: 'p' } }, { exchangeFactory: () => ex });
  await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', usd: 1000, leverage: 5, stopLossPrice: 47500 });
  assert.deepEqual(levCalls[0], [5, 'BTC/USDT:USDT', { marginMode: 'isolated' }]);
  const orders = ex.calls.filter((c) => c[0] === 'createOrder');
  assert.equal(orders[0][5].marginMode, 'isolated');
  assert.equal(orders[0][5].brokerId, '', 'retried without the ccxt broker id');
  assert.deepEqual(orders[0][5].stopLoss, { triggerPrice: 47500 });
  await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'short', usd: 100, leverage: 2 });
  assert.equal(ex.calls.filter((c) => c[0] === 'createOrder').at(-1)[5].brokerId, '', 'remembered');
});

test('BloFin has no spot market: a spot buy becomes a 1x perpetual long', async () => {
  const ex = fakeExchange();
  ex.name = 'BloFin';
  delete ex.markets['BTC/USDT'];
  const levCalls = [];
  ex.setLeverage = async (l, s, p) => levCalls.push(l);
  const b = new CcxtBroker({ config: { exchange: 'blofin', defaultType: 'swap' }, secrets: {} }, { exchangeFactory: () => ex });
  const f = await b.open({ asset: { symbol: 'BTC', market: 'crypto' }, side: 'long', spot: true, usd: 100, leverage: 1 });
  assert.deepEqual(levCalls, [1]);
  const o = ex.calls.find((c) => c[0] === 'createOrder');
  assert.equal(o[1], 'BTC/USDT:USDT');
  assert.equal(o[4], 2, '$100 / $50000 = 0.002 BTC = 2 contracts');
  assert.match(f.notes[0], /no spot market/);
});

test('real ccxt BloFin: listed as popular, needs key + secret + passphrase, has a demo endpoint', () => {
  const e = ccxtExchanges().find((x) => x.id === 'blofin');
  assert.ok(e && e.popular && e.futures && e.sandbox);
  assert.deepEqual(e.credentials.sort(), ['apiKey', 'password', 'secret']);
  const b = new CcxtBroker({ config: { exchange: 'blofin', sandbox: true }, secrets: { apiKey: 'a', secret: 'b', password: 'c' } });
  assert.equal(b.live, false);
  assert.match(b.ex.urls.api.rest, /demo-trading-openapi\.blofin\.com/);
});
