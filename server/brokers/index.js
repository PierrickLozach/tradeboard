// Trading platforms behind one interface:
//   balance() -> {currency,total,free}
//   open({asset, side:'long'|'short', spot:boolean, usd, leverage, stopLossPrice, takeProfitPrice}) -> fill
//   close({asset, side, qty}) -> fill
//   positions() -> [{symbol, side, qty, entry, mark, pnl}]
// Platforms: paper (simulated, real prices), ccxt (100+ crypto exchanges: Binance, Bybit, OKX,
// Coinbase, Kraken, KuCoin, Bitget, BloFin, Hyperliquid, Gate, MEXC, BingX, Deribit...),
// Alpaca (US stocks/ETFs/crypto), OANDA (forex/CFD), Interactive Brokers (Client Portal API).
import ccxt from 'ccxt';
import https from 'node:https';

// exchanges where ccxt puts orders and leverage in cross margin unless marginMode comes with each call
const MARGIN_IN_PARAMS = ['blofin', 'okx', 'bitget', 'bingx', 'htx', 'kucoinfutures', 'gate', 'phemex', 'coinex'];
const POPULAR = ['binance', 'binanceusdm', 'bybit', 'okx', 'blofin', 'coinbase', 'coinbaseinternational', 'kraken', 'krakenfutures', 'kucoin', 'kucoinfutures', 'bitget', 'hyperliquid', 'gate', 'mexc', 'bingx', 'htx', 'bitmex', 'deribit', 'bitfinex', 'bitstamp', 'gemini', 'cryptocom', 'phemex', 'woo', 'bitmart', 'apex', 'paradex'];
const CRED_LABELS = { apiKey: 'API key', secret: 'API secret', password: 'Passphrase', uid: 'User ID', walletAddress: 'Wallet address', privateKey: 'Private key (API wallet)', login: 'Login', twofa: '2FA secret', token: 'Token', accountId: 'Account ID' };

// close({qty}): undefined means "everything"; any other value must be a positive number. A 0 or NaN that came from a
// calculation ("sell 25% of nothing") must never turn into "sell everything" (OWASP A10)
export function closeQty(qty) {
  if (qty === undefined || qty === null) return undefined;
  const q = Number(qty);
  if (!(q > 0) || !Number.isFinite(q)) throw new BrokerError(`Nothing to close (quantity ${qty})`);
  return q;
}
// a ccxt error after which the order may or may not have reached the exchange (timeout, connection lost)
const ambiguous = (e) => e instanceof ccxt.NetworkError || (e instanceof ccxt.BaseError && !(e instanceof ccxt.ExchangeError));

export function ccxtExchanges() {
  const list = ccxt.exchanges.map((id) => {
    let name = id, creds = {}, sandbox = false, futures = false;
    try {
      const ex = new ccxt[id]();
      name = ex.name || id;
      creds = ex.requiredCredentials || {};
      sandbox = !!ex.urls?.test;
      futures = !!(ex.has?.swap || ex.has?.future);
    } catch {}
    return { id, name, popular: POPULAR.includes(id), sandbox, futures, credentials: Object.keys(creds).filter((k) => creds[k]) };
  });
  return list.sort((a, b) => (a.popular === b.popular ? a.name.localeCompare(b.name) : a.popular ? -1 : 1));
}

export const PLATFORMS = [
  { platform: 'paper', label: 'Paper trading (simulated)', markets: ['crypto', 'stock', 'forex', 'commodity', 'index'], fields: [{ name: 'startBalance', label: 'Starting balance (USD)', placeholder: '10000' }] },
  { platform: 'ccxt', label: 'Crypto exchange (Binance, Bybit, OKX, Coinbase, Kraken, BloFin, Hyperliquid… 100+)', markets: ['crypto'], fields: [{ name: 'exchange', label: 'Exchange', required: true, kind: 'exchange' }, { name: 'sandbox', label: 'Use the exchange testnet', kind: 'bool' }, { name: 'defaultType', label: 'Leveraged trades use', options: [['swap', 'Perpetual futures'], ['margin', 'Margin (spot)']], default: 'swap' }, { name: 'marginMode', label: 'Margin mode', options: [['isolated', 'Isolated'], ['cross', 'Cross']], default: 'isolated' }] },
  { platform: 'alpaca', label: 'Alpaca (US stocks, ETFs, crypto)', markets: ['stock', 'crypto'], fields: [{ name: 'apiKey', label: 'API key ID', secret: true, required: true }, { name: 'secret', label: 'API secret key', secret: true, required: true }, { name: 'paper', label: 'Paper account', kind: 'bool', default: true }] },
  { platform: 'oanda', label: 'OANDA (forex, CFDs)', markets: ['forex', 'commodity', 'index'], fields: [{ name: 'token', label: 'API token', secret: true, required: true }, { name: 'accountId', label: 'Account ID', required: true, placeholder: '101-004-1234567-001' }, { name: 'practice', label: 'Practice (demo) account', kind: 'bool', default: true }] },
  { platform: 'ibkr', label: 'Interactive Brokers (Client Portal gateway)', markets: ['stock', 'forex', 'index', 'commodity'], fields: [{ name: 'gatewayUrl', label: 'Gateway URL', placeholder: 'https://localhost:5000', required: true }, { name: 'accountId', label: 'Account ID', required: true, placeholder: 'U1234567' }, { name: 'insecureTls', label: 'Accept the gateway self-signed certificate', kind: 'bool', default: true }] }
];

export class BrokerError extends Error {}
const round = (n, d = 8) => Math.round(n * 10 ** d) / 10 ** d;

