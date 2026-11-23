// Market data: last price and candles for crypto (ccxt public endpoints, no key),
// stocks, ETFs, indices, forex and commodities (Yahoo Finance chart API).
import ccxt from 'ccxt';

export const CRYPTO = new Set('BTC ETH SOL XRP BNB DOGE ADA TRX AVAX LINK TON SHIB DOT BCH LTC NEAR UNI APT ICP ETC XLM SUI PEPE HBAR FIL ARB OP INJ ATOM IMX RNDR RENDER STX MKR AAVE GRT TIA SEI WIF BONK FET JUP LDO ALGO VET XMR FTM S THETA RUNE FLOKI ENA ONDO TAO HYPE TRUMP KAS PENDLE CRV SAND MANA AXS GALA EGLD XTZ EOS NEO ZEC DASH COMP SNX 1INCH CAKE KAVA MINA FLOW CHZ QNT ORDI JASMINE WLD PYTH JTO STRK ZK ZRO NOT POL'.split(' '));
export const ALIASES = {
  BITCOIN: 'BTC', ETHEREUM: 'ETH', ETHER: 'ETH', SOLANA: 'SOL', RIPPLE: 'XRP', DOGECOIN: 'DOGE', CARDANO: 'ADA', CHAINLINK: 'LINK', AVALANCHE: 'AVAX', POLKADOT: 'DOT', LITECOIN: 'LTC', TONCOIN: 'TON', MATIC: 'POL', POLYGON: 'POL',
  GOLD: 'GC=F', SILVER: 'SI=F', OIL: 'CL=F', CRUDE: 'CL=F', BRENT: 'BZ=F', NATGAS: 'NG=F', 'S&P500': '^GSPC', SPX: '^GSPC', 'S&P': '^GSPC', NASDAQ: '^IXIC', NDX: '^NDX', DOW: '^DJI', DAX: '^GDAXI', CAC40: '^FCHI', CAC: '^FCHI', FTSE: '^FTSE', NIKKEI: '^N225', VIX: '^VIX',
  APPLE: 'AAPL', TESLA: 'TSLA', NVIDIA: 'NVDA', MICROSOFT: 'MSFT', AMAZON: 'AMZN', GOOGLE: 'GOOGL', ALPHABET: 'GOOGL', META: 'META', NETFLIX: 'NFLX', GENESYS: 'GCTS'
};
const FIAT = new Set('USD EUR GBP JPY CHF CAD AUD NZD SEK NOK DKK PLN HKD SGD MXN ZAR TRY CNH'.split(' '));

// "bitcoin" -> {symbol:'BTC', market:'crypto'}; "EUR/USD" -> forex; "gold" -> commodity
export function resolveAsset(input, market) {
  let s = String(input || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) throw new Error('No asset given');
  s = s.replace(/^\$/, '');
  if (ALIASES[s]) s = ALIASES[s];
  // crypto pairs like BTC/USDT or BTCUSDT
  const pair = s.match(/^([A-Z0-9]{2,10})[\/-]?(USDT|USDC|USD|EUR)$/);
  if (market === 'crypto' || (!market && pair && CRYPTO.has(pair[1]))) return { symbol: pair && CRYPTO.has(pair[1]) ? pair[1] : s.split(/[\/:]/)[0], market: 'crypto' };
  if (!market && CRYPTO.has(s)) return { symbol: s, market: 'crypto' };
  const fx = s.match(/^([A-Z]{3})[\/_-]?([A-Z]{3})(=X)?$/);
  if ((market === 'forex' || !market) && fx && FIAT.has(fx[1]) && FIAT.has(fx[2])) return { symbol: `${fx[1]}/${fx[2]}`, market: 'forex' };
  if (/=F$/.test(s)) return { symbol: s, market: market || 'commodity' };
  if (/^\^/.test(s)) return { symbol: s, market: market || 'index' };
  return { symbol: s, market: market || 'stock' };
}

const RANGES = {
  '1D': { tf: '15m', limit: 96, yRange: '1d', yInt: '5m' },
  '1W': { tf: '1h', limit: 168, yRange: '5d', yInt: '30m' },
  '1M': { tf: '4h', limit: 180, yRange: '1mo', yInt: '1h' },
  '3M': { tf: '1d', limit: 90, yRange: '3mo', yInt: '1d' },
  '1Y': { tf: '1d', limit: 365, yRange: '1y', yInt: '1d' }
};
const TF_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

