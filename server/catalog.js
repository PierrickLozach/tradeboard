// What the pickers list: assets with live prices, earnings calendar, news outlets, prediction
// markets, option chains, company filings and call transcripts. All free public endpoints.
import ccxt from 'ccxt';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const SEC_UA = 'Tradeboard (self-hosted trading board) contact@example.com';
const num = (s) => { if (s == null || s === '' || s === 'N/A') return null; const n = Number(String(s).replace(/[$,%\s]/g, '')); return isFinite(n) ? n : null; };

export const CRYPTO_NAMES = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', BNB: 'BNB', DOGE: 'Dogecoin', ADA: 'Cardano', TRX: 'TRON', AVAX: 'Avalanche', LINK: 'Chainlink', TON: 'Toncoin', SUI: 'Sui', DOT: 'Polkadot', LTC: 'Litecoin', BCH: 'Bitcoin Cash', NEAR: 'NEAR Protocol', UNI: 'Uniswap', APT: 'Aptos', HBAR: 'Hedera', PEPE: 'Pepe', SHIB: 'Shiba Inu', XLM: 'Stellar', ARB: 'Arbitrum', OP: 'Optimism', AAVE: 'Aave', INJ: 'Injective', ATOM: 'Cosmos', FIL: 'Filecoin', WIF: 'dogwifhat', ENA: 'Ethena', TAO: 'Bittensor', ONDO: 'Ondo', HYPE: 'Hyperliquid', RENDER: 'Render', FET: 'Artificial Superintelligence', POL: 'Polygon', ETC: 'Ethereum Classic', ICP: 'Internet Computer', BONK: 'Bonk', TRUMP: 'Official Trump' };
export const COMMODITIES = [['GC=F', 'Gold'], ['SI=F', 'Silver'], ['CL=F', 'Crude oil (WTI)'], ['BZ=F', 'Brent crude'], ['NG=F', 'Natural gas'], ['HG=F', 'Copper'], ['PL=F', 'Platinum'], ['PA=F', 'Palladium'], ['ZC=F', 'Corn'], ['ZW=F', 'Wheat'], ['ZS=F', 'Soybeans'], ['KC=F', 'Coffee'], ['CC=F', 'Cocoa'], ['SB=F', 'Sugar']];
export const INDEXES = [['^GSPC', 'S&P 500'], ['^IXIC', 'Nasdaq Composite'], ['^NDX', 'Nasdaq 100'], ['^DJI', 'Dow Jones'], ['^RUT', 'Russell 2000'], ['^VIX', 'VIX volatility'], ['^STOXX50E', 'Euro Stoxx 50'], ['^GDAXI', 'DAX'], ['^FCHI', 'CAC 40'], ['^FTSE', 'FTSE 100'], ['^N225', 'Nikkei 225'], ['^HSI', 'Hang Seng']];
export const FOREX = [['EUR/USD', 'Euro / US dollar'], ['GBP/USD', 'Pound / US dollar'], ['USD/JPY', 'US dollar / Yen'], ['USD/CHF', 'US dollar / Swiss franc'], ['AUD/USD', 'Australian dollar / US dollar'], ['USD/CAD', 'US dollar / Canadian dollar'], ['EUR/GBP', 'Euro / Pound'], ['EUR/CHF', 'Euro / Swiss franc']];

export const NEWS_OUTLETS = {
  bloomberg: { name: 'Bloomberg', site: 'bloomberg.com', feeds: ['https://feeds.bloomberg.com/markets/news.rss', 'https://feeds.bloomberg.com/technology/news.rss', 'https://feeds.bloomberg.com/politics/news.rss'] },
  reuters: { name: 'Reuters', site: 'reuters.com', feeds: [] },
  wsj: { name: 'The Wall Street Journal', site: 'wsj.com', feeds: ['https://feeds.a.dj.com/rss/RSSMarketsMain.xml', 'https://feeds.a.dj.com/rss/RSSWSJD.xml', 'https://feeds.a.dj.com/rss/RSSWorldNews.xml'] },
  ft: { name: 'Financial Times', site: 'ft.com', feeds: ['https://www.ft.com/rss/home'] },
  cnbc: { name: 'CNBC', site: 'cnbc.com', feeds: ['https://www.cnbc.com/id/100003114/device/rss/rss.html', 'https://www.cnbc.com/id/10000664/device/rss/rss.html', 'https://www.cnbc.com/id/19854910/device/rss/rss.html'] },
  ap: { name: 'Associated Press', site: 'apnews.com', feeds: [] }
};