// ------------------------------------------------------------------ paper
export class PaperBroker {
  constructor(account, { db, market, save, catalog }) {
    this.id = account.id;
    this.market = market;
    this.catalog = catalog;
    this.save = save || (() => {});
    db.paper[account.id] ||= { cash: Number(account.config?.startBalance) || 10000, positions: [], realized: 0 };
    this.s = db.paper[account.id];
    this.s.options ||= [];
    this.feeRate = 0.0005;
  }
  get live() { return false; }
  async balance() {
    let equity = this.s.cash;
    for (const p of this.s.positions) {
      const px = await this.market.price(p.asset).then((x) => x.price).catch(() => p.entry);
      equity += p.margin + pnlOf(p, px);
    }
    for (const o of this.s.options) {
      const q = await this.catalog?.optionQuote(o.underlying, o.contract.id).catch(() => null);
      equity += (q?.mid ?? o.premium) * o.qty * o.contract.multiplier;
    }
    return { currency: 'USD', total: round(equity, 2), free: round(this.s.cash, 2) };
  }
  // options are bought at the ask and sold at the bid of the delayed quote, $0.65 per stock-option contract
  optionFee(contract, qty, price) { return contract.multiplier === 100 ? 0.65 * qty : 0.0003 * qty * (contract.underlyingPrice || price); }
  async openOption({ underlying, contract, qty }) {
    const price = contract.ask > 0 ? contract.ask : contract.mark || contract.last;
    if (!(price > 0)) throw new BrokerError(`No ask price for ${contract.id}`);
    const cost = price * qty * contract.multiplier, fee = this.optionFee(contract, qty, price);
    if (cost + fee > this.s.cash + 1e-9) throw new BrokerError(`Not enough paper cash: $${this.s.cash.toFixed(2)} free, $${(cost + fee).toFixed(2)} needed`);
    this.s.cash -= cost + fee;
    this.s.options.push({ id: 'po-' + Date.now().toString(36), underlying, contract, qty, premium: price, openedAt: Date.now() });
    this.save();
    return { orderId: 'paper-' + Date.now().toString(36), symbol: contract.id, qty, price, cost: round(cost + fee, 2), fee: round(fee, 2) };
  }
  async closeOption({ contract, qty, price: given }) {
    const o = this.s.options.find((x) => x.contract.id === contract.id);
    if (!o) throw new BrokerError(`No open paper option ${contract.id}`);
    let price = given;
    if (price == null) { const q = await this.catalog?.optionQuote(o.underlying, contract.id).catch(() => null); price = q ? (q.bid > 0 ? q.bid : q.mid) : 0; }
    const n = Math.min(o.qty, qty ?? o.qty);
    const fee = price > 0 ? this.optionFee(o.contract, n, price) : 0;
    const proceeds = price * n * o.contract.multiplier - fee;
    this.s.cash += Math.max(0, proceeds);
    const pnl = proceeds - o.premium * n * o.contract.multiplier;
    this.s.realized += pnl;
    o.qty -= n;
    if (o.qty <= 1e-9) this.s.options = this.s.options.filter((x) => x !== o);
    this.save();
    return { orderId: 'paper-' + Date.now().toString(36), symbol: contract.id, qty: n, price, pnl: round(pnl, 2) };
  }
  async closeAll() {
    const out = [];
    for (const p of [...this.s.positions]) out.push(await this.close({ asset: p.asset, side: p.side }));
    for (const o of [...this.s.options]) out.push(await this.closeOption({ contract: o.contract }));
    return out;
  }
  async open({ asset, side, usd, leverage = 1, spot }) {
    if (!(usd > 0)) throw new BrokerError('Amount must be above 0');
    const lev = spot ? 1 : Math.max(1, leverage);
    const fee = usd * lev * this.feeRate;
    if (usd + fee > this.s.cash + 1e-9) throw new BrokerError(`Not enough paper cash: $${this.s.cash.toFixed(2)} free, $${(usd + fee).toFixed(2)} needed`);
    const { price } = await this.market.price(asset);
    const qty = (usd * lev) / price;
    this.s.cash -= usd + fee;
    let p = this.s.positions.find((x) => x.asset.symbol === asset.symbol && x.side === side);
    if (p) { p.entry = (p.entry * p.qty + price * qty) / (p.qty + qty); p.qty += qty; p.margin += usd; p.leverage = (p.qty * p.entry) / p.margin; }
    else this.s.positions.push(p = { asset, side, qty, entry: price, margin: usd, leverage: lev, openedAt: Date.now() });
    this.save();
    return { orderId: 'paper-' + Date.now().toString(36), symbol: asset.symbol, side, qty, price, notional: round(qty * price, 2), fee: round(fee, 4), nativeStops: false };
  }
  async close({ asset, side, qty, price: given }) {
    qty = closeQty(qty);
    const p = this.s.positions.find((x) => x.asset.symbol === asset.symbol && (!side || x.side === side));
    if (!p) throw new BrokerError(`No open ${side || ''} paper position on ${asset.symbol}`);
    const price = given ?? (await this.market.price(asset)).price;
    let q = Math.min(p.qty, qty ?? p.qty);
    if (q >= p.qty * (1 - 1e-6)) q = p.qty; // a close of (almost) everything closes everything: no dust
    const part = q / p.qty;
    const pnl = pnlOf({ ...p, qty: q }, price);
    const fee = q * price * this.feeRate;
    const margin = p.margin * part;
    this.s.cash += Math.max(0, margin + pnl) - fee;
    this.s.realized += pnl - fee;
    p.qty -= q; p.margin -= margin;
    if (p.qty <= 1e-12) this.s.positions = this.s.positions.filter((x) => x !== p);
    this.save();
    return { orderId: 'paper-' + Date.now().toString(36), symbol: asset.symbol, side: p.side, qty: q, price, pnl: round(pnl - fee, 2) };
  }
  async positions() {
    return Promise.all(this.s.positions.map(async (p) => {
      const mark = await this.market.price(p.asset).then((x) => x.price).catch(() => p.entry);
      return { symbol: p.asset.symbol, asset: p.asset, side: p.side, qty: round(p.qty), entry: p.entry, mark, leverage: round(p.leverage, 2), margin: round(p.margin, 2), pnl: round(pnlOf(p, mark), 2), liquidationPrice: liqPrice(p) };
    }));
  }
  reset(balance = 10000) { this.s.cash = balance; this.s.positions = []; this.s.options = []; this.s.realized = 0; this.save(); }
}
const pnlOf = (p, px) => (p.side === 'short' ? p.entry - px : px - p.entry) * p.qty;
// price at which the loss eats the whole margin (simplified, no maintenance margin)
const liqPrice = (p) => (p.leverage <= 1 && p.side === 'long' ? null : p.side === 'long' ? p.entry - p.margin / p.qty : p.entry + p.margin / p.qty);

