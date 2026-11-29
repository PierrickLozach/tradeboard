import { readText, readJson } from '../limits.js';
// Where posts come from. Each source returns items newest first:
//   {id, text, at, url, author, isReply?, context?}
// X:        official X API v2 (bearer token, pay per post read, since_id so only new posts are billed)
//           or twitterapi.io (API key, ~$0.15 per 1,000 posts, search since the last post seen)
//           or an RSS bridge you host (RSSHub, Nitter)
// Telegram: public channels through t.me/s/<channel> (no key)
// RSS/Atom, Google News: plain feeds

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

export const X_SOURCES = {
  xapi: { label: 'X API (official, pay per use)', hint: 'developer.x.com → app → Keys and tokens → Bearer token. Billed $0.005 per post read; only new posts are read, so checking often costs little.' },
  twitterapiio: { label: 'twitterapi.io (API key)', hint: 'twitterapi.io → Dashboard → API key. About $0.15 per 1,000 posts; each check costs at least $0.00015 (≈ $6/month checking every minute).' },
  rss: { label: 'RSS bridge you host (RSSHub, Nitter)', hint: 'URL with {handle}, e.g. https://rsshub.example.com/twitter/user/{handle}' }
};

export class SourceError extends Error {}

// ------------------------------------------------------------------ X
export async function xItems(cfg, st, ctx) {
  const handles = [...new Set((cfg.handles?.length ? cfg.handles : [cfg.handle]).map((h) => String(h || '').replace(/^@/, '').trim()).filter(Boolean))];
  if (!handles.length) throw new SourceError('No X account given');
  const src = ctx.x || {};
  if (handles.length > 1) {
    // several accounts: twitterapi.io answers them all with one search (one minimum charge per check)
    if ((src.source === 'twitterapiio' || (!src.source && !src.bearerToken)) && src.twitterapiKey) return xTwitterApiIoMany(handles, cfg, st, ctx, src.twitterapiKey);
    st.per ||= {};
    const all = [];
    for (const h of handles) all.push(...(await xItems({ ...cfg, handles: null, handle: h }, (st.per[h.toLowerCase()] ||= {}), ctx)));
    return all.sort((a, b) => (b.at || 0) - (a.at || 0));
  }
  const handle = handles[0];
  const order = src.source ? [src.source] : [];
  for (const s of ['xapi', 'twitterapiio', 'rss']) if (!order.includes(s)) order.push(s);
  for (const s of order) {
    if (s === 'xapi' && src.bearerToken) return xOfficial(handle, cfg, st, ctx, src.bearerToken);
    if (s === 'twitterapiio' && src.twitterapiKey) return xTwitterApiIo(handle, cfg, st, ctx, src.twitterapiKey);
    // the RSS address is typed by the user (Settings): it goes through the SSRF guard like a feed block
    if (s === 'rss' && src.rssTemplate) return feedItems(src.rssTemplate.replace('{handle}', encodeURIComponent(handle)), { ...ctx, fetch: ctx.blockFetch || ctx.fetch }, '@' + handle);
  }
  throw new SourceError('Reading X needs a source: an X API bearer token or a twitterapi.io key (Settings → Data sources)');
}

async function getJson(ctx, url, headers, what) {
  const r = await ctx.fetch(url, { headers: { 'user-agent': 'Tradeboard', ...headers }, signal: AbortSignal.timeout(20000) });
  const j = await readJson(r, 10 * 1024 * 1024, what).catch((e) => { if (e.name === 'TooLarge') throw e; return {}; });
  if (r.status === 429) throw new SourceError(`${what}: rate limit reached, retrying later`);
  if (r.status === 401 || r.status === 403) throw new SourceError(`${what} refused the key (${r.status}${j.detail || j.title || j.message ? ': ' + (j.detail || j.title || j.message) : ''})`);
  if (r.status === 402) throw new SourceError(what === 'X' ? 'X API: your developer account has no credits left ("credits depleted"). Add credits at console.x.com → Billing (pay per use, $0.005 per post read), or use a twitterapi.io key in Settings → Data sources' : `${what}: no credit left on the account (402). Top it up on the provider's dashboard`);
  if (!r.ok) throw new SourceError(`${what} answered ${r.status}${j.detail || j.message || j.msg ? ': ' + (j.detail || j.message || j.msg) : ''}`);
  return j;
}

