// Price sources for non-crypto assets, tried in order until one answers.
//   Yahoo Finance (everything; rate-limits some networks with 429 → paused 10 min)
//   Nasdaq (US stocks, ETFs, Nasdaq indexes)   CBOE (US indexes: S&P 500, Dow, Russell, VIX)
//   exchange perpetuals (gold, silver, oil, gas, copper)   ECB rates via Frankfurter (forex, daily)
// Each returns { price, prevClose, currency, candles:[{t,o,h,l,c,v}], source }.
import ccxt from 'ccxt';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const num = (s) => (s == null ? null : Number(String(s).replace(/[$,%\s]/g, '')) || (String(s).match(/^-?0(\.0+)?$/) ? 0 : null));

export const INDEX_CBOE = { '^GSPC': '_SPX', '^SPX': '_SPX', '^DJI': '_DJI', '^RUT': '_RUT', '^VIX': '_VIX', '^NDX': '_NDX', '^XSP': '_XSP', '^OEX': '_OEX' };
export const INDEX_NASDAQ = { '^IXIC': 'COMP', '^NDX': 'NDX' };
export const COMMODITY_PERP = { 'GC=F': 'XAU', 'SI=F': 'XAG', 'CL=F': 'CL', 'NG=F': 'NATGAS', 'HG=F': 'COPPER' };