// ------------------------------------------------------------------ ccxt
export class CcxtBroker {
  constructor(account, { exchangeFactory } = {}) {
    const c = account.config || {};
    const s = account.secrets || {};
    if (!c.exchange || (!ccxt[c.exchange] && !exchangeFactory)) throw new BrokerError('Unknown exchange: ' + c.exchange);
    this.cfg = c;
    const opts = { enableRateLimit: true, timeout: 20000, options: { defaultType: 'spot' } };
    for (const k of ['apiKey', 'secret', 'password', 'uid', 'walletAddress', 'privateKey', 'login', 'twofa', 'token']) if (s[k]) opts[k] = s[k];
    this.ex = exchangeFactory ? exchangeFactory(opts) : new ccxt[c.exchange](opts);
    if (c.sandbox) {
      try { this.ex.setSandboxMode(true); } catch (e) { throw new BrokerError(`${c.exchange} has no testnet in ccxt: ${e.message}`); }
    }
    this.liveFlag = !c.sandbox;
    // ccxt tags BloFin orders with its own broker id; keys not linked to a broker refuse it (152011/152013)
    const create = this.ex.createOrder.bind(this.ex);
    this.ex.createOrder = async (symbol, type, side, amount, price, params = {}) => {
      if (this.noBrokerId) params = { ...params, brokerId: '' };
      try { return await create(symbol, type, side, amount, price, params); }
      catch (e) {
        if (!this.noBrokerId && /15201[13]|brokerId/i.test(e.message)) { this.noBrokerId = true; return create(symbol, type, side, amount, price, { ...params, brokerId: '' }); }
        throw e;
      }
    };
  }
  get live() { return this.liveFlag; }
  async #m(asset, deriv) {
    if (asset.market !== 'crypto') throw new BrokerError(`${this.cfg.exchange} only trades crypto, not ${asset.symbol}`);
    if (!this.ex.markets) await this.ex.loadMarkets();
    const b = asset.symbol;
    const want = deriv
      ? (this.cfg.defaultType === 'margin' ? [`${b}/USDT`, `${b}/USDC`, `${b}/USD`] : [`${b}/USDT:USDT`, `${b}/USDC:USDC`, `${b}/USD:USD`, `${b}/USD:${b}`])
      : [`${b}/USDT`, `${b}/USDC`, `${b}/USD`, `${b}/EUR`];
    const sym = want.find((x) => this.ex.markets[x] && this.ex.markets[x].active !== false);
    if (!sym) throw new BrokerError(`${b} ${deriv ? 'futures' : 'spot'} market not found on ${this.cfg.exchange}`);
    return this.ex.markets[sym];
  }
  // contracts (derivatives) or coins (spot) held on this market, for the side of an order
  async #held(m, side) {
    if (m.contract) {
      const list = await this.ex.fetchPositions([m.symbol]);
      return list.filter((p) => p.symbol === m.symbol && (!side || p.side === side)).reduce((q, p) => q + Math.abs(p.contracts || 0), 0);
    }
    const bal = await this.ex.fetchBalance();
    return Number(bal.total?.[m.base] || 0);
  }
  async #hasNoSpot() {
    if (!this.ex.markets) await this.ex.loadMarkets();
    return !Object.values(this.ex.markets).some((x) => x.spot);
  }
  async balance() {
    const b = await this.ex.fetchBalance(this.cfg.defaultType === 'swap' && this.ex.has.swap !== false ? { type: 'swap' } : {});
    const cur = ['USDT', 'USDC', 'USD', 'EUR'].find((c) => b.total?.[c] != null) || 'USDT';
    return { currency: cur, total: b.total?.[cur] ?? 0, free: b.free?.[cur] ?? 0 };
  }
  async open({ asset, side, usd, leverage = 1, spot, stopLossPrice, takeProfitPrice }) {
    let deriv = !spot && (leverage > 1 || side === 'short');
    let m;
    const pre = [];
    try { m = await this.#m(asset, deriv); }
    catch (e) {
      // derivatives-only exchanges (BloFin, Hyperliquid perps…): a "buy" becomes a 1x perpetual long
      if (deriv || !(await this.#hasNoSpot())) throw e;
      deriv = true; leverage = 1; m = await this.#m(asset, true);
      pre.push(`${this.ex.name} has no spot market: opened a 1× perpetual instead`);
    }
    if (!deriv && m.contract) deriv = true;
    const t = await this.ex.fetchTicker(m.symbol);
    const price = t.last ?? t.close ?? t.ask;
    const notional = usd * (deriv ? leverage : 1);
    let amount = notional / price / (m.contractSize || 1);
    amount = Number(this.ex.amountToPrecision(m.symbol, amount));
    if (!(amount > 0)) throw new BrokerError(`$${usd} is below the smallest ${m.symbol} order`);
    const params = {};
    const notes = [];
    const mm = this.cfg.marginMode || 'isolated';
    const perOrderMargin = MARGIN_IN_PARAMS.includes(this.cfg.exchange);
    if (deriv && m.contract) {
      if (perOrderMargin) params.marginMode = mm;
      else if (this.ex.has.setMarginMode && this.cfg.marginMode) await this.ex.setMarginMode(mm, m.symbol).catch((e) => notes.push('margin mode: ' + short(e)));
      if (this.ex.has.setLeverage) await this.ex.setLeverage(leverage, m.symbol, perOrderMargin ? { marginMode: mm } : {}).catch((e) => notes.push('leverage: ' + short(e)));
    } else if (deriv && this.cfg.defaultType === 'margin') { params.marginMode = this.cfg.marginMode || 'isolated'; if (side === 'short') params.leverage = leverage; }
    const orderSide = side === 'short' ? 'sell' : 'buy';
    let nativeStops = false;
    let order;
    const attach = {};
    if (stopLossPrice) attach.stopLoss = { triggerPrice: Number(this.ex.priceToPrecision(m.symbol, stopLossPrice)) };
    if (takeProfitPrice) attach.takeProfit = { triggerPrice: Number(this.ex.priceToPrecision(m.symbol, takeProfitPrice)) };
    // what is held before the order: after a timeout, the order is looked for instead of being sent again (OWASP A10, ASI08)
    const before = await this.#held(m, side).catch(() => null);
    const once = async (extra) => {
      try { return await this.ex.createOrder(m.symbol, 'market', orderSide, amount, undefined, { ...params, ...extra }); }
      catch (e) {
        if (!ambiguous(e)) throw e;
        await new Promise((r) => setTimeout(r, this.confirmDelayMs ?? 2000));
        const after = before === null ? null : await this.#held(m, side).catch(() => null);
        const got = after === null ? 0 : after - before;
        if (got >= amount * 0.5) { notes.push(`the exchange did not answer (${short(e)}), the position was found on it`); return { id: null, filled: got, average: null, found: true }; }
        throw new BrokerError(`${short(e)}: the order was not confirmed and was NOT sent again. Check your positions on ${this.ex.name || this.cfg.exchange}`);
      }
    };
    if (m.contract && Object.keys(attach).length) {
      try { order = await once(attach); nativeStops = !order.found; }
      catch (e) {
        if (e instanceof BrokerError || /insufficient|balance|margin is not enough/i.test(e.message)) throw e instanceof BrokerError ? e : new BrokerError(short(e));
        notes.push('attached stops refused: ' + short(e));
      }
    }
    if (!order) order = await once({});
    // separate reduce-only stop orders when they could not be attached
    if (m.contract && !nativeStops && stopLossPrice) {
      try {
        await this.ex.createOrder(m.symbol, 'market', orderSide === 'buy' ? 'sell' : 'buy', amount, undefined, { stopLossPrice: Number(this.ex.priceToPrecision(m.symbol, stopLossPrice)), reduceOnly: true, ...(params.marginMode ? { marginMode: params.marginMode } : {}) });
        nativeStops = 'sl';
      } catch (e) { notes.push('stop order refused, the board will watch the stop itself: ' + short(e)); }
    }
    const fill = order.average || order.price || price;
    return { orderId: order.id, symbol: m.symbol, side, qty: (order.filled || amount) * (m.contractSize || 1), contracts: order.filled || amount, price: fill, notional: round(notional, 2), nativeStops, notes: [...pre, ...notes] };
  }
  async close({ asset, side, qty }) {
    qty = closeQty(qty);
    const deriv = side === 'short' || this.cfg.defaultType !== 'margin';
    let m;
    try { m = await this.#m(asset, true); } catch { m = null; }
    if (m?.contract) {
      const pos = (await this.ex.fetchPositions([m.symbol]).catch(() => [])).find((p) => Math.abs(p.contracts || 0) > 0 && (!side || p.side === side));
      if (!pos) throw new BrokerError(`No open ${side || ''} position on ${m.symbol}`);
      const contracts = qty !== undefined ? Math.min(Math.abs(pos.contracts), qty / (m.contractSize || 1)) : Math.abs(pos.contracts);
      const o = await this.ex.createOrder(m.symbol, 'market', pos.side === 'short' ? 'buy' : 'sell', Number(this.ex.amountToPrecision(m.symbol, contracts)), undefined, { reduceOnly: true, ...(MARGIN_IN_PARAMS.includes(this.cfg.exchange) ? { marginMode: pos.marginMode || this.cfg.marginMode || 'isolated' } : {}) });
      return { orderId: o.id, symbol: m.symbol, side: pos.side, qty: contracts * (m.contractSize || 1), price: o.average || o.price || pos.markPrice, pnl: pos.unrealizedPnl != null ? pos.unrealizedPnl * (contracts / Math.abs(pos.contracts)) : null };
    }
    void deriv;
    const sm = await this.#m(asset, false);
    const bal = await this.ex.fetchBalance();
    const have = bal.free?.[sm.base] || 0;
    const amount = Number(this.ex.amountToPrecision(sm.symbol, qty !== undefined ? Math.min(qty, have) : have));
    if (!(amount > 0)) throw new BrokerError(`No ${sm.base} to sell`);
    const o = await this.ex.createOrder(sm.symbol, 'market', 'sell', amount);
    return { orderId: o.id, symbol: sm.symbol, side: 'long', qty: amount, price: o.average || o.price };
  }
  // option markets (Deribit, OKX, Bybit, Binance options): matched on base, expiry date, strike and type
  async openOption({ underlying, contract, qty }) {
    if (!this.ex.markets) await this.ex.loadMarkets();
    const m = Object.values(this.ex.markets).find((x) => x.option && x.base === underlying.symbol && x.strike === contract.strike && x.optionType === contract.right && new Date(x.expiry).toISOString().slice(0, 10) === contract.expiry);
    if (!m) throw new BrokerError(`${this.cfg.exchange} has no ${underlying.symbol} ${contract.expiry} ${contract.strike} ${contract.right} option`);
    const amount = Number(this.ex.amountToPrecision(m.symbol, qty / (m.contractSize || 1)));
    const o = await this.ex.createOrder(m.symbol, 'market', 'buy', amount);
    return { orderId: o.id, symbol: m.symbol, qty: amount * (m.contractSize || 1), price: contract.ask, venueSymbol: m.symbol };
  }
  async closeOption({ contract, qty, venueSymbol }) {
    if (!this.ex.markets) await this.ex.loadMarkets();
    const sym = venueSymbol || Object.values(this.ex.markets).find((x) => x.option && x.strike === contract.strike && x.optionType === contract.right && new Date(x.expiry).toISOString().slice(0, 10) === contract.expiry)?.symbol;
    if (!sym) throw new BrokerError('option market not found');
    const o = await this.ex.createOrder(sym, 'market', 'sell', Number(this.ex.amountToPrecision(sym, qty / (this.ex.markets[sym].contractSize || 1))), undefined, { reduceOnly: true });
    return { orderId: o.id, symbol: sym, qty, price: o.average || o.price || null };
  }
  async closeAll() {
    const out = [];
    for (const p of await this.positions()) {
      try {
        const m = this.ex.markets[p.symbol];
        const o = await this.ex.createOrder(p.symbol, 'market', p.side === 'short' ? 'buy' : 'sell', Number(this.ex.amountToPrecision(p.symbol, p.qty / (m?.contractSize || 1))), undefined, { reduceOnly: true, ...(MARGIN_IN_PARAMS.includes(this.cfg.exchange) ? { marginMode: this.cfg.marginMode || 'isolated' } : {}) });
        out.push({ symbol: p.symbol, qty: p.qty, orderId: o.id });
      } catch (e) { out.push({ symbol: p.symbol, error: short(e) }); }
    }
    return out;
  }
  async positions() {
    const out = [];
    if (this.ex.has.fetchPositions) {
      const ps = await this.ex.fetchPositions().catch(() => []);
      for (const p of ps) if (Math.abs(p.contracts || 0) > 0) out.push({ symbol: p.symbol, side: p.side, qty: Math.abs(p.contracts) * (p.contractSize || 1), entry: p.entryPrice, mark: p.markPrice, leverage: p.leverage, pnl: p.unrealizedPnl, liquidationPrice: p.liquidationPrice });
    }
    return out;
  }
}
const short = (e) => String(e?.message || e).replace(/\s+/g, ' ').slice(0, 200);

// ------------------------------------------------------------------ http helper (IBKR self-signed TLS)
function request(url, { method = 'GET', headers = {}, body, insecure = false, fetchImpl = fetch } = {}) {
  if (!insecure || !url.startsWith('https:')) {
    return fetchImpl(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) })
      .then(async (r) => ({ status: r.status, ok: r.ok, json: await r.json().catch(() => ({})) }));
  }
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // reviewed: only reached for the Interactive Brokers gateway on this computer (localhost / 127.0.0.1 / ::1), which uses a self-signed certificate; the caller checks the host
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
    const req = https.request({ method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, rejectUnauthorized: !['localhost', '127.0.0.1', '::1'].includes(u.hostname.replace(/^\[|\]$/g, '')), headers: { 'content-type': 'application/json', 'user-agent': 'Tradeboard', ...headers }, timeout: 20000 }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => { let j = {}; try { j = JSON.parse(d); } catch {} resolve({ status: res.statusCode, ok: res.statusCode < 300, json: j }); });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('gateway timeout')));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const need = (r, what) => { if (!r.ok) throw new BrokerError(`${what} failed (${r.status}): ${r.json?.message || r.json?.errorMessage || r.json?.error || JSON.stringify(r.json).slice(0, 200)}`); return r.json; };