export const ODDS_CATEGORIES = {
  trending: { label: 'Trending', poly: null, kalshi: null },
  economy: { label: 'Economy', poly: 'economy', kalshi: ['Economics'] },
  finance: { label: 'Finance', poly: 'finance', kalshi: ['Financials', 'Companies'] },
  tech: { label: 'Tech', poly: 'tech', kalshi: ['Science and Technology'] },
  crypto: { label: 'Crypto', poly: 'crypto', kalshi: ['Crypto'] },
  politics: { label: 'Politics', poly: 'politics', kalshi: ['Politics', 'Elections'] },
  world: { label: 'World', poly: 'world', kalshi: ['World'] },
  sports: { label: 'Sports', poly: 'sports', kalshi: ['Sports'] },
  culture: { label: 'Culture', poly: 'pop-culture', kalshi: ['Entertainment'] }
};

export class Catalog {
  constructor({ market, fetchImpl = fetch }) {
    this.market = market; this.fetch = fetchImpl; this.cache = new Map();
  }
  async #cached(key, ms, fn) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.value;
    const p = fn();
    this.cache.set(key, { at: Date.now(), value: p });
    try { const v = await p; this.cache.set(key, { at: Date.now(), value: v }); return v; }
    catch (e) { this.cache.delete(key); throw e; }
  }
  async json(url, headers = {}, what = 'source') {
    const r = await this.fetch(url, { headers: { 'user-agent': UA, accept: 'application/json', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`${what} answered ${r.status}`);
    return r.json();
  }
  async text(url, headers = {}, what = 'source') {
    const r = await this.fetch(url, { headers: { 'user-agent': UA, ...headers }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`${what} answered ${r.status}`);
    return r.text();
  }

  // ---------------------------------------------------------------- assets
  async assets(cat = 'stocks', q = '') {
    q = String(q || '').trim();
    if (cat === 'crypto') return this.#crypto(q);
    const fixed = { commodities: [COMMODITIES, 'commodity'], indexes: [INDEXES, 'index'], forex: [FOREX, 'forex'] }[cat];
    if (fixed) {
      const [list, market] = fixed;
      const ql = q.toLowerCase();
      const rows = list.filter(([s, n]) => !ql || s.toLowerCase().includes(ql) || n.toLowerCase().includes(ql)).map(([symbol, name]) => ({ symbol, name, market }));
      return this.#withPrices(rows);
    }
    if (!q) {
      return this.#cached('top-stocks', 60000, async () => {
        const j = await this.json('https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=40&offset=0&sortcolumn=marketCap&sortorder=desc', {}, 'Nasdaq');
        return (j.data?.table?.rows || []).map((r) => ({ symbol: r.symbol, name: cleanName(r.name), market: 'stock', price: num(r.lastsale), change: num(r.pctchange) }));
      });
    }
    const j = await this.#cached('ac:' + q.toLowerCase(), 300000, () => this.json(`https://api.nasdaq.com/api/autocomplete/slookup/10?search=${encodeURIComponent(q)}`, {}, 'Nasdaq'));
    const rows = (j.data || []).filter((x) => ['STOCKS', 'ETF'].includes(x.asset)).slice(0, 10).map((x) => ({ symbol: x.symbol, name: cleanName(x.name), market: 'stock', kind: x.asset === 'ETF' ? 'ETF' : undefined }));
    // an exact ticker first
    rows.sort((a, b) => (b.symbol === q.toUpperCase()) - (a.symbol === q.toUpperCase()));
    return this.#withPrices(rows);
  }
  async #crypto(q) {
    const ql = q.toLowerCase();
    let list = Object.entries(CRYPTO_NAMES).map(([symbol, name]) => ({ symbol, name, market: 'crypto' }));
    if (ql) {
      list = list.filter((x) => x.symbol.toLowerCase().includes(ql) || x.name.toLowerCase().includes(ql));
      if (!list.length && /^[a-z0-9]{2,10}$/i.test(q)) list = [{ symbol: q.toUpperCase(), name: q.toUpperCase(), market: 'crypto' }];
    }
    const tickers = await this.#cached('cx-tickers', 15000, async () => {
      const ex = (this.cx ||= new ccxt.binance({ enableRateLimit: true, timeout: 15000 }));
      return ex.fetchTickers(Object.keys(CRYPTO_NAMES).map((s) => s + '/USDT')).catch(() => ({}));
    });
    const rows = list.slice(0, 40).map((x) => { const t = tickers[x.symbol + '/USDT']; return { ...x, price: t?.last ?? null, change: t?.percentage ?? null }; });
    const missing = rows.filter((r) => r.price == null);
    if (missing.length) await this.#withPrices(missing);
    return rows;
  }
  async #withPrices(rows) {
    let i = 0;
    const work = async () => {
      while (i < rows.length) {
        const r = rows[i++];
        try { const p = await this.market.price({ symbol: r.symbol, market: r.market }); r.price = p.price; r.change = p.change24h; }
        catch { r.price = r.price ?? null; }
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    return rows;
  }

  // ---------------------------------------------------------------- earnings
  async earningsCalendar({ days = 10, q = '' } = {}) {
    const out = [];
    const d = new Date();
    for (let n = 0; out.length < 400 && n < days + 4; n++) {
      const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
      if (day.getDay() === 0 || day.getDay() === 6) continue;
      const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      const rows = await this.#cached('earn:' + iso, 3600000, async () => {
        const j = await this.json(`https://api.nasdaq.com/api/calendar/earnings?date=${iso}`, {}, 'Nasdaq');
        return (j.data?.rows || []).map((r) => ({ date: iso, symbol: r.symbol, name: r.name, time: r.time === 'time-after-hours' ? 'After the close' : r.time === 'time-pre-market' ? 'Before the open' : '', epsForecast: num(r.epsForecast), marketCap: num(r.marketCap) || 0, fiscalQuarter: r.fiscalQuarterEnding }));
      }).catch(() => []);
      out.push(...rows.sort((a, b) => b.marketCap - a.marketCap));
    }
    const ql = q.trim().toLowerCase();
    return ql ? out.filter((r) => r.symbol.toLowerCase().startsWith(ql) || r.name.toLowerCase().includes(ql)) : out;
  }
  async nextEarnings(symbol) {
    const list = await this.earningsCalendar({ days: 70 });
    return list.find((r) => r.symbol === symbol.toUpperCase()) || null;
  }
  // last reported quarters: [{date, eps, consensus, surprisePct, quarter}]
  async earningsHistory(symbol) {
    return this.#cached('surp:' + symbol, 300000, async () => {
      const j = await this.json(`https://api.nasdaq.com/api/company/${encodeURIComponent(symbol)}/earnings-surprise`, {}, 'Nasdaq');
      return (j.data?.earningsSurpriseTable?.rows || []).map((r) => ({ date: Date.parse(r.dateReported), eps: num(r.eps), consensus: num(r.consensusForecast), surprisePct: num(r.percentageSurprise), quarter: r.fiscalQtrEnd }));
    });
  }
  // newest earnings press releases (SEC 8-K item 2.02), instantly published
  async earningsFilings(symbol) {
    const cik = await this.cik(symbol);
    const j = await this.#cached('sec:' + cik, 60000, () => this.json(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`, { 'user-agent': SEC_UA }, 'SEC'));
    const f = j.filings?.recent || {};
    const out = [];
    for (let i = 0; i < (f.form || []).length && out.length < 4; i++) {
      if (!/^8-K/.test(f.form[i]) || !String(f.items[i] || '').includes('2.02')) continue;
      const acc = f.accessionNumber[i];
      out.push({ id: acc, at: Date.parse(f.acceptanceDateTime[i]) || Date.parse(f.filingDate[i]), url: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${f.primaryDocument[i]}`, folder: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/` });
    }
    return out;
  }
  async filingText(filing) {
    return this.#cached('ftext:' + filing.id, 86400000, async () => {
      let url = filing.url;
      try {
        const idx = await this.json(filing.folder + 'index.json', { 'user-agent': SEC_UA }, 'SEC');
        const primary = filing.url.split('/').pop();
        const docs = (idx.directory?.item || []).filter((x) => /\.html?$/i.test(x.name) && x.name !== primary && !/^R\d+\.htm|index/i.test(x.name));
        const ex = docs.find((x) => /ex-?99[._-]?0?1|ex991|press|pr\.htm|release/i.test(x.name)) || docs.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0))[0];
        if (ex) url = filing.folder + ex.name;
      } catch {}
      const text = htmlText(await this.text(url, { 'user-agent': SEC_UA }, 'SEC')).replace(/^(?:\s*(?:EX-\d+(?:\.\d+)?|\d{1,3}|[\w.-]+\.html?|Document|Exhibit \d+(?:\.\d+)?)\s*(?:\n|$))+/i, '');
      return { url, text: text.slice(0, 30000) };
    });
  }
  async cik(symbol) {
    const map = await this.#cached('sec-tickers', 86400000, async () => {
      const j = await this.json('https://www.sec.gov/files/company_tickers.json', { 'user-agent': SEC_UA }, 'SEC');
      return Object.fromEntries(Object.values(j).map((x) => [x.ticker, x.cik_str]));
    });
    const c = map[symbol.toUpperCase()] || map[symbol.toUpperCase().replace('.', '-')];
    if (!c) throw new Error(`${symbol} is not a US-listed company with SEC filings`);
    return c;
  }
  // earnings call transcripts published by The Motley Fool
  async transcripts(symbol) {
    const sym = symbol.toLowerCase();
    return this.#cached('tr:' + sym, 300000, async () => {
      const links = new Set();
      for (const ex of ['nasdaq', 'nyse', 'nysemkt']) {
        try {
          const h = await this.text(`https://www.fool.com/quote/${ex}/${sym}/`, {}, 'fool.com');
          for (const m of h.matchAll(/(\/earnings\/call-transcripts\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/)/g)) if (m[1].includes(`-${sym}-`)) links.add(m[1]);
          if (links.size) break;
        } catch {}
      }
      return [...links].map((p) => { const [, y, mo, d] = p.match(/(\d{4})\/(\d{2})\/(\d{2})/); return { id: p, url: 'https://www.fool.com' + p, at: Date.parse(`${y}-${mo}-${d}T12:00:00Z`), title: p.split('/').filter(Boolean).pop().replace(/-/g, ' ') }; }).sort((a, b) => b.at - a.at);
    });
  }
  async transcriptText(t) {
    return this.#cached('trt:' + t.id, 86400000, async () => {
      const h = await this.text(t.url, {}, 'fool.com');
      const body = h.match(/class="article-body"[^>]*>([\s\S]*?)<\/article>/)?.[1] || h;
      return htmlText(body);
    });
  }

  // ---------------------------------------------------------------- prediction markets
  async odds({ venue = 'polymarket', cat = 'trending', q = '' } = {}) {
    if (venue === 'kalshi') return this.#kalshi(cat, q);
    const c = ODDS_CATEGORIES[cat] || ODDS_CATEGORIES.trending;
    const events = await this.#cached(`pm:${cat}:${q}`, 60000, async () => {
      if (q) { const j = await this.json(`https://gamma-api.polymarket.com/public-search?q=${encodeURIComponent(q)}&limit_per_type=12&events_status=active`, {}, 'Polymarket'); return j.events || []; }
      return this.json(`https://gamma-api.polymarket.com/events?limit=25&closed=false&active=true&order=volume24hr&ascending=false${c.poly ? '&tag_slug=' + c.poly : ''}`, {}, 'Polymarket');
    });
    return events.filter((e) => !e.closed).map((e) => ({
      venue: 'polymarket', event: e.title, eventId: e.id, url: `https://polymarket.com/event/${e.slug}`, endDate: e.endDate,
      markets: (e.markets || []).filter((m) => !m.closed && m.active !== false).map((m) => polyMarket(m)).sort((a, b) => b.chance - a.chance).slice(0, 8)
    })).filter((e) => e.markets.length);
  }
  async #kalshi(cat, q) {
    const c = ODDS_CATEGORIES[cat] || ODDS_CATEGORIES.trending;
    const events = await this.#cached('kalshi-events', 120000, async () => {
      const all = [];
      let cursor = '';
      for (let page = 0; page < 3; page++) {
        const j = await this.json(`https://api.elections.kalshi.com/trade-api/v2/events?limit=200&status=open&with_nested_markets=true${cursor ? '&cursor=' + cursor : ''}`, {}, 'Kalshi');
        all.push(...(j.events || []));
        if (!j.cursor) break;
        cursor = j.cursor;
      }
      return all;
    });
    const ql = q.trim().toLowerCase();
    return events.filter((e) => (!c.kalshi || c.kalshi.includes(e.category)) && (!ql || (e.title + ' ' + (e.sub_title || '')).toLowerCase().includes(ql)))
      .map((e) => ({ venue: 'kalshi', event: e.title, eventId: e.event_ticker, url: `https://kalshi.com/markets/${String(e.series_ticker || e.event_ticker).toLowerCase()}`, markets: (e.markets || []).filter((m) => m.status === 'active').map(kalshiMarket).sort((a, b) => b.volume - a.volume).slice(0, 8) }))
      .filter((e) => e.markets.length)
      .sort((a, b) => b.markets.reduce((s, m) => s + m.volume, 0) - a.markets.reduce((s, m) => s + m.volume, 0))
      .slice(0, 25);
  }
  // current probability (0-1) of one outcome
  async oddsNow({ venue, marketId, outcome = 'Yes' }) {
    if (venue === 'kalshi') {
      const j = await this.json(`https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(marketId)}`, {}, 'Kalshi');
      const m = kalshiMarket(j.market);
      return { chance: outcome === 'No' ? 1 - m.chance : m.chance, closed: j.market.status !== 'active', result: j.market.result, title: m.question };
    }
    const m = await this.json(`https://gamma-api.polymarket.com/markets/${encodeURIComponent(marketId)}`, {}, 'Polymarket');
    const pm = polyMarket(m);
    const i = Math.max(0, pm.outcomes.indexOf(outcome));
    return { chance: pm.prices[i], closed: !!m.closed, title: pm.question };
  }

  // ---------------------------------------------------------------- option chains
  async optionChain(asset) {
    if (asset.market === 'crypto') return this.#deribitChain(asset.symbol);
    const sym = asset.market === 'index' ? { '^GSPC': '_SPX', '^SPX': '_SPX', '^NDX': '_NDX', '^RUT': '_RUT', '^VIX': '_VIX', '^DJI': '_DJX' }[asset.symbol] : asset.symbol.replace(/-/g, '.');
    if (!sym) throw new Error(`No listed options for ${asset.symbol}`);
    return this.#cached('oc:' + sym, 60000, async () => {
      const j = await this.json(`https://cdn.cboe.com/api/global/delayed_quotes/options/${encodeURIComponent(sym)}.json`, { referer: 'https://www.cboe.com/', origin: 'https://www.cboe.com' }, 'CBOE');
      const rows = [];
      for (const o of j.data?.options || []) {
        const m = o.option.match(/^([A-Z.]+?)(\d{6})([CP])(\d{8})$/);
        if (!m) continue;
        const [, root, ymd, cp, k] = m;
        rows.push({ id: o.option, root, expiry: `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}`, right: cp === 'C' ? 'call' : 'put', strike: Number(k) / 1000, bid: o.bid, ask: o.ask, last: o.last_trade_price, iv: o.iv, delta: o.delta, oi: o.open_interest, volume: o.volume, multiplier: 100 });
      }
      return { underlying: asset.symbol, underlyingPrice: j.data?.current_price ?? j.data?.close, source: 'CBOE (15-min delayed)', contracts: rows };
    });
  }
  async #deribitChain(base) {
    if (!['BTC', 'ETH', 'SOL', 'XRP', 'BNB'].includes(base)) throw new Error(`No listed options for ${base} (Deribit lists BTC, ETH, SOL, XRP, BNB)`);
    return this.#cached('db:' + base, 30000, async () => {
      const settle = ['BTC', 'ETH'].includes(base) ? base : 'USDC';
      const j = await this.json(`https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${settle}&kind=option`, {}, 'Deribit');
      const rows = [];
      let under = null;
      for (const o of j.result || []) {
        const m = o.instrument_name.match(/^([A-Z]+)(?:_USDC)?-(\d{1,2})([A-Z]{3})(\d{2})-([\dd.]+)-([CP])$/);
        if (!m || m[1] !== base) continue;
        const [, , d, mon, yy, k, cp] = m;
        const expiry = new Date(Date.UTC(2000 + Number(yy), 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(mon) / 3, Number(d), 8)).toISOString().slice(0, 10);
        const u = o.underlying_price || o.estimated_delivery_price;
        under ||= o.estimated_delivery_price || u;
        const inBase = settle !== 'USDC';
        const px = (v) => (v == null ? null : inBase ? v * u : v);
        rows.push({ id: o.instrument_name, root: base, expiry, right: cp === 'C' ? 'call' : 'put', strike: Number(k.replace('d', '.')), bid: px(o.bid_price), ask: px(o.ask_price), mark: px(o.mark_price), iv: o.mark_iv, oi: o.open_interest, volume: o.volume, multiplier: 1 });
      }
      return { underlying: base, underlyingPrice: under, source: 'Deribit', contracts: rows };
    });
  }
  // choose one contract: expiry as {days} (nearest on/after) or {date}; strike as atm / otm% / itm% / fixed / delta
  async pickOption(asset, { right = 'call', expiryDays = 30, expiry, strikeMode = 'atm', strikeValue } = {}) {
    const chain = await this.optionChain(asset);
    const list = chain.contracts.filter((c) => c.right === right);
    if (!list.length) throw new Error(`No ${right} options found for ${asset.symbol}`);
    const expiries = [...new Set(list.map((c) => c.expiry))].sort();
    let exp = expiry && expiries.includes(expiry) ? expiry : null;
    if (!exp) {
      const target = Date.now() + (Number(expiryDays) || 0) * 864e5;
      exp = expiries.find((e) => Date.parse(e + 'T21:00:00Z') >= target) || expiries.at(-1);
    }
    const S = chain.underlyingPrice;
    const atExp = list.filter((c) => c.expiry === exp && (c.ask > 0 || c.mark > 0));
    if (!atExp.length) throw new Error(`No priced ${right} options on ${exp}`);
    let target = S;
    const v = Number(strikeValue) || 0;
    if (strikeMode === 'otm') target = right === 'call' ? S * (1 + v / 100) : S * (1 - v / 100);
    if (strikeMode === 'itm') target = right === 'call' ? S * (1 - v / 100) : S * (1 + v / 100);
    if (strikeMode === 'fixed') target = v;
    let best;
    if (strikeMode === 'delta' && atExp.some((c) => c.delta != null)) {
      const want = (right === 'call' ? 1 : -1) * Math.abs(v || 0.5);
      best = atExp.filter((c) => c.delta != null).sort((a, b) => Math.abs(a.delta - want) - Math.abs(b.delta - want))[0];
    } else best = atExp.sort((a, b) => Math.abs(a.strike - target) - Math.abs(b.strike - target))[0];
    return { ...best, underlyingPrice: S, source: chain.source };
  }
  async optionQuote(asset, id) {
    const chain = await this.optionChain(asset);
    const c = chain.contracts.find((x) => x.id === id);
    if (!c) return null;
    const mid = c.bid > 0 && c.ask > 0 ? (c.bid + c.ask) / 2 : c.mark ?? c.last ?? c.bid ?? 0;
    return { ...c, mid, underlyingPrice: chain.underlyingPrice };
  }

  // ---------------------------------------------------------------- logos
  async logo(market, symbol) {
    return this.#cached(`logo:${market}:${symbol}`, 86400000, async () => {
      const s = symbol.toUpperCase().replace(/[^A-Z0-9.-]/g, '');
      const url = market === 'crypto' ? `https://assets.coincap.io/assets/icons/${s.toLowerCase()}@2x.png` : market === 'stock' ? `https://financialmodelingprep.com/image-stock/${s}.png` : null;
      if (!url) return null;
      const r = await this.fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10000) });
      const type = r.headers.get('content-type') || '';
      if (!r.ok || !/^image\//.test(type)) return null;
      const buf = Buffer.from(await r.arrayBuffer());
      return buf.length > 100 && buf.length < 300000 ? { type, buf } : null;
    });
  }
}

