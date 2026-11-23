// Signals: each returns {value, event, detail, evidence?} for one check.
//   value = the condition holds now (level signals) / a new matching item arrived (event signals)
//   event = something new happened this check (rising edge or a new matching post)
import { resolveAsset, rsi, sma, ema } from '../market/index.js';

export const SIGNAL_KINDS = {
  price: { label: 'Price level', event: false },
  change: { label: 'Price move (%)', event: false },
  indicator: { label: 'Indicator (RSI, moving averages)', event: false },
  x: { label: 'Post on X', event: true },
  rss: { label: 'RSS / Atom feed (blogs, Reddit, YouTube, Substack…)', event: true },
  news: { label: 'News headlines (Google News)', event: true },
  webhook: { label: 'Webhook (TradingView alerts, scripts)', event: true },
  time: { label: 'Date and time', event: false }
};
const POLL = { x: 300, rss: 120, news: 180, webhook: 0 };
const WINDOW_MS = { '15m': 9e5, '1h': 36e5, '4h': 144e5, '24h': 864e5, '7d': 6048e5, '30d': 2592e6 };
const fmt = (n) => (n == null || !isFinite(n) ? '—' : Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : Math.abs(n) >= 1 ? n.toFixed(2) : n.toPrecision(4));

const cmp = (op, a, b, prevA, prevB) => {
  switch (op) {
    case 'above': return a > b;
    case 'below': return a < b;
    case 'crosses_above': return prevA != null && prevA <= (prevB ?? b) && a > b;
    case 'crosses_below': return prevA != null && prevA >= (prevB ?? b) && a < b;
  }
  throw new Error('unknown comparison ' + op);
};
const opWord = { above: 'above', below: 'below', crosses_above: 'crossed above', crosses_below: 'crossed below' };

export async function evaluateSignal(node, ctx, { test = false } = {}) {
  const c = node.config || {};
  const st = (node.state ||= {});
  const now = ctx.now ?? Date.now();
  switch (c.kind) {
    case 'price': {
      const a = resolveAsset(c.asset, c.market);
      const { price } = await ctx.market.price(a);
      const v = cmp(c.op || 'above', price, Number(c.value), st.prevPrice);
      st.prevPrice = price;
      return level(st, v, `${a.symbol} ${fmt(price)}${v ? ` · ${opWord[c.op || 'above']} ${fmt(Number(c.value))}` : ''}`, { price });
    }
    case 'change': {
      const a = resolveAsset(c.asset, c.market);
      const ms = WINDOW_MS[c.window || '24h'] || 864e5;
      const tf = ms <= 36e5 ? '1m' : ms <= 864e5 ? '15m' : '1h';
      const step = { '1m': 6e4, '15m': 9e5, '1h': 36e5 }[tf];
      const candles = await ctx.market.candles(a, { timeframe: tf, limit: Math.ceil(ms / step) + 1 });
      if (candles.length < 2) throw new Error('not enough price history');
      const from = candles.find((k) => k.t >= now - ms) || candles[0];
      const last = candles.at(-1).c;
      const pct = ((last - from.o) / from.o) * 100;
      const want = Math.abs(Number(c.pct));
      const dir = c.direction || (Number(c.pct) < 0 ? 'down' : 'up');
      const v = dir === 'up' ? pct >= want : dir === 'down' ? pct <= -want : Math.abs(pct) >= want;
      return level(st, v, `${a.symbol} ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% in ${c.window || '24h'}`, { pct, price: last });
    }
    case 'indicator': {
      const a = resolveAsset(c.asset, c.market);
      const tf = c.timeframe || '1h';
      const ind = c.indicator || 'rsi';
      const period = Number(c.period) || 14;
      const slow = Number(c.slow) || 50, fast = Number(c.fast) || 20;
      const need = Math.max(period, slow) * 3 + 5;
      const closes = (await ctx.market.candles(a, { timeframe: tf, limit: Math.min(1000, need) })).map((k) => k.c);
      const f = ind.startsWith('ema') ? ema : sma;
      let v, detail, val;
      if (ind === 'rsi') {
        val = rsi(closes, period);
        if (val == null) throw new Error('not enough price history');
        v = cmp(c.op || 'below', val, Number(c.value ?? 30), st.prevVal);
        detail = `RSI(${period}, ${tf}) ${val.toFixed(1)}`;
      } else if (ind === 'sma_cross' || ind === 'ema_cross') {
        const fa = f(closes, fast), sl = f(closes, slow);
        if (fa == null || sl == null) throw new Error('not enough price history');
        const op = c.op || 'crosses_above';
        v = cmp(op, fa, sl, st.prevVal, st.prevSlow);
        st.prevSlow = sl; val = fa;
        detail = `${ind.slice(0, 3).toUpperCase()} ${fast}/${slow} (${tf}): ${fmt(fa)} vs ${fmt(sl)}`;
      } else {
        const ma = f(closes, period);
        const px = closes.at(-1);
        if (ma == null) throw new Error('not enough price history');
        v = cmp(c.op || 'above', px, ma, st.prevVal, st.prevMa);
        st.prevMa = ma; val = px;
        detail = `${a.symbol} ${fmt(px)} vs ${ind.toUpperCase()}(${period}, ${tf}) ${fmt(ma)}`;
      }
      st.prevVal = val;
      return level(st, v, detail, { value: val });
    }
    case 'time': {
      const at = Date.parse(c.at);
      if (isNaN(at)) throw new Error('invalid date');
      const v = now >= at;
      return level(st, v, v ? 'Time reached' : 'At ' + new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }));
    }
    case 'x': case 'rss': case 'news': case 'webhook':
      return textSignal(node, ctx, { test, now });
  }
  throw new Error('unknown signal kind ' + c.kind);
}