// ------------------------------------------------------------------ Alpaca
export class AlpacaBroker {
  constructor(account, { market, fetchImpl = fetch, baseUrl } = {}) {
    const c = account.config || {}, s = account.secrets || {};
    this.paper = c.paper !== false && c.paper !== 'false';
    this.base = baseUrl || (this.paper ? 'https://paper-api.alpaca.markets' : 'https://api.alpaca.markets');
    this.h = { 'APCA-API-KEY-ID': s.apiKey, 'APCA-API-SECRET-KEY': s.secret };
    this.market = market; this.f = fetchImpl;
  }
  get live() { return !this.paper; }
  sym(a) { return a.market === 'crypto' ? `${a.symbol}/USD` : a.symbol; }
  async balance() { const j = need(await request(this.base + '/v2/account', { headers: this.h, fetchImpl: this.f }), 'Alpaca account'); return { currency: j.currency || 'USD', total: Number(j.equity), free: Number(j.buying_power) }; }
  async open({ asset, side, usd, stopLossPrice, takeProfitPrice }) {
    if (!['stock', 'crypto'].includes(asset.market)) throw new BrokerError('Alpaca trades US stocks, ETFs and crypto only');
    const { price } = await this.market.price(asset);
    const crypto = asset.market === 'crypto';
    const o = { symbol: this.sym(asset), side: side === 'short' ? 'sell' : 'buy', type: 'market', time_in_force: crypto ? 'gtc' : 'day' };
    let nativeStops = false;
    const whole = Math.floor(usd / price);
    if (side === 'short' && crypto) throw new BrokerError('Alpaca does not allow shorting crypto');
    if (!crypto && (side === 'short' || stopLossPrice || takeProfitPrice) && whole >= 1) {
      o.qty = String(whole);
      if (stopLossPrice && takeProfitPrice) { o.order_class = 'bracket'; o.stop_loss = { stop_price: stopLossPrice.toFixed(2) }; o.take_profit = { limit_price: takeProfitPrice.toFixed(2) }; nativeStops = true; }
      else if (stopLossPrice) { o.order_class = 'oto'; o.stop_loss = { stop_price: stopLossPrice.toFixed(2) }; nativeStops = 'sl'; }
      else if (takeProfitPrice) { o.order_class = 'oto'; o.take_profit = { limit_price: takeProfitPrice.toFixed(2) }; }
    } else if (side === 'short') throw new BrokerError(`Shorting needs at least one whole share ($${price.toFixed(2)})`);
    else o.notional = usd.toFixed(2);
    const j = need(await request(this.base + '/v2/orders', { method: 'POST', headers: this.h, body: o, fetchImpl: this.f }), 'Alpaca order');
    return { orderId: j.id, symbol: o.symbol, side, qty: Number(j.qty || j.filled_qty || usd / price), price: Number(j.filled_avg_price) || price, notional: usd, nativeStops };
  }
  async close({ asset, qty }) {
    qty = closeQty(qty);
    const q = qty !== undefined ? `?qty=${qty}` : '';
    const j = need(await request(`${this.base}/v2/positions/${encodeURIComponent(this.sym(asset).replace('/', ''))}${q}`, { method: 'DELETE', headers: this.h, fetchImpl: this.f }), 'Alpaca close');
    return { orderId: j.id, symbol: this.sym(asset), qty: Number(j.qty), price: Number(j.filled_avg_price) || null };
  }
  // US equity and ETF options (OCC symbols, e.g. AAPL261218C00350000)
  async openOption({ contract, qty }) {
    const j = need(await request(this.base + '/v2/orders', { method: 'POST', headers: this.h, body: { symbol: contract.id, qty: String(qty), side: 'buy', type: 'market', time_in_force: 'day' }, fetchImpl: this.f }), 'Alpaca option order');
    return { orderId: j.id, symbol: contract.id, qty, price: Number(j.filled_avg_price) || contract.ask };
  }
  async closeOption({ contract, qty }) {
    const j = need(await request(this.base + '/v2/orders', { method: 'POST', headers: this.h, body: { symbol: contract.id, qty: String(qty), side: 'sell', type: 'market', time_in_force: 'day' }, fetchImpl: this.f }), 'Alpaca option order');
    return { orderId: j.id, symbol: contract.id, qty, price: Number(j.filled_avg_price) || null };
  }
  async closeAll() {
    const j = need(await request(this.base + '/v2/positions?cancel_orders=true', { method: 'DELETE', headers: this.h, fetchImpl: this.f }), 'Alpaca close all');
    return (Array.isArray(j) ? j : []).map((x) => ({ symbol: x.symbol, status: x.status }));
  }
  async positions() {
    const j = need(await request(this.base + '/v2/positions', { headers: this.h, fetchImpl: this.f }), 'Alpaca positions');
    return j.map((p) => ({ symbol: p.symbol, side: p.side, qty: Math.abs(Number(p.qty)), entry: Number(p.avg_entry_price), mark: Number(p.current_price), pnl: Number(p.unrealized_pl) }));
  }
}

