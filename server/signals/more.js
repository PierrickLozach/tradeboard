// Signals on company reports, news outlets, Instagram and prediction markets.
// Each returns {value, event, detail, evidence?, checked?} like the other signals.
import { NEWS_OUTLETS } from '../catalog.js';
import { feedItems } from './sources.js';

const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const pct = (v) => (v * 100 >= 10 ? (v * 100).toFixed(0) : (v * 100).toFixed(1)) + '%';
const keywordsOk = (keywords, text) => !keywords?.length || keywords.every((k) => String(k).toLowerCase().split('|').some((alt) => text.toLowerCase().includes(alt.trim())));
const due = (st, now, everyMs, test) => test || !st.nextCheck || now >= st.nextCheck;

// ---------------------------------------------------------------- earnings (press release, EPS vs consensus)
export async function earningsSignal(node, ctx, { test, now }) {
  const c = node.config, st = node.state;
  if (!ctx.catalog) throw new Error('company data unavailable');
  const sym = c.symbol;
  if (!due(st, now, 0, test)) return { value: false, event: false, detail: st.detail, skipped: true };
  st.nextCheck = now + (Number(c.everySeconds) || 60) * 1000;
  // next report date, for the card
  if (!st.nextReport || now - (st.nextReportAt || 0) > 6 * 3600000) {
    st.nextReport = await ctx.catalog.nextEarnings(sym).catch(() => null);
    st.nextReportAt = now;
  }
  const filings = await ctx.catalog.earningsFilings(sym);
  const ids = filings.map((f) => f.id);
  if (!test && !st.primed) { st.seen = ids; st.primed = true; return { value: false, event: false, detail: st.nextReport ? `Next report ${st.nextReport.date}${st.nextReport.time ? ' · ' + st.nextReport.time : ''}` : 'Waiting for the next report' }; }
  let fresh = test ? filings.slice(0, 1) : filings.filter((f) => !(st.seen || []).includes(f.id) && now - f.at < 3 * 864e5);
  if (!test) st.seen = [...new Set([...ids, ...(st.seen || [])])].slice(0, 20);
  // a report already found but waiting for EPS numbers (beat/miss)
  if (!fresh.length && st.pending && !test) fresh = [st.pending];
  for (const f of fresh) {
    const release = await ctx.catalog.filingText(f);
    const ev = { text: `${sym} earnings release: ${release.text.slice(0, 400)}`, url: release.url, at: f.at };
    const consensus = st.nextReport?.epsForecast ?? c.consensus ?? null;
    let match = false, reason = '';
    if (c.condition === 'reported') { match = true; reason = 'earnings released'; }
    else if (c.condition === 'statement') {
      const v = await ctx.judge(c.statement, { id: f.id, text: release.text.slice(0, 12000), author: sym + ' earnings release', at: f.at });
      match = v.match; reason = v.reason;
    } else {
      const hist = await ctx.catalog.earningsHistory(sym).catch(() => []);
      const row = hist.find((h) => h.date >= f.at - 3 * 864e5);
      if (row && row.eps != null && row.consensus != null) {
        const surprise = row.surprisePct ?? ((row.eps - row.consensus) / Math.abs(row.consensus)) * 100;
        const min = Number(c.minSurprisePct) || 0;
        match = c.condition === 'beat' ? surprise > min : surprise < -min;
        reason = `EPS ${row.eps} vs ${row.consensus} expected (${surprise >= 0 ? '+' : ''}${surprise.toFixed(1)}%)`;
      } else {
        // numbers not in the databases yet: the AI reads the release against the consensus;
        // if it cannot tell, wait for the numbers (up to a day)
        if (consensus != null && ctx.judge) {
          const v = await ctx.judge(`${sym} reports adjusted (non-GAAP) earnings per share ${c.condition === 'beat' ? 'above' : 'below'} the consensus estimate of $${consensus}`, { id: f.id + c.condition, text: release.text.slice(0, 12000), author: sym + ' earnings release', at: f.at });
          if (v.match) { match = true; reason = v.reason + ` (consensus $${consensus})`; }
        }
        if (!match) {
          if (!test && now - f.at < 864e5) st.pending = f;
          return { value: false, event: false, detail: `${sym} reported; waiting for the EPS numbers` };
        }
      }
    }
    if (!test) st.pending = null;
    if (match) {
      st.lastMatch = { ...ev, reason, matchedAt: now };
      return { value: true, event: true, detail: `${sym}: ${reason}`, evidence: st.lastMatch, checked: [{ item: { text: release.text.slice(0, 300), url: release.url, at: f.at }, match, reason }] };
    }
    st.lastNoMatch = { reason, at: now };
    return { value: false, event: false, detail: `${sym} reported, but no: ${reason}`, checked: [{ item: { text: release.text.slice(0, 300), url: release.url, at: f.at }, match, reason }] };
  }
  return { value: false, event: false, detail: st.lastMatch ? `Last: ${st.lastMatch.reason}` : st.nextReport ? `Next report ${st.nextReport.date}${st.nextReport.time ? ' · ' + st.nextReport.time : ''}` : 'Waiting for the next report' };
}