function level(st, v, detail, data = {}) {
  const event = v && !st.lastValue;
  st.lastValue = v;
  if (v && event) st.firstTrueAt ||= Date.now();
  return { value: v, event, detail, data };
}

// ---------------------------------------------------------------- text signals
async function textSignal(node, ctx, { test, now }) {
  const c = node.config;
  const st = node.state;
  const every = (Number(c.everySeconds) || POLL[c.kind]) * 1000;
  if (!test && c.kind !== 'webhook' && st.nextCheck && now < st.nextCheck) return { value: false, event: false, detail: st.detail || 'Waiting for the next check', skipped: true };
  st.nextCheck = now + every;
  let items;
  if (c.kind === 'webhook') { items = (st.inbox || []).splice(0); st.inbox = []; }
  else items = await fetchItems(c, st, ctx);
  st.seen ||= [];
  const firstRun = !st.primed && c.kind !== 'webhook';
  if (items.length) st.latest = { text: items[0].text.slice(0, 280), at: items[0].at, url: items[0].url, author: items[0].author };
  // the first check only learns what was already there: an old post never fires a trade
  let fresh = test ? items.slice(0, Number(c.testItems) || 5) : items.filter((i) => !st.seen.includes(i.id));
  if (firstRun && !test) fresh = [];
  if (!test) { st.seen = [...items.map((i) => i.id), ...st.seen].filter((x, i, a) => a.indexOf(x) === i).slice(0, 300); st.primed = true; }
  let match = null;
  const checked = [];
  for (const item of fresh.slice(0, 10)) {
    if (!keywordsOk(c.keywords, item.text)) { checked.push({ item, match: false, reason: 'keywords not found' }); continue; }
    let verdict;
    if (c.statement && ctx.judge) verdict = await ctx.judge(c.statement, item);
    else if (c.statement && !(c.keywords || []).length) throw new Error('Reading posts needs an AI provider (Settings → AI) or keywords on this signal');
    else verdict = { match: true, reason: c.keywords?.length ? 'keywords found' : 'any new item' };
    checked.push({ item, ...verdict });
    if (verdict.match) { match = { ...verdict, item }; break; }
  }
  const who = c.kind === 'x' ? '@' + String(c.handle || '').replace(/^@/, '') : c.kind === 'news' ? 'News' : c.kind === 'webhook' ? 'Webhook' : 'Feed';
  if (match) {
    st.lastMatch = { text: match.item.text.slice(0, 500), url: match.item.url, at: match.item.at || now, reason: match.reason, matchedAt: now };
    st.detail = `Yes: ${who} ${match.item.text.slice(0, 120)}`;
    return { value: true, event: true, detail: st.detail, evidence: st.lastMatch, checked };
  }
  st.detail = st.lastMatch ? st.detail : 'Not yet';
  return { value: false, event: false, detail: st.lastMatch ? 'Waiting for the next matching post' : 'Not yet', checked };
}

