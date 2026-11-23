import { readText } from '../limits.js';
// History for backtests: candles from exchanges and price sources, and the posts, articles,
// filings and odds of a past window. Posts read from paid APIs are cached on disk, so running
// the same window again costs nothing.
import fs from 'node:fs';
import path from 'node:path';
import ccxt from 'ccxt';
import { parseTelegram, parseFeed } from '../signals/sources.js';
import { NEWS_OUTLETS } from '../catalog.js';
import { COMMODITY_PERP, INDEX_CBOE } from '../market/sources.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
export const TF_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
const X_POST_PRICE = 0.005, TWAPI_POST_PRICE = 0.00015;

export class HistoryError extends Error {}

async function getJson(fetchImpl, url, headers = {}, what = 'source') {
  const r = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'application/json', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 402) throw new HistoryError(`${what}: no credit left (402)`);
  if (r.status === 429) throw Object.assign(new HistoryError(`${what}: rate limit`), { rate: true });
  if (!r.ok) throw new HistoryError(`${what} answered ${r.status}${j.detail || j.message || j.error ? ': ' + (j.detail || j.message || j.error) : ''}`);
  return j;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ candles
// [{t,o,h,l,c,v}] from `from` to `to` at timeframe tf. Returns {candles, source, tf}.
const exchanges = {};
const ex = (id) => (exchanges[id] ||= new ccxt[id]({ enableRateLimit: true, timeout: 30000 }));

export async function candleHistory(asset, from, to, tf, { fetchImpl = fetch, preferExchange = 'binance' } = {}) {
  const errors = [];
  if (asset.market === 'crypto') {
    for (const id of [preferExchange, 'binance', 'okx', 'bybit', 'kraken'].filter((x, i, a) => a.indexOf(x) === i && ccxt[x])) {
      try {
        const e = ex(id);
        if (!e.markets) await e.loadMarkets();
        const sym = ['USDT', 'USD', 'USDC'].map((q) => `${asset.symbol}/${q}`).find((s) => e.markets[s]) || [`${asset.symbol}/USDT:USDT`].find((s) => e.markets[s]);
        if (!sym) { errors.push(`${id}: not listed`); continue; }
        const c = await ccxtHistory(e, sym, tf, from, to);
        if (c.length) return { candles: c, source: `${e.name} ${sym}`, tf };
      } catch (err) { errors.push(`${id}: ${err.message.slice(0, 80)}`); }
    }
  }
  if (asset.market === 'commodity' && COMMODITY_PERP[asset.symbol]) {
    for (const id of ['binanceusdm', 'bitget', 'blofin']) {
      try {
        const e = ex(id);
        if (!e.markets) await e.loadMarkets();
        const sym = `${COMMODITY_PERP[asset.symbol]}/USDT:USDT`;
        if (!e.markets[sym]) continue;
        const c = await ccxtHistory(e, sym, tf, from, to);
        if (c.length) return { candles: c, source: `${e.name} ${sym} (perpetual)`, tf };
      } catch (err) { errors.push(`${id}: ${err.message.slice(0, 80)}`); }
    }
  }
  if (asset.market !== 'crypto') {
    // Yahoo: 5m/15m for the last 60 days, 1h for 2 years, then daily
    const days = (Date.now() - from) / 864e5;
    const yTf = days <= 59 ? (TF_MS[tf] <= 3e5 ? '5m' : TF_MS[tf] <= 9e5 ? '15m' : '1h') : days <= 729 ? '1h' : '1d';
    try {
      const ysym = asset.market === 'forex' ? asset.symbol.replace('/', '') + '=X' : asset.symbol.replace(/\//g, '-');
      const j = await getJson(fetchImpl, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?period1=${Math.floor(from / 1000)}&period2=${Math.ceil(to / 1000)}&interval=${yTf === '1h' ? '60m' : yTf}`, {}, 'Yahoo');
      const r = j.chart?.result?.[0];
      const q = r?.indicators?.quote?.[0] || {};
      const c = (r?.timestamp || []).map((t, i) => ({ t: t * 1000, o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i], v: q.volume?.[i] })).filter((x) => x.c != null);
      if (c.length) return { candles: c, source: 'Yahoo Finance', tf: yTf };
    } catch (err) { errors.push(`Yahoo: ${err.message}`); }
    // daily fallbacks
    try {
      if (asset.market === 'index' && INDEX_CBOE[asset.symbol]) {
        const j = await getJson(fetchImpl, `https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/${INDEX_CBOE[asset.symbol]}.json`, { referer: 'https://www.cboe.com/' }, 'CBOE');
        const c = (j.data || []).map((x) => ({ t: Date.parse(x.date + 'T14:30:00Z'), o: +x.open || +x.close, h: +x.high || +x.close, l: +x.low || +x.close, c: +x.close })).filter((x) => x.t >= from - 864e5 && x.t <= to);
        if (c.length) return { candles: c, source: 'CBOE (daily)', tf: '1d' };
      }
      if (asset.market === 'stock') {
        const f = new Date(from - 3 * 864e5).toISOString().slice(0, 10), tt = new Date(to).toISOString().slice(0, 10);
        for (const cls of ['stocks', 'etf']) {
          const j = await getJson(fetchImpl, `https://api.nasdaq.com/api/quote/${encodeURIComponent(asset.symbol)}/historical?assetclass=${cls}&fromdate=${f}&todate=${tt}&limit=2000`, {}, 'Nasdaq');
          const n = (s) => Number(String(s).replace(/[$,]/g, ''));
          const c = (j.data?.tradesTable?.rows || []).map((r) => ({ t: Date.parse(r.date + ' 09:30 EST'), o: n(r.open), h: n(r.high), l: n(r.low), c: n(r.close), v: n(r.volume) })).filter((x) => x.c).reverse();
          if (c.length) return { candles: c, source: 'Nasdaq (daily)', tf: '1d' };
        }
      }
      if (asset.market === 'forex') {
        const [b, q] = asset.symbol.split('/');
        const j = await getJson(fetchImpl, `https://api.frankfurter.dev/v1/${new Date(from - 5 * 864e5).toISOString().slice(0, 10)}..${new Date(to).toISOString().slice(0, 10)}?base=${b}&symbols=${q}`, {}, 'ECB');
        const c = Object.entries(j.rates || {}).map(([d, r]) => ({ t: Date.parse(d + 'T15:00:00Z'), o: r[q], h: r[q], l: r[q], c: r[q] }));
        if (c.length) return { candles: c, source: 'ECB rates (daily)', tf: '1d' };
      }
    } catch (err) { errors.push(err.message); }
  }
  throw new HistoryError(`No price history for ${asset.symbol} (${errors.join('; ') || 'no source'})`);
}