async function xOfficial(handle, cfg, st, ctx, token) {
  const base = ctx.xApiBase || 'https://api.x.com/2';
  const h = { authorization: 'Bearer ' + token };
  if (!st.xUserId || st.xHandle?.toLowerCase() !== handle.toLowerCase()) {
    const j = await getJson(ctx, `${base}/users/by/username/${encodeURIComponent(handle)}`, h, 'X');
    if (!j.data?.id) throw new SourceError(`X: no account @${handle}`);
    st.xUserId = j.data.id; st.xHandle = handle; st.sinceId = null;
  }
  const q = new URLSearchParams({ max_results: st.sinceId ? '100' : '5', 'tweet.fields': 'created_at,referenced_tweets,in_reply_to_user_id,note_tweet', expansions: 'referenced_tweets.id', exclude: 'retweets' });
  if (st.sinceId) q.set('since_id', st.sinceId);
  const j = await getJson(ctx, `${base}/users/${st.xUserId}/tweets?${q}`, h, 'X');
  const refs = new Map((j.includes?.tweets || []).map((t) => [t.id, t.note_tweet?.text || t.text]));
  const items = (j.data || []).map((t) => {
    const ref = (t.referenced_tweets || []).find((r) => r.type === 'quoted' || r.type === 'replied_to');
    return { id: 'x' + t.id, text: t.note_tweet?.text || t.text, at: Date.parse(t.created_at) || null, url: `https://x.com/${handle}/status/${t.id}`, author: '@' + handle,
      isReply: !!t.in_reply_to_user_id, selfReply: t.in_reply_to_user_id === st.xUserId, context: ref ? refs.get(ref.id) : undefined };
  });
  if (j.meta?.newest_id) st.sinceId = j.meta.newest_id;
  return filterReplies(items, cfg);
}

async function xTwitterApiIo(handle, cfg, st, ctx, key) {
  const base = ctx.twitterapiBase || 'https://api.twitterapi.io';
  const h = { 'x-api-key': key };
  let tweets;
  if (!st.sinceTime || st.xHandle?.toLowerCase() !== handle.toLowerCase()) {
    const j = await getJson(ctx, `${base}/twitter/user/last_tweets?userName=${encodeURIComponent(handle)}&includeReplies=true`, h, 'twitterapi.io');
    tweets = j.data?.tweets || j.tweets || [];
    st.xHandle = handle;
  } else {
    // search only what is newer than the last post seen (minus a margin): cheapest way to poll often
    const q = `from:${handle} since_time:${Math.floor(st.sinceTime / 1000) - 120} include:nativeretweets`;
    const j = await getJson(ctx, `${base}/twitter/tweet/advanced_search?queryType=Latest&query=${encodeURIComponent(q)}`, h, 'twitterapi.io');
    tweets = j.tweets || j.data?.tweets || [];
  }
  const items = tweets.filter((t) => !t.isRetweet && !t.retweeted_tweet).map((t) => ({
    id: 'x' + t.id, text: t.text || '', at: Date.parse(t.createdAt) || null, url: t.url || `https://x.com/${handle}/status/${t.id}`, author: '@' + handle,
    isReply: !!t.isReply, selfReply: !!t.isReply && String(t.inReplyToUsername || '').toLowerCase() === handle.toLowerCase(), context: t.quoted_tweet?.text
  })).sort((a, b) => (b.at || 0) - (a.at || 0));
  const newest = items.reduce((m, i) => Math.max(m, i.at || 0), st.sinceTime || 0);
  st.sinceTime = newest || Date.now();
  return filterReplies(items, cfg);
}