function keywordsOk(keywords, text) {
  if (!keywords || !keywords.length) return true;
  const t = text.toLowerCase();
  return keywords.every((k) => String(k).toLowerCase().split('|').some((alt) => t.includes(alt.trim())));
}

async function fetchItems(c, st, ctx) {
  if (c.kind === 'x') {
    const handle = String(c.handle || '').replace(/^@/, '').trim();
    if (!handle) throw new Error('No X account given');
    if (ctx.xBearerToken) return xApi(handle, st, ctx);
    if (ctx.xRssTemplate) return feed(ctx.xRssTemplate.replace('{handle}', encodeURIComponent(handle)), ctx, handle);
    throw new Error('Reading X needs an X API bearer token or an RSS bridge (Settings → Data sources)');
  }
  if (c.kind === 'news') {
    const q = encodeURIComponent(c.query || c.statement || '');
    return feed(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, ctx);
  }
  if (!c.url) throw new Error('No feed URL given');
  return feed(c.url, ctx);
}

async function xApi(handle, st, ctx) {
  const h = { authorization: 'Bearer ' + ctx.xBearerToken };
  const base = ctx.xApiBase || 'https://api.x.com/2';
  if (!st.xUserId || st.xHandle !== handle) {
    const r = await ctx.fetch(`${base}/users/by/username/${encodeURIComponent(handle)}`, { headers: h, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.data?.id) throw new Error(`X: cannot find @${handle} (${r.status} ${j.title || j.detail || ''})`.trim());
    st.xUserId = j.data.id; st.xHandle = handle;
  }
  const r = await ctx.fetch(`${base}/users/${st.xUserId}/tweets?max_results=10&tweet.fields=created_at&exclude=retweets`, { headers: h, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 429) throw new Error('X rate limit reached; the signal will retry later');
  if (!r.ok) throw new Error(`X answered ${r.status}: ${j.detail || j.title || ''}`);
  return (j.data || []).map((t) => ({ id: 'x' + t.id, text: t.text, at: Date.parse(t.created_at) || null, url: `https://x.com/${handle}/status/${t.id}`, author: '@' + handle }));
}

const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const strip = (s) => decode(decode(s || '').replace(/<[^>]+>/g, ' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (block, names) => {
  for (const n of names) {
    const m = block.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i'));
    if (m) return m[1];
    if (n === 'link') { const l = block.match(/<link[^>]*href="([^"]+)"/i); if (l) return l[1]; }
  }
  return '';
};

export function parseFeed(xml, author) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map((b) => {
    const title = strip(tag(b, ['title']));
    const body = strip(tag(b, ['content:encoded', 'description', 'summary', 'content']));
    const link = decode(tag(b, ['link']).trim());
    const id = strip(tag(b, ['guid', 'id'])) || link || title;
    const text = body && !body.startsWith(title.slice(0, 40)) ? `${title} — ${body}` : body || title;
    return { id, text: text.slice(0, 2000), url: link, at: Date.parse(strip(tag(b, ['pubDate', 'published', 'updated', 'dc:date']))) || null, author: author || strip(tag(b, ['dc:creator', 'author'])) };
  }).filter((i) => i.text);
}

async function feed(url, ctx, author) {
  const r = await ctx.fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 Tradeboard', accept: 'application/rss+xml, application/atom+xml, text/xml, */*' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`feed answered ${r.status}`);
  return parseFeed(await r.text(), author);
}

// The AI judge used for posts: strict yes/no
export const JUDGE_SYSTEM = `You check whether a social media post or news item clearly says a given statement.
Answer with JSON only: {"match": true|false, "reason": "one short sentence"}.
Match only when the item itself clearly expresses the statement (same asset, same direction, same intent). Jokes, questions, old recaps, other assets or opposite calls do not match. When unsure, answer false.`;
export const judgePrompt = (statement, item) => `Statement: ${statement}\n\nItem${item.author ? ' by ' + item.author : ''}${item.at ? ' (' + new Date(item.at).toISOString() + ')' : ''}:\n"""${item.text.slice(0, 1500)}"""`;