async function ccxtHistory(e, sym, tf, from, to) {
  const out = [];
  let since = from;
  const step = TF_MS[tf];
  for (let i = 0; i < 400 && since < to; i++) {
    const rows = await e.fetchOHLCV(sym, tf, since, 1000);
    if (!rows.length) break;
    for (const [t, o, h, l, c, v] of rows) if (t >= from && t < to && (!out.length || t > out.at(-1).t)) out.push({ t, o, h, l, c, v });
    const last = rows.at(-1)[0];
    if (last + step <= since) break;
    since = last + step;
  }
  return out;
}

// ------------------------------------------------------------------ posts
// A small disk cache per account: {posts: {id: item}, ranges: [[from, to]]}
function cacheFile(dir, key) { return path.join(dir, key.replace(/[^a-z0-9_.-]/gi, '_') + '.json'); }
function readCache(dir, key) { try { return JSON.parse(fs.readFileSync(cacheFile(dir, key), 'utf8')); } catch { return { posts: {}, ranges: [] }; } }
function writeCache(dir, key, c) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(cacheFile(dir, key), JSON.stringify(c), { mode: 0o600 }); }
// the parts of [from, to] not covered yet (only those are fetched)
export function gaps(ranges, from, to) {
  const out = [];
  let cur = from;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (b <= cur) continue;
    if (a >= to) break;
    if (a > cur) out.push([cur, Math.min(a, to)]);
    cur = Math.max(cur, b);
    if (cur >= to) break;
  }
  if (cur < to) out.push([cur, to]);
  return out.filter(([a, b]) => b - a > 1000);
}
function addRange(ranges, from, to) {
  const all = [...ranges, [from, to]].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const r of all) { if (out.length && r[0] <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], r[1]); else out.push([...r]); }
  return out;
}