// ------------------------------------------------------------------ OANDA
export class OandaBroker {
  constructor(account, { fetchImpl = fetch, baseUrl } = {}) {
    const c = account.config || {}, s = account.secrets || {};
    this.practice = c.practice !== false && c.practice !== 'false';
    this.base = baseUrl || (this.practice ? 'https://api-fxpractice.oanda.com' : 'https://api-fxtrade.oanda.com');
    this.acc = c.accountId; this.h = { authorization: 'Bearer ' + s.token }; this.f = fetchImpl;
  }
  get live() { return !this.practice; }
  instr(a) {
    if (a.market === 'forex') return a.symbol.replace('/', '_');
    const map = { 'GC=F': 'XAU_USD', 'SI=F': 'XAG_USD', 'CL=F': 'WTICO_USD', 'BZ=F': 'BCO_USD', 'NG=F': 'NATGAS_USD', '^GSPC': 'SPX500_USD', '^NDX': 'NAS100_USD', '^IXIC': 'NAS100_USD', '^DJI': 'US30_USD', '^GDAXI': 'DE30_EUR', '^FCHI': 'FR40_EUR', '^FTSE': 'UK100_GBP', '^N225': 'JP225_USD' };
    if (map[a.symbol]) return map[a.symbol];
    throw new BrokerError(`OANDA has no instrument for ${a.symbol}`);
  }
  digits(instr) { return /JPY/.test(instr) ? 3 : /XAU|SPX|NAS|US30|DE30|FR40|UK100|JP225|WTICO|BCO/.test(instr) ? 2 : 5; }
  async price(instr) {
    const j = need(await request(`${this.base}/v3/accounts/${this.acc}/pricing?instruments=${instr}`, { headers: this.h, fetchImpl: this.f }), 'OANDA pricing');
    const p = j.prices?.[0];
    return (Number(p.bids[0].price) + Number(p.asks[0].price)) / 2;
  }
  async balance() { const j = need(await request(`${this.base}/v3/accounts/${this.acc}/summary`, { headers: this.h, fetchImpl: this.f }), 'OANDA account'); return { currency: j.account.currency, total: Number(j.account.NAV), free: Number(j.account.marginAvailable) }; }
  async open({ asset, side, usd, leverage = 1, stopLossPrice, takeProfitPrice }) {
    const instr = this.instr(asset);
    const px = await this.price(instr);
    // units are in the base currency; for XXX_USD the notional in USD / price
    const quoteUsd = /_USD$/.test(instr) ? px : /^USD_/.test(instr) ? 1 : px;
    let units = Math.floor((usd * leverage) / quoteUsd);
    if (units < 1) throw new BrokerError('Amount too small for one unit');
    if (side === 'short') units = -units;
    const d = this.digits(instr);
    const order = { type: 'MARKET', instrument: instr, units: String(units), timeInForce: 'FOK', positionFill: 'DEFAULT' };
    if (stopLossPrice) order.stopLossOnFill = { price: stopLossPrice.toFixed(d) };
    if (takeProfitPrice) order.takeProfitOnFill = { price: takeProfitPrice.toFixed(d) };
    const j = need(await request(`${this.base}/v3/accounts/${this.acc}/orders`, { method: 'POST', headers: this.h, body: { order }, fetchImpl: this.f }), 'OANDA order');
    if (j.orderCancelTransaction) throw new BrokerError('OANDA cancelled the order: ' + j.orderCancelTransaction.reason);
    const fill = j.orderFillTransaction || {};
    return { orderId: fill.id || j.lastTransactionID, symbol: instr, side, qty: Math.abs(units), price: Number(fill.price) || px, notional: usd * leverage, nativeStops: !!(stopLossPrice || takeProfitPrice) };
  }
  async close({ asset, side, qty }) {
    qty = closeQty(qty);
    if (qty !== undefined && Math.floor(qty) < 1) throw new BrokerError(`Nothing to close (${qty} units)`);
    const instr = this.instr(asset);
    const body = side === 'short' ? { shortUnits: qty !== undefined ? String(Math.floor(qty)) : 'ALL' } : { longUnits: qty !== undefined ? String(Math.floor(qty)) : 'ALL' };
    const j = need(await request(`${this.base}/v3/accounts/${this.acc}/positions/${instr}/close`, { method: 'PUT', headers: this.h, body, fetchImpl: this.f }), 'OANDA close');
    const t = j.longOrderFillTransaction || j.shortOrderFillTransaction || {};
    return { orderId: t.id, symbol: instr, side, qty: Math.abs(Number(t.units || 0)), price: Number(t.price) || null, pnl: Number(t.pl) || null };
  }
  async openOption() { throw new BrokerError('OANDA does not trade options'); }
  async closeAll() {
    const out = [];
    for (const p of await this.positions()) {
      const body = p.side === 'short' ? { shortUnits: 'ALL' } : { longUnits: 'ALL' };
      const r = await request(`${this.base}/v3/accounts/${this.acc}/positions/${p.symbol}/close`, { method: 'PUT', headers: this.h, body, fetchImpl: this.f });
      out.push({ symbol: p.symbol, ok: r.ok });
    }
    return out;
  }
  async positions() {
    const j = need(await request(`${this.base}/v3/accounts/${this.acc}/openPositions`, { headers: this.h, fetchImpl: this.f }), 'OANDA positions');
    const out = [];
    for (const p of j.positions || []) {
      for (const side of ['long', 'short']) { const u = Number(p[side].units); if (u) out.push({ symbol: p.instrument, side, qty: Math.abs(u), entry: Number(p[side].averagePrice), pnl: Number(p[side].unrealizedPL) }); }
    }
    return out;
  }
}