// ---------------------------------------------------------------- earnings call transcript
export async function earningsCallSignal(node, ctx, { test, now }) {
  const c = node.config, st = node.state;
  if (!due(st, now, 0, test)) return { value: false, event: false, detail: st.detail, skipped: true };
  st.nextCheck = now + (Number(c.everySeconds) || 300) * 1000;
  const list = await ctx.catalog.transcripts(c.symbol);
  if (!test && !st.primed) { st.seen = list.map((t) => t.id); st.primed = true; return { value: false, event: false, detail: list[0] ? `Last call ${new Date(list[0].at).toISOString().slice(0, 10)}; waiting for the next one` : 'Waiting for the next call transcript' }; }
  const fresh = test ? list.slice(0, 1) : list.filter((t) => !(st.seen || []).includes(t.id));
  if (!test) st.seen = [...new Set([...list.map((t) => t.id), ...(st.seen || [])])].slice(0, 30);
  for (const t of fresh) {
    const text = await ctx.catalog.transcriptText(t);
    const body = text.slice(Math.max(0, text.search(/DATE|Prepared Remarks|Operator/)), 60000);
    const v = c.statement ? await ctx.judge(c.statement, { id: t.id, text: body, author: `${c.symbol} earnings call`, at: t.at }) : { match: true, reason: 'new call transcript' };
    const ev = { text: `${t.title}: ${body.slice(0, 300)}`, url: t.url, at: t.at };
    if (v.match) { st.lastMatch = { ...ev, reason: v.reason, matchedAt: now }; return { value: true, event: true, detail: `${c.symbol} call: ${v.reason}`, evidence: st.lastMatch, checked: [{ item: ev, match: true, reason: v.reason }] }; }
    return { value: false, event: false, detail: `${c.symbol} call published; no: ${v.reason}`, checked: [{ item: ev, match: false, reason: v.reason }] };
  }
  return { value: false, event: false, detail: st.lastMatch ? `Last: ${st.lastMatch.reason}` : 'Waiting for the next call transcript' };
}

// ---------------------------------------------------------------- news from chosen outlets
export async function outletItems(c, ctx) {
  const outlets = (c.outlets?.length ? c.outlets : Object.keys(NEWS_OUTLETS)).filter((o) => NEWS_OUTLETS[o]);
  const q = (c.keywords || []).map((k) => String(k).split('|')[0].trim()).filter(Boolean).map((k) => (/\s/.test(k) ? `"${k}"` : k)).join(' ');
  const jobs = [];
  for (const o of outlets) {
    const out = NEWS_OUTLETS[o];
    for (const f of out.feeds) jobs.push(feedItems(f, ctx, out.name).then((items) => items.map((i) => ({ ...i, outlet: o }))).catch(() => []));
    // Google News covers every outlet (and is the only way for Reuters and AP)
    jobs.push(feedItems(`https://news.google.com/rss/search?q=${encodeURIComponent(`${q} site:${out.site} when:2d`.trim())}&hl=en-US&gl=US&ceid=US:en`, ctx, out.name).then((items) => items.map((i) => ({ ...i, outlet: o, text: i.text.replace(/\s+[-—]\s+[^-—]+$/, '') }))).catch(() => []));
  }
  const all = (await Promise.all(jobs)).flat();
  // one article can come from both the outlet feed and Google News: dedupe on the title
  const seen = new Set();
  return all.filter((i) => { const k = i.text.slice(0, 70).toLowerCase().replace(/\W+/g, ''); if (seen.has(k)) return false; seen.add(k); return keywordsOk(c.keywords, i.text); })
    .sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 60);
}

// ---------------------------------------------------------------- Instagram
export async function instagramItems(c, st, ctx) {
  const handles = (c.handles?.length ? c.handles : [c.handle]).filter(Boolean);
  if (!handles.length) throw new Error('No Instagram account given');
  const out = [];
  for (const h of handles) {
    if (ctx.instagram?.sessionId) {
      const r = await ctx.fetch(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(h)}`, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', 'x-ig-app-id': '936619743392459', cookie: `sessionid=${ctx.instagram.sessionId}` }, signal: AbortSignal.timeout(20000) });
      if (r.status === 401 || r.status === 403) throw new Error('Instagram refused the session: sign in again and paste a fresh sessionid (Settings → Data sources)');
      if (r.status === 429) throw new Error('Instagram rate limit: checking less often helps (every 5 min or more)');
      if (!r.ok) throw new Error(`Instagram answered ${r.status} for @${h}`);
      const j = await r.json().catch(() => ({}));
      const edges = j.data?.user?.edge_owner_to_timeline_media?.edges || [];
      for (const { node: n } of edges) out.push({ id: 'ig' + n.id, text: n.edge_media_to_caption?.edges?.[0]?.node?.text || '(no caption)', at: (n.taken_at_timestamp || 0) * 1000 || null, url: `https://www.instagram.com/p/${n.shortcode}/`, author: '@' + h });
    } else if (ctx.instagram?.rssTemplate) {
      out.push(...(await feedItems(ctx.instagram.rssTemplate.replace('{handle}', encodeURIComponent(h)), { ...ctx, fetch: ctx.blockFetch || ctx.fetch }, '@' + h)));
    } else throw new Error('Reading Instagram needs your Instagram session or an RSS bridge (Settings → Data sources)');
  }
  return out.sort((a, b) => (b.at || 0) - (a.at || 0));
}

// ---------------------------------------------------------------- prediction market odds
export async function oddsSignal(node, ctx, { cmp, level }) {
  const c = node.config, st = node.state;
  if (!c.marketId) throw new Error('No market chosen yet: pick it with + Signal → Prediction markets');
  const o = await ctx.catalog.oddsNow({ venue: c.venue, marketId: c.marketId, outcome: c.outcome || 'Yes' });
  const chance = o.chance * 100;
  const v = cmp(c.op || 'above', chance, Number(c.pct), st.prevChance);
  st.prevChance = chance;
  st.chance = o.chance;
  if (o.closed) st.closed = true;
  return level(st, v, `${c.outcome || 'Yes'} ${pct(o.chance)}${o.closed ? ' · market closed' : ''}`, { chance: o.chance });
}

export { ago };