async function xTwitterApiIoMany(handles, cfg, st, ctx, key) {
  const base = ctx.twitterapiBase || 'https://api.twitterapi.io';
  const since = st.sinceTime ? ` since_time:${Math.floor(st.sinceTime / 1000) - 120}` : ` since_time:${Math.floor(Date.now() / 1000) - 3 * 86400}`;
  const q = `(${handles.map((h) => 'from:' + h).join(' OR ')})${since}`;
  const j = await getJson(ctx, `${base}/twitter/tweet/advanced_search?queryType=Latest&query=${encodeURIComponent(q)}`, { 'x-api-key': key }, 'twitterapi.io');
  const items = (j.tweets || []).filter((t) => !t.isRetweet && !t.retweeted_tweet).map((t) => {
    const h = t.author?.userName || handles.find((x) => (t.url || '').toLowerCase().includes('/' + x.toLowerCase() + '/')) || handles[0];
    return { id: 'x' + t.id, text: t.text || '', at: Date.parse(t.createdAt) || null, url: t.url || `https://x.com/${h}/status/${t.id}`, author: '@' + h, isReply: !!t.isReply, selfReply: !!t.isReply && String(t.inReplyToUsername || '').toLowerCase() === String(h).toLowerCase(), context: t.quoted_tweet?.text };
  }).sort((a, b) => (b.at || 0) - (a.at || 0));
  st.sinceTime = items.reduce((m, i) => Math.max(m, i.at || 0), st.sinceTime || 0) || Date.now();
  return filterReplies(items, cfg);
}

// Replies to other people are noise for a trader; his replies to his own posts (thread updates) are kept
function filterReplies(items, cfg) {
  return cfg.includeReplies ? items : items.filter((i) => !i.isReply || i.selfReply);
}

// ------------------------------------------------------------------ Telegram public channel
export async function telegramItems(cfg, ctx) {
  const ch = String(cfg.channel || '').replace(/^@|^https?:\/\/t\.me\/(s\/)?/g, '').replace(/\/.*$/, '').trim();
  if (!/^[A-Za-z0-9_]{4,64}$/.test(ch)) throw new SourceError('No Telegram channel given (the name after t.me/)');
  const r = await ctx.fetch(`https://t.me/s/${ch}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new SourceError(`Telegram answered ${r.status}`);
  const html = await readText(r, 5 * 1024 * 1024, 'the page');
  const items = parseTelegram(html, ch);
  if (!items.length && !/tgme_channel_info/.test(html)) throw new SourceError(`t.me/${ch} is not a public channel`);
  return items;
}

export function parseTelegram(html, ch) {
  const out = [];
  const parts = html.split(/<div class="tgme_widget_message_wrap/).slice(1);
  for (const p of parts) {
    const post = p.match(/data-post="([^"]+)"/)?.[1];
    if (!post) continue;
    const body = p.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
    const text = body.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#036;/g, '$').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&').trim();
    const at = Date.parse(p.match(/<time[^>]*datetime="([^"]+)"/)?.[1] || '') || null;
    const reply = p.match(/<div class="tgme_widget_message_reply[\s\S]*?<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (text) out.push({ id: 'tg' + post, text, at, url: `https://t.me/${post}`, author: '@' + ch, context: reply ? reply.replace(/<[^>]+>/g, '').trim() : undefined });
  }
  // the reply quote also matches the first text div: drop a leading quote when it repeats the context
  return out.reverse(); // newest first
}

// ------------------------------------------------------------------ feeds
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
    return { id, text: text.slice(0, 3000), url: link, at: Date.parse(strip(tag(b, ['pubDate', 'published', 'updated', 'dc:date']))) || null, author: author || strip(tag(b, ['dc:creator', 'author'])) };
  }).filter((i) => i.text);
}

export async function feedItems(url, ctx, author) {
  const r = await ctx.fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 Tradeboard', accept: 'application/rss+xml, application/atom+xml, text/xml, */*' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new SourceError(`feed answered ${r.status}`);
  return parseFeed(await readText(r, 5 * 1024 * 1024, 'the feed'), author);
}