export class PriceSources {
  constructor(fetchImpl = fetch) {
    this.fetch = fetchImpl;
    this.yahooPausedUntil = 0;
  }
  async #get(url, headers = {}, what = 'source') {
    const r = await this.fetch(url, { headers: { 'user-agent': UA, accept: 'application/json, */*', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw Object.assign(new Error(`${what} answered ${r.status}`), { status: r.status });
    return r.json();
  }

  // range: '1d' | '5d' | '1mo' | '3mo' | '1y'; interval: '1m' '5m' '15m' '30m' '1h' '1d'
  async quote(a, { range = '1d', interval = '5m', light = false } = {}) {
    const errors = [];
    for (const src of this.order(a)) {
      try { return await this[src](a, light ? 'none' : range, interval); }
      catch (e) { errors.push(`${src}: ${e.message}`); }
    }
    throw new Error(`no price for ${a.symbol} (${errors.join('; ')})`);
  }
  order(a) {
    const yahooOk = Date.now() >= this.yahooPausedUntil;
    const list = [];
    if (a.market === 'stock') list.push('nasdaq', 'cboe');
    if (a.market === 'index') { if (INDEX_CBOE[a.symbol]) list.push('cboe'); if (INDEX_NASDAQ[a.symbol]) list.push('nasdaq'); }
    if (a.market === 'commodity' && COMMODITY_PERP[a.symbol]) list.push('perp');
    if (a.market === 'forex') list.push('ecb');
    // Yahoo first when it is not paused: it has everything, with history
    return yahooOk ? ['yahoo', ...list] : [...list, 'yahoo'];
  }

  async yahoo(a, range, interval) {
    if (Date.now() < this.yahooPausedUntil) throw new Error('paused after a rate limit');
    const ysym = a.market === 'forex' ? a.symbol.replace('/', '') + '=X' : a.symbol.replace(/\//g, '-');
    let j;
    try { j = await this.#get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?range=${range}&interval=${interval}&includePrePost=false`, {}, 'Yahoo'); }
    catch (e) { if (e.status === 429) this.yahooPausedUntil = Date.now() + 10 * 60000; throw e; }
    const r = j.chart?.result?.[0];
    if (!r) throw new Error(j.chart?.error?.description || `unknown symbol ${ysym}`);
    const q = r.indicators?.quote?.[0] || {};
    const candles = (r.timestamp || []).map((t, i) => ({ t: t * 1000, o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i], v: q.volume?.[i] })).filter((c) => c.c != null);
    return { price: r.meta?.regularMarketPrice ?? candles.at(-1)?.c, prevClose: r.meta?.chartPreviousClose ?? r.meta?.previousClose, currency: r.meta?.currency, name: r.meta?.longName || r.meta?.shortName, candles, source: 'yahoo' };
  }

  async nasdaq(a, range) {
    const isIndex = a.market === 'index';
    const sym = isIndex ? INDEX_NASDAQ[a.symbol] : a.symbol.replace(/-/g, '.');
    if (!sym) throw new Error('not on Nasdaq');
    let cls = isIndex ? 'index' : 'stocks';
    let info = await this.#get(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/info?assetclass=${cls}`, {}, 'Nasdaq');
    if (!info.data && !isIndex) { cls = 'etf'; info = await this.#get(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/info?assetclass=etf`, {}, 'Nasdaq'); }
    if (!info.data) throw new Error(info.status?.bCodeMessage?.[0]?.errorMessage || 'unknown symbol');
    const p = info.data.primaryData;
    const price = num(p.lastSalePrice);
    const prevClose = price != null && num(p.netChange) != null ? price - num(p.netChange) : null;
    let candles = [];
    if (range !== 'none') try {
      if (range === '1d') {
        const ch = await this.#get(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/chart?assetclass=${cls}`, {}, 'Nasdaq');
        candles = (ch.data?.chart || []).map((x) => ({ t: x.x, o: x.y, h: x.y, l: x.y, c: x.y }));
      } else {
        const days = { '5d': 10, '1mo': 35, '3mo': 95, '1y': 370 }[range] || 35;
        const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
        const h = await this.#get(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/historical?assetclass=${cls}&fromdate=${from}&limit=400`, {}, 'Nasdaq');
        candles = (h.data?.tradesTable?.rows || []).map((r) => ({ t: Date.parse(r.date + ' 16:00 EST'), o: num(r.open), h: num(r.high), l: num(r.low), c: num(r.close), v: num(r.volume) })).filter((c) => c.c != null).reverse();
      }
    } catch {}
    return { price, prevClose, currency: 'USD', name: info.data.companyName, candles, source: 'nasdaq' };
  }

  async cboe(a, range) {
    const sym = a.market === 'index' ? INDEX_CBOE[a.symbol] : a.symbol;
    if (!sym) throw new Error('not on CBOE');
    const h = { referer: 'https://www.cboe.com/', origin: 'https://www.cboe.com' };
    const q = await this.#get(`https://cdn.cboe.com/api/global/delayed_quotes/quotes/${sym}.json`, h, 'CBOE');
    const d = q.data;
    let candles = [];
    if (range !== 'none') try {
      if (range === '1d') {
        const ch = await this.#get(`https://cdn.cboe.com/api/global/delayed_quotes/charts/intraday/${sym}.json`, h, 'CBOE');
        candles = (ch.data || []).map((x) => ({ t: Date.parse(x.datetime + '-05:00'), o: x.price.open, h: x.price.high, l: x.price.low, c: x.price.close }));
      } else {
        const ch = await this.#get(`https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/${sym}.json`, h, 'CBOE');
        const days = { '5d': 7, '1mo': 31, '3mo': 92, '1y': 366 }[range] || 31;
        const cut = Date.now() - days * 864e5;
        candles = (ch.data || []).map((x) => ({ t: Date.parse(x.date + 'T21:00:00Z'), o: +x.open, h: +x.high, l: +x.low, c: +x.close })).filter((c) => c.t >= cut);
      }
    } catch {}
    return { price: d.current_price, prevClose: d.prev_day_close ?? d.close - d.price_change, currency: 'USD', candles, source: 'cboe' };
  }

  async perp(a, range, interval) {
    const base = COMMODITY_PERP[a.symbol];
    if (!base) throw new Error('no perpetual for this commodity');
    for (const id of ['binanceusdm', 'bitget', 'blofin']) {
      try {
        this.perps ||= {};
        const ex = (this.perps[id] ||= new ccxt[id]({ enableRateLimit: true, timeout: 15000 }));
        if (!ex.markets) await ex.loadMarkets();
        const sym = `${base}/USDT:USDT`;
        if (!ex.markets[sym]) continue;
        const t = await ex.fetchTicker(sym);
        const tf = range === '1d' ? '15m' : range === '5d' ? '1h' : range === '1mo' ? '4h' : '1d';
        const rows = range === 'none' ? [] : await ex.fetchOHLCV(sym, tf, undefined, range === '1d' ? 96 : range === '5d' ? 120 : range === '1mo' ? 180 : 365).catch(() => []);
        return { price: t.last, prevClose: t.open, currency: 'USD', candles: rows.map(([t2, o, h, l, c, v]) => ({ t: t2, o, h, l, c, v })), source: `${id} ${sym}` };
      } catch {}
    }
    throw new Error('no exchange answered');
  }

  async ecb(a, range) {
    const [b, q] = a.symbol.split('/');
    const days = { none: 7, '1d': 7, '5d': 10, '1mo': 35, '3mo': 95, '1y': 370 }[range] || 35;
    const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
    const j = await this.#get(`https://api.frankfurter.dev/v1/${from}..?base=${b}&symbols=${q}`, {}, 'ECB rates');
    const rows = Object.entries(j.rates || {}).map(([d, r]) => ({ t: Date.parse(d + 'T16:00:00Z'), c: r[q] })).filter((x) => x.c);
    if (!rows.length) throw new Error('no rate');
    const candles = rows.map((x) => ({ ...x, o: x.c, h: x.c, l: x.c }));
    return { price: rows.at(-1).c, prevClose: rows.at(-2)?.c, currency: q, candles, source: 'ECB (daily)' };
  }
}