// returns { items (oldest first), notes, cost, fetched }
export async function postHistory(cfg, from, to, { fetchImpl = fetch, blockFetch = null, x = {}, cacheDir, maxPosts = 400, onProgress = () => {}, offline = false } = {}) {
  const notes = [];
  let cost = 0, fetched = 0;
  const kind = cfg.kind;
  let items = [];
  if (kind === 'x') {
    const handles = [...new Set((cfg.handles?.length ? cfg.handles : [cfg.handle]).filter(Boolean))];
    let src = x.source || (x.bearerToken ? 'xapi' : x.twitterapiKey ? 'twitterapiio' : null);
    if (offline) {
      // the saved posts of any source will do
      src = ['xapi', 'twitterapiio'].find((s2) => fs.existsSync(cacheFile(cacheDir, `x-${s2}-${String(handles[0]).toLowerCase()}`))) || src || 'xapi';
    } else if (!src || (src === 'xapi' && !x.bearerToken) || (src === 'twitterapiio' && !x.twitterapiKey)) throw new HistoryError('Reading past X posts needs an X API bearer token or a twitterapi.io key (Settings → Data sources)');
    for (const h of handles) {
      const key = `x-${src}-${h.toLowerCase()}`;
      const cache = readCache(cacheDir, key);
      const todo = gaps(cache.ranges, from, to);
      if (todo.length && offline) {
        const missing = todo.reduce((n, [a, b]) => n + (b - a), 0) / 864e5;
        notes.push(`@${h}: only the posts already downloaded were used (no X request); ${missing >= 1 ? Math.round(missing) + ' day(s)' : Math.round(missing * 24) + ' hour(s)'} of the period had never been downloaded, so posts from then are missing`);
      } else if (!todo.length && offline) notes.push(`@${h}: posts read from the local copy, no X request`);
      if (todo.length && !offline) {
        onProgress(`Reading @${h}'s posts from X…`);
        let left = maxPosts;
        for (const [a, b] of todo.reverse()) {
          if (left <= 0) break;
          const got = src === 'xapi' ? await xApiHistory(h, a, b, fetchImpl, x.bearerToken, left) : await twapiHistory(h, a, b, fetchImpl, x.twitterapiKey, left);
          for (const p of got.items) cache.posts[p.id] = p;
          if (!got.truncated) cache.ranges = addRange(cache.ranges, a, b);
          cache.userId = got.userId || cache.userId;
          writeCache(cacheDir, key, cache);
          fetched += got.items.length; left -= got.items.length;
          cost += src === 'xapi' ? got.items.length * X_POST_PRICE + (got.lookups || 0) * 0.01 : Math.max(got.pages, got.items.length) * TWAPI_POST_PRICE;
          if (got.truncated) notes.push(`@${h}: stopped at ${maxPosts} posts (the limit set for this backtest); older posts in the window were not read`);
        }
        if (todo.length && Object.values(cache.posts).some((p) => p.at >= from && p.at <= to) && fetched < Object.values(cache.posts).filter((p) => p.at >= from && p.at <= to).length) notes.push(`@${h}: the rest of the posts came from the local cache, no X cost`);
      } else if (!offline) notes.push(`@${h}: posts read from the local cache, no X cost`);
      items.push(...Object.values(cache.posts).filter((p) => p.at >= from && p.at <= to));
    }
    if (!cfg.includeReplies) items = items.filter((i) => !i.isReply || i.selfReply);
  } else if (kind === 'telegram') {
    onProgress(`Reading t.me/${cfg.channel}…`);
    items = await telegramHistory(cfg.channel, from, fetchImpl);
  } else if (kind === 'news') {
    onProgress('Searching past news…');
    items = await newsHistory(cfg, from, to, fetchImpl);
    notes.push('News: past articles come from Google News search (up to 100 per outlet and week); an outlet’s own feed only keeps the latest items');
  } else if (kind === 'rss') {
    const r = await (blockFetch || fetchImpl)(cfg.url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
    items = parseFeed(await readText(r, 5 * 1024 * 1024, 'the feed'));
    const oldest = items.reduce((m, i) => Math.min(m, i.at || Infinity), Infinity);
    if (oldest > from) notes.push(`The feed only goes back to ${new Date(oldest).toISOString().slice(0, 10)}; earlier days have no posts in this backtest`);
  } else if (kind === 'instagram') {
    notes.push('Instagram only shows the 12 latest posts: older ones in the window are missing');
    return { items: [], notes, cost, fetched, unsupported: true };
  } else if (kind === 'webhook') {
    notes.push('Webhook signals have no history (alerts are not stored), so they never fire in a backtest');
    return { items: [], notes, cost, fetched, unsupported: true };
  }
  items = items.filter((i) => i.at && i.at >= from && i.at <= to);
  const seen = new Set();
  items = items.filter((i) => !seen.has(i.id) && seen.add(i.id)).sort((a, b) => a.at - b.at);
  return { items, notes, cost, fetched };
}

async function xApiHistory(handle, from, to, fetchImpl, token, maxPosts) {
  const h = { authorization: 'Bearer ' + token };
  const u = await getJson(fetchImpl, `https://api.x.com/2/users/by/username/${encodeURIComponent(handle)}`, h, 'X');
  if (!u.data?.id) throw new HistoryError(`X: no account @${handle}`);
  const items = [];
  let next = '', pages = 0, truncated = false;
  const iso = (t) => new Date(Math.min(t, Date.now() - 15000)).toISOString().replace(/\.\d+Z$/, 'Z');
  do {
    const q = new URLSearchParams({ max_results: '100', start_time: iso(from), end_time: iso(to), 'tweet.fields': 'created_at,referenced_tweets,in_reply_to_user_id,note_tweet', expansions: 'referenced_tweets.id', exclude: 'retweets' });
    if (next) q.set('pagination_token', next);
    const j = await getJson(fetchImpl, `https://api.x.com/2/users/${u.data.id}/tweets?${q}`, h, 'X');
    const refs = new Map((j.includes?.tweets || []).map((t) => [t.id, t.note_tweet?.text || t.text]));
    for (const t of j.data || []) {
      const ref = (t.referenced_tweets || []).find((r) => r.type === 'quoted' || r.type === 'replied_to');
      items.push({ id: 'x' + t.id, text: t.note_tweet?.text || t.text, at: Date.parse(t.created_at), url: `https://x.com/${handle}/status/${t.id}`, author: '@' + handle, isReply: !!t.in_reply_to_user_id, selfReply: t.in_reply_to_user_id === u.data.id, context: ref ? refs.get(ref.id) : undefined });
    }
    next = j.meta?.next_token || '';
    pages++;
    if (items.length >= maxPosts && next) { truncated = true; break; }
  } while (next && pages < 40);
  return { items, pages, lookups: 1, userId: u.data.id, truncated };
}

async function twapiHistory(handle, from, to, fetchImpl, key, maxPosts) {
  const items = [];
  let cursor = '', pages = 0, truncated = false;
  do {
    const q = `from:${handle} since_time:${Math.floor(from / 1000)} until_time:${Math.ceil(to / 1000)} include:nativeretweets`;
    const j = await getJson(fetchImpl, `https://api.twitterapi.io/twitter/tweet/advanced_search?queryType=Latest&query=${encodeURIComponent(q)}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`, { 'x-api-key': key }, 'twitterapi.io');
    for (const t of j.tweets || []) {
      if (t.isRetweet || t.retweeted_tweet) continue;
      items.push({ id: 'x' + t.id, text: t.text || '', at: Date.parse(t.createdAt), url: t.url || `https://x.com/${handle}/status/${t.id}`, author: '@' + handle, isReply: !!t.isReply, selfReply: !!t.isReply && String(t.inReplyToUsername || '').toLowerCase() === handle.toLowerCase(), context: t.quoted_tweet?.text });
    }
    cursor = j.has_next_page ? j.next_cursor : '';
    pages++;
    if (items.length >= maxPosts && cursor) { truncated = true; break; }
  } while (cursor && pages < 60);
  return { items, pages, truncated };
}

async function telegramHistory(channel, from, fetchImpl) {
  const ch = String(channel).replace(/^@|^https?:\/\/t\.me\/(s\/)?/g, '').replace(/\/.*$/, '');
  const out = [];
  let before = '';
  for (let i = 0; i < 100; i++) {
    const r = await fetchImpl(`https://t.me/s/${ch}${before ? '?before=' + before : ''}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new HistoryError(`Telegram answered ${r.status}`);
    const page = parseTelegram(await r.text(), ch);
    if (!page.length) break;
    out.push(...page);
    const ids = page.map((p) => Number(p.id.split('/').pop())).filter(Boolean);
    const oldest = Math.min(...ids);
    if (!isFinite(oldest) || String(oldest) === before) break;
    before = String(oldest);
    if (Math.min(...page.map((p) => p.at || Infinity)) < from) break;
    await sleep(300);
  }
  return out;
}

async function newsHistory(cfg, from, to, fetchImpl) {
  const kw = (cfg.keywords || []).map((k) => String(k).split('|')[0].trim()).filter(Boolean).map((k) => (/\s/.test(k) ? `"${k}"` : k)).join(' ');
  const q0 = [cfg.query, kw].filter(Boolean).join(' ').trim() || cfg.statement || '';
  const sites = cfg.outlets?.length ? cfg.outlets.map((o) => NEWS_OUTLETS[o]?.site).filter(Boolean) : cfg.query ? [null] : Object.values(NEWS_OUTLETS).map((o) => o.site);
  const out = [];
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  for (let a = from; a < to; a += 7 * 864e5) {
    const b = Math.min(to, a + 7 * 864e5);
    for (const site of sites) {
      const q = `${q0}${site ? ' site:' + site : ''} after:${day(a - 864e5)} before:${day(b + 864e5)}`;
      try {
        const r = await fetchImpl(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
        const name = Object.values(NEWS_OUTLETS).find((o) => o.site === site)?.name;
        out.push(...parseFeed(await r.text(), name).map((i) => ({ ...i, text: i.text.replace(/\s+[-—]\s+[^-—]+$/, '') })));
      } catch {}
    }
  }
  const kwOk = (t) => !(cfg.keywords || []).length || cfg.keywords.every((k) => String(k).toLowerCase().split('|').some((x) => t.toLowerCase().includes(x.trim())));
  // Google News dates articles to the day for some outlets: those are placed at the end of that day (no look-ahead)
  return out.filter((i) => kwOk(i.text)).map((i) => ({ ...i, at: i.at && new Date(i.at).toISOString().endsWith('T07:00:00.000Z') ? i.at + 16 * 3600000 : i.at }));
}

// ------------------------------------------------------------------ prediction market odds history: [{t, p}]
export async function oddsHistory(cfg, from, to, { fetchImpl = fetch } = {}) {
  if (cfg.venue === 'kalshi') {
    const m = await getJson(fetchImpl, `https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(cfg.marketId)}`, {}, 'Kalshi');
    const series = (m.market?.event_ticker || cfg.marketId).split('-')[0];
    const span = (to - from) / 1000;
    const period = span > 40 * 86400 ? 1440 : 60;
    const j = await getJson(fetchImpl, `https://api.elections.kalshi.com/trade-api/v2/series/${series}/markets/${encodeURIComponent(cfg.marketId)}/candlesticks?start_ts=${Math.floor(from / 1000)}&end_ts=${Math.ceil(to / 1000)}&period_interval=${period}`, {}, 'Kalshi');
    const pts = (j.candlesticks || []).map((c) => ({ t: c.end_period_ts * 1000, p: Number(c.price?.close_dollars ?? c.yes_bid?.close_dollars) })).filter((x) => isFinite(x.p));
    return cfg.outcome === 'No' ? pts.map((x) => ({ ...x, p: 1 - x.p })) : pts;
  }
  const m = await getJson(fetchImpl, `https://gamma-api.polymarket.com/markets/${encodeURIComponent(cfg.marketId)}`, {}, 'Polymarket');
  let outcomes = [], tokens = [];
  try { outcomes = JSON.parse(m.outcomes || '[]'); tokens = JSON.parse(m.clobTokenIds || '[]'); } catch {}
  const token = tokens[Math.max(0, outcomes.indexOf(cfg.outcome || 'Yes'))];
  if (!token) throw new HistoryError('Polymarket: no price history for this market');
  const out = [];
  // the API refuses long start/end spans: ask in 14-day slices
  for (let a = from; a < to; a += 14 * 864e5) {
    const b = Math.min(to, a + 14 * 864e5);
    const j = await getJson(fetchImpl, `https://clob.polymarket.com/prices-history?market=${token}&startTs=${Math.floor(a / 1000)}&endTs=${Math.ceil(b / 1000)}&fidelity=60`, {}, 'Polymarket');
    out.push(...(j.history || []).map((x) => ({ t: x.t * 1000, p: Number(x.p) })));
  }
  return out.sort((x, y) => x.t - y.t);
}