function polyMarket(m) {
  let outcomes = [], prices = [];
  try { outcomes = JSON.parse(m.outcomes || '[]'); prices = JSON.parse(m.outcomePrices || '[]').map(Number); } catch {}
  const yes = prices[0] ?? m.lastTradePrice ?? 0;
  return { venue: 'polymarket', id: String(m.id), question: m.question, label: m.groupItemTitle || m.question, outcomes, prices, chance: yes, endDate: m.endDate, volume: Number(m.volume24hr || m.volumeNum || 0) };
}
function kalshiMarket(m) {
  const bid = num(m.yes_bid_dollars), ask = num(m.yes_ask_dollars), last = num(m.last_price_dollars);
  const yes = last ?? (bid != null && ask != null ? (bid + ask) / 2 : bid ?? 0);
  return { venue: 'kalshi', id: m.ticker, question: m.title, label: m.yes_sub_title || m.subtitle || m.title, outcomes: ['Yes', 'No'], prices: [yes, 1 - yes], chance: yes, endDate: m.close_time, volume: Number(m.volume_24h ?? m.volume ?? 0) };
}
const cleanName = (n) => String(n || '').replace(/\s+(Common Stock|Class [A-C] Common Stock|Class [A-C] Ordinary Shares|Ordinary Shares|American Depositary Shares.*|Common Shares|Inc\.? Common Stock)$/i, '').replace(/,? Inc\.?$/, '').trim();
export function htmlText(h) {
  return String(h).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/h\d>|<\/li>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