export class Market {
  constructor({ exchange = 'binance', fetchImpl = fetch } = {}) {
    this.fetch = fetchImpl;
    this.cache = new Map();
    this.setExchange(exchange);
  }
  setExchange(id) {
    if (this.exchangeId === id) return;
    this.exchangeId = id;
    const order = [id, 'binance', 'okx', 'kraken', 'coinbase', 'bybit'].filter((x, i, a) => a.indexOf(x) === i && ccxt[x]);
    this.exchanges = order.map((x) => new ccxt[x]({ enableRateLimit: true, timeout: 15000 }));
  }
  async #cached(key, ms, fn) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.value;
    const p = fn();
    this.cache.set(key, { at: Date.now(), value: p });
    try { const v = await p; this.cache.set(key, { at: Date.now(), value: v }); return v; }
    catch (e) { this.cache.delete(key); throw e; }
  }
  async #crypto(base, fn) {
    let last;
    for (const ex of this.exchanges) {
      try {
        if (!ex.markets) await ex.loadMarkets();
        const sym = ['USDT', 'USD', 'USDC'].map((q) => base + '/' + q).find((s) => ex.markets[s]);
        if (!sym) { last = new Error(`${base} is not listed on ${ex.id}`); continue; }
        return await fn(ex, sym);
      } catch (e) { last = e; }
    }
    throw last || new Error('no crypto exchange reachable');
  }
  async price(asset) {
    const a = typeof asset === 'string' ? resolveAsset(asset) : asset;
    return this.#cached('p:' + a.market + a.symbol, 10000, async () => {
      if (a.market === 'crypto') {
        return this.#crypto(a.symbol, async (ex, sym) => { const t = await ex.fetchTicker(sym); return { price: t.last ?? t.close, change24h: t.percentage, source: ex.id, symbol: sym, at: Date.now() }; });
      }
      const y = await this.#yahoo(a, '1d', '5m');
      return { price: y.price, change24h: y.prevClose ? ((y.price - y.prevClose) / y.prevClose) * 100 : null, source: 'yahoo', symbol: y.ysym, currency: y.currency, at: Date.now() };
    });
  }
  // candles as [{t, o, h, l, c, v}]
  async candles(asset, { range = '1W', timeframe, limit } = {}) {
    const a = typeof asset === 'string' ? resolveAsset(asset) : asset;
    const r = RANGES[range] || RANGES['1W'];
    const tf = timeframe || r.tf;
    const lim = limit || r.limit;
    return this.#cached(`c:${a.market}${a.symbol}:${tf}:${lim}:${timeframe ? '' : range}`, Math.min(60000, (TF_MS[tf] || 6e4) / 3), async () => {
      if (a.market === 'crypto') {
        return this.#crypto(a.symbol, async (ex, sym) => {
          const rows = await ex.fetchOHLCV(sym, tf, Date.now() - lim * (TF_MS[tf] || 36e5), lim);
          return rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
        });
      }
      const yInt = timeframe ? ({ '4h': '1h' }[tf] || tf) : r.yInt;
      const yRange = timeframe ? (TF_MS[yInt] <= 3e5 ? '5d' : TF_MS[yInt] <= 36e5 ? '1mo' : '1y') : r.yRange;
      const y = await this.#yahoo(a, yRange, yInt);
      return y.candles.slice(-lim);
    });
  }
  ysym(a) {
    if (a.market === 'forex') return a.symbol.replace('/', '') + '=X';
    return a.symbol.replace(/\//g, '-');
  }
  async #yahoo(a, range, interval) {
    const ysym = this.ysym(a);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?range=${range}&interval=${interval}&includePrePost=false`;
    const res = await this.fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 Tradeboard' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`price source answered ${res.status} for ${ysym}`);
    const j = await res.json();
    const r = j.chart?.result?.[0];
    if (!r) throw new Error(j.chart?.error?.description || `unknown symbol ${ysym}`);
    const q = r.indicators?.quote?.[0] || {};
    const candles = (r.timestamp || []).map((t, i) => ({ t: t * 1000, o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i], v: q.volume?.[i] })).filter((c) => c.c != null);
    return { ysym, price: r.meta?.regularMarketPrice ?? candles.at(-1)?.c, prevClose: r.meta?.chartPreviousClose ?? r.meta?.previousClose, currency: r.meta?.currency, candles };
  }
}

// ---- indicators ----
export function sma(values, n) {
  if (values.length < n) return null;
  return values.slice(-n).reduce((a, b) => a + b, 0) / n;
}
export function ema(values, n) {
  if (values.length < n) return null;
  const k = 2 / (n + 1);
  let e = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
export function rsi(values, n = 14) {
  if (values.length <= n) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) { const d = values[i] - values[i - 1]; if (d > 0) gain += d; else loss -= d; }
  gain /= n; loss /= n;
  for (let i = n + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}