// ------------------------------------------------------------------ Interactive Brokers (Client Portal Web API)
export class IbkrBroker {
  constructor(account, { market, fetchImpl = fetch } = {}) {
    const c = account.config || {};
    this.base = (c.gatewayUrl || 'https://localhost:5000').replace(/\/+$/, '') + '/v1/api';
    this.acc = c.accountId;
    // the Client Portal gateway uses a self-signed certificate on this computer; anywhere else the certificate is checked
    const gwHost = (() => { try { return new URL(this.base).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } })();
    this.insecure = ['localhost', '127.0.0.1', '::1'].includes(gwHost) && c.insecureTls !== false && c.insecureTls !== 'false';
    this.market = market; this.f = fetchImpl; this.conids = {};
  }
  get live() { return !/^DU/.test(this.acc || ''); } // paper accounts start with DU
  r(path, o = {}) { return request(this.base + path, { ...o, insecure: this.insecure, fetchImpl: this.f }); }
  async conid(a) {
    const key = a.market + a.symbol;
    if (this.conids[key]) return this.conids[key];
    const sym = a.market === 'forex' ? a.symbol.split('/')[0] : a.symbol.replace(/^\^/, '');
    const j = need(await this.r(`/iserver/secdef/search?symbol=${encodeURIComponent(sym)}&secType=${a.market === 'forex' ? 'CASH' : 'STK'}`), 'IBKR contract search');
    const hit = Array.isArray(j) ? j[0] : null;
    if (!hit?.conid) throw new BrokerError(`IBKR found no contract for ${a.symbol}`);
    return (this.conids[key] = Number(hit.conid));
  }
  async balance() { const j = need(await this.r(`/portfolio/${this.acc}/summary`), 'IBKR account'); return { currency: j.netliquidation?.currency || 'USD', total: Number(j.netliquidation?.amount), free: Number(j.availablefunds?.amount) }; }
  async #place(orders) {
    let j = need(await this.r(`/iserver/account/${this.acc}/orders`, { method: 'POST', body: { orders } }), 'IBKR order');
    // IBKR asks to confirm warnings ("You are about to submit...")
    for (let i = 0; i < 4 && Array.isArray(j) && j[0]?.id && !j[0]?.order_id; i++) j = need(await this.r(`/iserver/reply/${j[0].id}`, { method: 'POST', body: { confirmed: true } }), 'IBKR confirm');
    return Array.isArray(j) ? j[0] : j;
  }
  async open({ asset, side, usd, stopLossPrice, takeProfitPrice }) {
    const conid = await this.conid(asset);
    const { price } = await this.market.price(asset);
    const qty = Math.floor(usd / price);
    if (qty < 1) throw new BrokerError(`$${usd} buys less than one ${asset.symbol} ($${price.toFixed(2)})`);
    const act = side === 'short' ? 'SELL' : 'BUY', rev = act === 'BUY' ? 'SELL' : 'BUY';
    const coid = 'tb' + Date.now();
    const orders = [{ acctId: this.acc, conid, cOID: coid, orderType: 'MKT', side: act, quantity: qty, tif: 'DAY' }];
    if (stopLossPrice) orders.push({ acctId: this.acc, conid, parentId: coid, orderType: 'STP', price: Number(stopLossPrice.toFixed(2)), side: rev, quantity: qty, tif: 'GTC' });
    if (takeProfitPrice) orders.push({ acctId: this.acc, conid, parentId: coid, orderType: 'LMT', price: Number(takeProfitPrice.toFixed(2)), side: rev, quantity: qty, tif: 'GTC' });
    const o = await this.#place(orders);
    return { orderId: o?.order_id, symbol: asset.symbol, side, qty, price, notional: qty * price, nativeStops: !!stopLossPrice };
  }
  async close({ asset, side, qty }) {
    const conid = await this.conid(asset);
    const pos = (await this.positions()).find((p) => p.conid === conid);
    if (!pos) throw new BrokerError(`No IBKR position on ${asset.symbol}`);
    qty = closeQty(qty);
    const q = Math.min(pos.qty, qty ?? pos.qty);
    const o = await this.#place([{ acctId: this.acc, conid, orderType: 'MKT', side: pos.side === 'short' ? 'BUY' : 'SELL', quantity: Math.floor(q), tif: 'DAY' }]);
    void side;
    return { orderId: o?.order_id, symbol: asset.symbol, side: pos.side, qty: q, price: pos.mark };
  }
  async openOption({ underlying, contract, qty }) {
    const und = await this.conid(underlying);
    const month = new Date(contract.expiry + 'T12:00:00Z').toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }).replace(' ', '').toUpperCase();
    const info = need(await this.r(`/iserver/secdef/info?conid=${und}&sectype=OPT&month=${month}&strike=${contract.strike}&right=${contract.right === 'call' ? 'C' : 'P'}`), 'IBKR option lookup');
    const hit = (Array.isArray(info) ? info : []).find((x) => String(x.maturityDate) === contract.expiry.replace(/-/g, '')) || (Array.isArray(info) ? info[0] : null);
    if (!hit?.conid) throw new BrokerError(`IBKR has no ${contract.id} option`);
    const o = await this.#place([{ acctId: this.acc, conid: Number(hit.conid), orderType: 'MKT', side: 'BUY', quantity: qty, tif: 'DAY' }]);
    return { orderId: o?.order_id, symbol: contract.id, qty, price: contract.ask, venueConid: Number(hit.conid) };
  }
  async closeOption({ qty, venueConid }) {
    if (!venueConid) throw new BrokerError('IBKR option contract id missing');
    const o = await this.#place([{ acctId: this.acc, conid: venueConid, orderType: 'MKT', side: 'SELL', quantity: qty, tif: 'DAY' }]);
    return { orderId: o?.order_id, qty };
  }
  async closeAll() {
    const out = [];
    for (const p of await this.positions()) {
      const o = await this.#place([{ acctId: this.acc, conid: p.conid, orderType: 'MKT', side: p.side === 'short' ? 'BUY' : 'SELL', quantity: p.qty, tif: 'DAY' }]).catch((e) => ({ error: e.message }));
      out.push({ symbol: p.symbol, ...o });
    }
    return out;
  }
  async positions() {
    const j = need(await this.r(`/portfolio/${this.acc}/positions/0`), 'IBKR positions');
    return (j || []).filter((p) => p.position).map((p) => ({ conid: p.conid, symbol: p.contractDesc || p.ticker, side: p.position < 0 ? 'short' : 'long', qty: Math.abs(p.position), entry: p.avgPrice, mark: p.mktPrice, pnl: p.unrealizedPnl }));
  }
}

export function makeBroker(account, deps) {
  switch (account.platform) {
    case 'paper': return new PaperBroker(account, deps);
    case 'ccxt': return new CcxtBroker(account, deps);
    case 'alpaca': return new AlpacaBroker(account, deps);
    case 'oanda': return new OandaBroker(account, deps);
    case 'ibkr': return new IbkrBroker(account, deps);
  }
  throw new BrokerError('Unknown platform ' + account.platform);
}
