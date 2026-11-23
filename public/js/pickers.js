// Blink-style pickers for + Signal, + Trigger and + Action.
import { api, esc, toast, money } from './ui.js';
import { everyOptions } from './intervals.js';

const ASSET_TABS = [['stocks', 'Stocks'], ['crypto', 'Crypto'], ['commodities', 'Commodities'], ['indexes', 'Indexes'], ['forex', 'Forex']];
const MARKET_OF = { stocks: 'stock', crypto: 'crypto', commodities: 'commodity', indexes: 'index', forex: 'forex' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const fmtPrice = (p) => (p == null ? '—' : money(p, Math.abs(p) >= 1000 ? 2 : Math.abs(p) >= 1 ? 2 : 4));
const roundNice = (v) => { if (!v) return v; const mag = Math.pow(10, Math.floor(Math.log10(Math.abs(v))) - 2); return Math.round(v / mag) * mag; };
const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const localInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

let open = null;
export function closePicker() { if (open) { open.remove(); open = null; document.removeEventListener('keydown', onKey); } }
const onKey = (e) => { if (e.key === 'Escape') closePicker(); };

function shell(title, body, { wide = false } = {}) {
  closePicker();
  const el = document.createElement('div');
  el.className = 'picker' + (wide ? ' wide' : '');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', title);
  el.innerHTML = `<div class="pk-head"><h3>${esc(title)}</h3><button class="icon-btn" data-pk="close" aria-label="Close">✕</button></div>${body}`;
  document.querySelector('#canvas').appendChild(el);
  el.addEventListener('click', (e) => { if (e.target.closest('[data-pk=close]')) closePicker(); });
  document.addEventListener('keydown', onKey);
  open = el;
  return el;
}
const pills = (name, items, value) => `<div class="pk-pills" data-pills="${name}">${items.map(([v, l]) => `<button type="button" class="pk-pill ${v === value ? 'on' : ''}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`;
function wirePills(root, name, onChange) {
  const box = root.querySelector(`[data-pills="${name}"]`);
  box.addEventListener('click', (e) => {
    const b = e.target.closest('.pk-pill');
    if (!b) return;
    box.querySelectorAll('.pk-pill').forEach((x) => x.classList.toggle('on', x === b));
    onChange(b.dataset.v);
  });
}
function logo(market, symbol) {
  const m = market === 'crypto' ? 'crypto' : market === 'stock' ? 'stock' : 'none';
  const letter = esc(String(symbol).replace(/[^A-Z0-9]/gi, '').slice(0, 1) || '?');
  return m === 'none' ? `<span class="lg lg-${esc(market)}">${market === 'commodity' ? '◆' : market === 'index' ? '∑' : market === 'forex' ? '¤' : letter}</span>` : `<span class="lg"><img alt="" loading="lazy" src="/api/logo/${m}/${encodeURIComponent(symbol)}"></span>`;
}
function fixLogos() {}

// ------------------------------------------------------------------ asset list (shared)
function assetList(root, { cats = ASSET_TABS.map((x) => x[0]), initial = 'stocks', onPick }) {
  const box = root.querySelector('.pk-assets');
  box.innerHTML = `<input class="pk-search" placeholder="Search" aria-label="Search assets" spellcheck="false">
    <div class="pk-subtabs">${ASSET_TABS.filter(([k]) => cats.includes(k)).map(([k, l]) => `<button type="button" data-cat="${k}" class="${k === initial ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="pk-list" role="listbox"><div class="pk-empty">Loading…</div></div>`;
  let cat = initial, q = '', seq = 0, selected = null;
  const list = box.querySelector('.pk-list');
  const load = async () => {
    const my = ++seq;
    list.innerHTML = '<div class="pk-empty">Loading…</div>';
    try {
      const rows = await api(`/api/catalog/assets?cat=${cat}&q=${encodeURIComponent(q)}`);
      if (my !== seq) return;
      list.innerHTML = rows.length ? rows.map((r, i) => `<button type="button" class="pk-row ${selected && selected.symbol === r.symbol ? 'on' : ''}" role="option" data-i="${i}">${logo(r.market, r.symbol)}<b>${esc(r.symbol.replace(/=F$/, '').replace(/^\^/, ''))}</b><span class="nm">${esc(r.name)}${r.kind ? ` · ${esc(r.kind)}` : ''}</span><span class="px">${fmtPrice(r.price)}</span></button>`).join('') : '<div class="pk-empty">Nothing found</div>';
      list._rows = rows;
      fixLogos(list);
    } catch (e) { if (my === seq) list.innerHTML = `<div class="pk-empty">${esc(e.message)}</div>`; }
  };
  box.querySelector('.pk-subtabs').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; cat = b.dataset.cat; box.querySelectorAll('.pk-subtabs button').forEach((x) => x.classList.toggle('on', x === b)); load(); });
  box.querySelector('.pk-search').addEventListener('input', debounce((e) => { q = e.target.value.trim(); load(); }));
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.pk-row');
    if (!b) return;
    selected = { ...list._rows[Number(b.dataset.i)], market: list._rows[Number(b.dataset.i)].market || MARKET_OF[cat] };
    list.querySelectorAll('.pk-row').forEach((x) => x.classList.toggle('on', x === b));
    onPick(selected);
  });
  load();
  return { get selected() { return selected; } };
}

// ================================================================== SIGNAL
export function signalPicker(S, add) {
  const el = shell('What should it watch?', `
    <div class="pk-tabs">${[['market', '📈', 'Market'], ['reports', '🧾', 'Company reports'], ['news', '📰', 'News'], ['social', '💬', 'Social media'], ['odds', '🎲', 'Prediction markets'], ['other', '⚙︎', 'Other']].map(([k, i, l], n) => `<button type="button" data-tab="${k}" class="${n ? '' : 'on'}"><span>${i}</span>${l}</button>`).join('')}</div>
    <div class="pk-body"></div>
    <div class="pk-foot"><div class="pk-hint"></div><button class="btn primary pk-add" disabled>Add to board</button></div>`, { wide: true });
  let body = el.querySelector('.pk-body');
  const addBtn = el.querySelector('.pk-add'), hint = el.querySelector('.pk-hint');
  let build = null;
  const ready = (fn, text = '') => { build = fn; addBtn.disabled = !fn; hint.textContent = text; };
  const fresh = () => { const b = body.cloneNode(false); body.replaceWith(b); body = b; ready(null); };
  const tabs = {
    market() {
      body.innerHTML = `<div class="pk-assets"></div><div class="pk-cond" hidden></div>`;
      const cond = body.querySelector('.pk-cond');
      assetList(body, { onPick: (a) => {
        cond.hidden = false;
        cond.innerHTML = `<div class="pk-row-form">When <b>${esc(a.symbol)}</b>
          <select name="what"><option value="price">price</option><option value="change">moves</option><option value="rsi">RSI</option><option value="ma">moving average</option></select>
          <span data-w="price"><select name="op"><option value="crosses_above">goes above</option><option value="crosses_below">goes below</option><option value="above">is above</option><option value="below">is below</option></select> <input name="value" type="number" step="any" value="${roundNice((a.price || 0) * 1.02) || ''}" aria-label="Price level"></span>
          <span data-w="change" hidden><select name="dir"><option value="down">down</option><option value="up">up</option><option value="either">either way</option></select> by <input name="pct" type="number" step="any" value="5" class="n">% in <select name="window"><option>15m</option><option>1h</option><option>4h</option><option selected>24h</option><option>7d</option><option>30d</option></select></span>
          <span data-w="rsi" hidden><select name="rop"><option value="below">below</option><option value="above">above</option></select> <input name="rv" type="number" value="30" class="n"> on <select name="rtf"><option>15m</option><option selected>1h</option><option>4h</option><option>1d</option></select></span>
          <span data-w="ma" hidden><select name="mai"><option value="ema">price above EMA 50</option><option value="ema_b">price below EMA 50</option><option value="sma_cross">SMA 20 crosses above SMA 50</option><option value="sma_cross_d">SMA 20 crosses below SMA 50</option></select> on <select name="mtf"><option>1h</option><option>4h</option><option selected>1d</option></select></span>
          </div><div class="pk-note">Now ${fmtPrice(a.price)}${a.change != null ? ` · ${a.change >= 0 ? '+' : ''}${Number(a.change).toFixed(2)}% today` : ''}</div>`;
        const show = () => cond.querySelectorAll('[data-w]').forEach((x) => (x.hidden = x.dataset.w !== cond.querySelector('[name=what]').value));
        cond.querySelector('[name=what]').addEventListener('change', show);
        ready(() => {
          const v = (n) => cond.querySelector(`[name=${n}]`).value;
          const base = { asset: a.symbol, market: a.market };
          switch (v('what')) {
            case 'price': if (!v('value')) throw new Error('Which price level?'); return { config: { kind: 'price', ...base, op: v('op'), value: Number(v('value')) } };
            case 'change': return { config: { kind: 'change', ...base, direction: v('dir'), pct: Number(v('pct')), window: v('window') } };
            case 'rsi': return { config: { kind: 'indicator', ...base, indicator: 'rsi', period: 14, op: v('rop'), value: Number(v('rv')), timeframe: v('rtf') } };
            default: { const m = v('mai'); return { config: { kind: 'indicator', ...base, indicator: m.startsWith('sma') ? 'sma_cross' : 'ema', fast: 20, slow: 50, period: 50, op: m === 'sma_cross' ? 'crosses_above' : m === 'sma_cross_d' ? 'crosses_below' : m === 'ema' ? 'above' : 'below', timeframe: v('mtf') } }; }
          }
        }, `${a.name} · prices from ${a.market === 'crypto' ? 'crypto exchanges' : 'Nasdaq, CBOE or Yahoo'}`);
      } });
      ready(null, 'Pick an asset, then the level to watch.');
    },
    reports() {
      body.innerHTML = `${pills('rk', [['earnings', 'Earnings'], ['call', 'Earnings call']], 'earnings')}
        <input class="pk-search" placeholder="Search a company or ticker" aria-label="Search companies" spellcheck="false">
        <div class="pk-list pk-cal"><div class="pk-empty">Loading…</div></div><div class="pk-cond" hidden></div>`;
      let kind = 'earnings', q = '', sel = null, seq = 0;
      const list = body.querySelector('.pk-cal'), cond = body.querySelector('.pk-cond');
      const form = () => {
        if (!sel) return;
        cond.hidden = false;
        cond.innerHTML = kind === 'earnings'
          ? `<div class="pk-row-form">When <b>${esc(sel.symbol)}</b> <select name="cond"><option value="reported">reports its results</option><option value="beat">beats the EPS estimate</option><option value="miss">misses the EPS estimate</option><option value="statement">says that…</option></select> <input name="st" placeholder="raises its full-year guidance" hidden class="wide"></div><div class="pk-note">${sel.date ? `Reports ${new Date(sel.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}${sel.time ? ' · ' + sel.time : ''}${sel.epsForecast != null ? ` · EPS estimate $${sel.epsForecast}` : ''}. ` : ''}Read from the SEC filing the second it is published; EPS from Nasdaq.</div>`
          : `<div class="pk-row-form">On <b>${esc(sel.symbol)}</b>'s next earnings call, someone says that <input name="st" class="wide" placeholder="demand for AI chips is accelerating"></div><div class="pk-note">The transcript is read by your AI when The Motley Fool publishes it, usually a few hours after the call. Leave empty for any new call.</div>`;
        const c = cond.querySelector('[name=cond]');
        c?.addEventListener('change', () => (cond.querySelector('[name=st]').hidden = c.value !== 'statement'));
        ready(() => {
          const st = cond.querySelector('[name=st]').value.trim();
          if (kind === 'call') return { config: { kind: 'earnings_call', symbol: sel.symbol, statement: st } };
          if (c.value === 'statement' && !st) throw new Error('What should the report say?');
          return { config: { kind: 'earnings', symbol: sel.symbol, condition: c.value, statement: st } };
        }, sel.name || '');
      };
      const load = async () => {
        const my = ++seq;
        try {
          const rows = await api(`/api/catalog/earnings?days=14&q=${encodeURIComponent(q)}`);
          if (my !== seq) return;
          let html = '', day = '';
          rows.slice(0, 80).forEach((r, i) => {
            if (r.date !== day) { day = r.date; html += `<div class="pk-day">${new Date(r.date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })}</div>`; }
            html += `<button type="button" class="pk-row" data-i="${i}">${logo('stock', r.symbol)}<b>${esc(r.symbol)}</b><span class="nm">${esc(r.name)}</span><span class="px muted">${esc(r.time)}</span></button>`;
          });
          const typed = q.toUpperCase().replace(/[^A-Z.]/g, '');
          if (typed && !rows.some((r) => r.symbol === typed)) html = `<button type="button" class="pk-row" data-sym="${esc(typed)}">${logo('stock', typed)}<b>${esc(typed)}</b><span class="nm">Use ${esc(typed)} (not reporting in the next 2 weeks)</span></button>` + html;
          list.innerHTML = html || '<div class="pk-empty">No earnings in the next 2 weeks</div>';
          list._rows = rows;
          fixLogos(list);
        } catch (e) { list.innerHTML = `<div class="pk-empty">${esc(e.message)}</div>`; }
      };
      list.addEventListener('click', (e) => {
        const b = e.target.closest('.pk-row'); if (!b) return;
        sel = b.dataset.sym ? { symbol: b.dataset.sym } : list._rows[Number(b.dataset.i)];
        list.querySelectorAll('.pk-row').forEach((x) => x.classList.toggle('on', x === b));
        form();
      });
      wirePills(body, 'rk', (v) => { kind = v === 'call' ? 'call' : 'earnings'; form(); });
      body.querySelector('.pk-search').addEventListener('input', debounce((e) => { q = e.target.value.trim(); load(); }));
      load();
      ready(null, 'Pick a company.');
    },
    news() {
      const outlets = S.meta.outlets;
      body.innerHTML = `${pills('nk', [['article', 'Article']], 'article')}
        <div class="pk-list pk-outlets">${Object.entries(outlets).map(([k, n]) => `<label class="pk-row"><input type="checkbox" name="o_${k}" checked><span class="lg lg-news">${esc(n.slice(0, 1))}</span><b>${esc(n)}</b></label>`).join('')}</div>
        <label class="field"><span>Keywords</span><input name="kw" placeholder="Jensen Huang, steps down"></label>
        <label class="field"><span>And an AI must agree it says (optional)</span><input name="st" placeholder="Jensen Huang steps down as NVIDIA's CEO"></label>`;
      ready(() => {
        const sel = Object.keys(outlets).filter((k) => body.querySelector(`[name=o_${k}]`).checked);
        const kw = body.querySelector('[name=kw]').value.split(',').map((x) => x.trim()).filter(Boolean);
        const st = body.querySelector('[name=st]').value.trim();
        if (!sel.length) throw new Error('Tick at least one outlet');
        if (!kw.length && !st) throw new Error('Add keywords, or what the article must say');
        return { config: { kind: 'news', outlets: sel, keywords: kw, statement: st, mode: 'statement' } };
      }, 'An article from any outlet you tick counts when it has every keyword. Checked every 2 minutes (outlet feeds and Google News).');
    },
    social() {
      body.innerHTML = `${pills('sk', [['x', 'X post'], ['instagram', 'Instagram post'], ['telegram', 'Telegram']], 'x')}
        <label class="field"><span data-l>Accounts to watch</span><input name="acc" placeholder="DegenerateNews, another account"></label>
        <div class="mode-pick"><label><input type="radio" name="mode" value="statement" checked><b>What the post has to say</b>Fires when a post says it.</label><label><input type="radio" name="mode" value="calls"><b>Any trade call</b>Reads the coin, direction, entry, stop and targets.</label></div>
        <label class="field" data-st><span>What the post has to say</span><input name="st" placeholder="Jensen Huang is confirmed back as NVIDIA's CEO"></label>
        <label class="field"><span>Check for new posts</span><select name="every">${everyOptions({}, S.state?.settings)}</select></label>`;
      let net = 'x';
      const st = body.querySelector('[data-st]');
      const hints = { x: 'A post from any of them counts, read at the next check. Reposts and replies to others don’t. Needs an X source (Settings → Data sources).', instagram: 'Needs your Instagram session (Settings → Data sources). Every 5 minutes or more: Instagram limits faster reads.', telegram: 'Public channels only (t.me/<name>). No key needed.' };
      const upd = () => { st.hidden = body.querySelector('[name=mode]:checked').value === 'calls'; body.querySelector('[data-l]').textContent = net === 'telegram' ? 'Channel to watch' : 'Accounts to watch'; body.querySelector('[name=acc]').placeholder = net === 'telegram' ? 'channel name from t.me/…' : net === 'instagram' ? 'nasa, spacex' : 'DegenerateNews, another account'; hint.textContent = hints[net]; };
      body.addEventListener('change', upd);
      wirePills(body, 'sk', (v) => { net = v; upd(); });
      ready(() => {
        const acc = body.querySelector('[name=acc]').value.split(/[,\s]+/).map((x) => x.replace(/^@/, '').trim()).filter(Boolean);
        const mode = body.querySelector('[name=mode]:checked').value;
        const s = body.querySelector('[name=st]').value.trim();
        if (!acc.length) throw new Error('Which account?');
        if (mode === 'statement' && !s) throw new Error('What should the post say?');
        const ev = body.querySelector('[name=every]').value;
        const every = ev ? { everySeconds: Number(ev) } : {};
        if (net === 'telegram') return { config: { kind: 'telegram', channel: acc[0], mode, statement: s, ...every } };
        return { config: { kind: net, handle: acc[0], handles: acc, mode, statement: s, ...every } };
      });
      upd();
    },
    odds() {
      body.innerHTML = `${pills('ok', [['odds', 'Odds']], 'odds')} ${pills('venue', [['polymarket', 'Polymarket'], ['kalshi', 'Kalshi']], 'polymarket')}
        <input class="pk-search" placeholder="Search" aria-label="Search markets" spellcheck="false">
        <div class="pk-subtabs">${Object.entries(S.meta.oddsCategories).map(([k, l], i) => `<button type="button" data-cat="${k}" class="${i ? '' : 'on'}">${esc(l)}</button>`).join('')}</div>
        <div class="pk-list pk-odds"><div class="pk-empty">Loading…</div></div><div class="pk-cond" hidden></div>`;
      let venue = 'polymarket', cat = 'trending', q = '', seq = 0, sel = null;
      const list = body.querySelector('.pk-odds'), cond = body.querySelector('.pk-cond');
      const load = async () => {
        const my = ++seq;
        list.innerHTML = '<div class="pk-empty">Loading…</div>';
        try {
          const ev = await api(`/api/catalog/odds?venue=${venue}&cat=${cat}&q=${encodeURIComponent(q)}`);
          if (my !== seq) return;
          const flat = [];
          list.innerHTML = ev.map((e) => `<div class="pk-day">${esc(e.event)}</div>` + e.markets.map((m) => { flat.push({ ...m, event: e.event, url: e.url }); return `<button type="button" class="pk-row" data-i="${flat.length - 1}"><span class="lg lg-odds">${venue === 'kalshi' ? 'K' : 'P'}</span><span class="nm wide">${esc(m.label === m.question ? m.question : m.label)}</span><span class="px">${esc(m.outcomes[0] || 'Yes')} ${(m.chance * 100).toFixed(m.chance < 0.1 ? 1 : 0)}%</span></button>`; }).join('')).join('') || '<div class="pk-empty">No open markets</div>';
          list._rows = flat;
        } catch (e) { list.innerHTML = `<div class="pk-empty">${esc(e.message)}</div>`; }
      };
      list.addEventListener('click', (e) => {
        const b = e.target.closest('.pk-row'); if (!b) return;
        sel = list._rows[Number(b.dataset.i)];
        list.querySelectorAll('.pk-row').forEach((x) => x.classList.toggle('on', x === b));
        cond.hidden = false;
        cond.innerHTML = `<div class="pk-note"><b>${esc(sel.question)}</b></div><div class="pk-row-form">When the chance of <select name="out">${sel.outcomes.map((o) => `<option>${esc(o)}</option>`).join('')}</select> <select name="op"><option value="crosses_above">goes above</option><option value="crosses_below">goes below</option><option value="above">is above</option><option value="below">is below</option></select> <input name="pct" type="number" step="any" class="n" value="${Math.min(99, Math.round(sel.chance * 100) + 10)}">% <span class="muted">(now ${(sel.chance * 100).toFixed(1)}%)</span></div>`;
        ready(() => ({ config: { kind: 'odds', venue, marketId: sel.id, question: sel.question, outcome: cond.querySelector('[name=out]').value, op: cond.querySelector('[name=op]').value, pct: Number(cond.querySelector('[name=pct]').value) } }), venue === 'kalshi' ? 'Kalshi public prices, checked every tick.' : 'Polymarket prices, checked every tick.');
      });
      wirePills(body, 'venue', (v) => { venue = v; sel = null; cond.hidden = true; ready(null); load(); });
      body.querySelector('.pk-subtabs').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; cat = b.dataset.cat; body.querySelectorAll('.pk-subtabs button').forEach((x) => x.classList.toggle('on', x === b)); load(); });
      body.querySelector('.pk-search').addEventListener('input', debounce((e) => { q = e.target.value.trim(); load(); }, 350));
      load();
      ready(null, 'Pick a market, then the chance to watch for.');
    },
    other() {
      body.innerHTML = `${pills('xk', [['webhook', 'Webhook (TradingView)'], ['rss', 'RSS feed'], ['time', 'Date and time'], ['advanced', 'All options…']], 'webhook')}<div class="pk-other"></div>`;
      const box = body.querySelector('.pk-other');
      const show = (k) => {
        if (k === 'webhook') { box.innerHTML = `<label class="field"><span>Only when the alert says (optional)</span><input name="kw" placeholder="buy, BTC"></label><div class="mode-pick"><label><input type="radio" name="mode" value="statement" checked><b>Any call to the URL</b>Fires on every alert.</label><label><input type="radio" name="mode" value="calls"><b>Read as trade calls</b>The AI reads the alert text as a trade.</label></div>`; ready(() => ({ config: { kind: 'webhook', mode: box.querySelector('[name=mode]:checked').value, keywords: box.querySelector('[name=kw]').value.split(',').map((x) => x.trim()).filter(Boolean) } }), 'The board gets a secret URL to paste in TradingView (Alert → Notifications → Webhook URL).'); }
        if (k === 'rss') { box.innerHTML = `<label class="field"><span>Feed URL</span><input name="url" placeholder="https://www.reddit.com/r/CryptoCurrency/.rss"></label><label class="field"><span>It says that…</span><input name="st" placeholder="SEC approves a spot Solana ETF"></label>`; ready(() => { const url = box.querySelector('[name=url]').value.trim(); if (!/^https?:\/\//.test(url)) throw new Error('Feed URL?'); return { config: { kind: 'rss', url, statement: box.querySelector('[name=st]').value.trim(), mode: 'statement' } }; }, 'Any RSS or Atom feed: blogs, Substack, Reddit, YouTube channels.'); }
        if (k === 'time') { box.innerHTML = `<label class="field"><span>Date and time</span><input name="at" type="datetime-local" value="${localInput(new Date(Date.now() + 3600000))}"></label>`; ready(() => ({ config: { kind: 'time', at: new Date(box.querySelector('[name=at]').value).toISOString() } }), 'In your own time zone.'); }
        if (k === 'advanced') { box.innerHTML = '<p class="muted">Opens the full signal editor.</p>'; ready(() => ({ advanced: true }), ''); }
      };
      wirePills(body, 'xk', show);
      show('webhook');
    }
  };
  el.querySelector('.pk-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    el.querySelectorAll('.pk-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    fresh();
    tabs[b.dataset.tab]();
  });
  addBtn.addEventListener('click', async () => {
    try { const r = build(); addBtn.disabled = true; await add('signal', r); closePicker(); }
    catch (e) { toast(e.message, true); addBtn.disabled = false; }
  });
  tabs.market();
}

// ================================================================== TRIGGER
export function triggerPicker(S, add) {
  const el = shell('When should it act?', `
    ${pills('when', [['anytime', 'Any time'], ['after', 'Only after'], ['before', 'Only before'], ['schedule', 'On a schedule']], 'anytime')}
    <div class="pk-body"></div>
    <div class="pk-foot"><div class="pk-hint"></div><button class="btn primary pk-add">Add to board</button></div>`);
  let body = el.querySelector('.pk-body');
  const hint = el.querySelector('.pk-hint'), addBtn = el.querySelector('.pk-add');
  let when = 'anytime';
  const soon = localInput(new Date(Math.ceil(Date.now() / 3600000) * 3600000 + 3600000));
  const views = {
    anytime: () => { body.innerHTML = ''; hint.textContent = 'Connect signals to it to add conditions, like a price above a level. With no signal, it acts once as soon as the board starts.'; },
    after: () => { body.innerHTML = `<label class="field"><span>After</span><input name="from" type="datetime-local" value="${soon}"><span class="hint">In your own time zone.</span></label>`; hint.textContent = 'Connect signals to it to add conditions, like a price above a level.'; },
    before: () => { body.innerHTML = `<label class="field"><span>Before</span><input name="until" type="datetime-local" value="${soon}"><span class="hint">In your own time zone.</span></label>`; hint.textContent = 'Connect signals to it to add conditions, like a price above a level.'; },
    schedule: () => {
      body.innerHTML = `<div class="pk-row-form"><select name="freq"><option value="minutes">Every few minutes</option><option value="hourly">Every hour</option><option value="daily">Every day</option><option value="weekdays">Every weekday</option><option value="weekly" selected>Every week</option><option value="monthly">Every month</option></select>
        <span data-f="minutes" hidden>every <input name="every" type="number" min="1" value="15" class="n"> min</span>
        <span data-f="hourly" hidden>at minute <input name="minute" type="number" min="0" max="59" value="0" class="n"></span>
        <span data-f="weekly"><select name="weekday">${[1, 2, 3, 4, 5, 6, 0].map((i) => `<option value="${i}" ${i === 1 ? 'selected' : ''}>on ${DAYS[i]}</option>`).join('')}</select></span>
        <span data-f="monthly" hidden>on day <input name="monthday" type="number" min="1" max="31" value="1" class="n"></span>
        <span data-f="time"><input name="time" type="time" value="09:00"></span></div>`;
      const sync = () => {
        const f = body.querySelector('[name=freq]').value;
        body.querySelectorAll('[data-f]').forEach((x) => (x.hidden = x.dataset.f === 'time' ? ['minutes', 'hourly'].includes(f) : x.dataset.f !== f));
      };
      body.addEventListener('change', sync); sync();
      hint.textContent = 'In your own time zone. It acts again each time, starting the next time this comes round after you press Start. Connect an action to it, and signals if it should only act when something is true.';
    }
  };
  wirePills(el, 'when', (v) => { when = v; const b = body.cloneNode(false); body.replaceWith(b); body = b; views[v](); });
  views.anytime();
  addBtn.addEventListener('click', async () => {
    const v = (n) => body.querySelector(`[name=${n}]`)?.value;
    const cfg = { when, mode: when === 'schedule' ? 'schedule' : 'once' };
    if (when === 'after') { if (!v('from')) return toast('Pick a date', true); cfg.from = new Date(v('from')).toISOString(); }
    if (when === 'before') { if (!v('until')) return toast('Pick a date', true); cfg.until = new Date(v('until')).toISOString(); }
    if (when === 'schedule') cfg.schedule = { freq: v('freq'), every: Number(v('every')), minute: Number(v('minute')), weekday: Number(v('weekday')), monthday: Number(v('monthday')), time: v('time') };
    addBtn.disabled = true;
    try { await add('trigger', { config: cfg }); closePicker(); } catch (e) { toast(e.message, true); addBtn.disabled = false; }
  });
}

// ================================================================== ACTION
export function actionPicker(S, add) {
  const el = shell('What should it do?', `
    <div class="pk-tabs">${[['buysell', '⇄', 'Buy & sell'], ['longshort', '⤨', 'Long & short'], ['options', '⫘', 'Options'], ['closeall', '⊗', 'Close all'], ['more', '⋯', 'More']].map(([k, i, l], n) => `<button type="button" data-tab="${k}" class="${n ? '' : 'on'}"><span>${i}</span>${l}</button>`).join('')}</div>
    <div class="pk-body"></div>
    <div class="pk-foot"><div class="pk-hint"></div><button class="btn primary pk-add" disabled>Add to board</button></div>`, { wide: true });
  let body = el.querySelector('.pk-body');
  const addBtn = el.querySelector('.pk-add'), hint = el.querySelector('.pk-hint');
  let build = null;
  const ready = (fn, text = '') => { build = fn; addBtn.disabled = !fn; hint.textContent = text; };
  const fresh = () => { const b = body.cloneNode(false); body.replaceWith(b); body = b; ready(null); };
  const acctName = () => (S.state.accounts.find((a) => a.id === S.board.accountId) || S.state.accounts[0])?.name || 'Paper trading';
  const tabs = {
    buysell() {
      body.innerHTML = `${pills('bs', [['buy', 'Buy'], ['sell', 'Sell']], 'buy')}<div class="pk-assets"></div>
        <div class="pk-row-form"><label class="field grow"><span>Cash</span><input name="cash" type="number" min="0" step="any" value="100"></label><label class="check" data-sellall hidden><input type="checkbox" name="all"> Sell everything held</label></div>`;
      let side = 'buy', a = null;
      const upd = () => { body.querySelector('[data-sellall]').hidden = side !== 'sell'; ready(a ? () => {
        const all = side === 'sell' && body.querySelector('[name=all]').checked;
        const cash = Number(body.querySelector('[name=cash]').value);
        if (!all && !(cash > 0)) throw new Error('How much cash?');
        return { config: { kind: 'trade', asset: a.symbol, market: a.market, side, amount: all ? { type: 'all', value: 100 } : { type: 'usd', value: cash } } };
      } : null, a ? `${side === 'buy' ? 'Buys' : 'Sells'} ${a.symbol} at the market price on ${acctName()}.` : 'Pick what to trade.'); };
      wirePills(body, 'bs', (v) => { side = v; upd(); });
      body.addEventListener('change', upd);
      assetList(body, { onPick: (x) => { a = x; upd(); } });
      upd();
    },
    longshort() {
      body.innerHTML = `${pills('ls', [['long', 'Long'], ['short', 'Short']], 'long')}<div class="pk-assets"></div>
        <div class="pk-row-form"><label class="field grow"><span>Margin (cash)</span><input name="cash" type="number" min="0" step="any" value="100"></label><label class="field"><span>Leverage <b data-lv>3×</b></span><input name="lev" type="range" min="1" max="${S.state.settings.maxLeverage || 20}" value="3"></label><label class="field"><span>Stop (−%)</span><input name="stop" type="number" step="any" value="5" class="n"></label></div>`;
      let side = 'long', a = null;
      body.querySelector('[name=lev]').addEventListener('input', (e) => (body.querySelector('[data-lv]').textContent = e.target.value + '×'));
      const upd = () => ready(a ? () => {
        const cash = Number(body.querySelector('[name=cash]').value);
        if (!(cash > 0)) throw new Error('How much margin?');
        const stop = body.querySelector('[name=stop]').value;
        return { config: { kind: 'trade', asset: a.symbol, market: a.market, side, leverage: Number(body.querySelector('[name=lev]').value), amount: { type: 'usd', value: cash }, stopLossPct: stop === '' ? null : Number(stop) } };
      } : null, a ? `Futures or margin on ${acctName()}: crypto and commodities on exchanges, forex and indexes on OANDA.` : 'Pick what to trade.');
      wirePills(body, 'ls', (v) => { side = v; upd(); });
      assetList(body, { cats: ['crypto', 'commodities', 'stocks', 'indexes', 'forex'], initial: 'crypto', onPick: (x) => { a = x; upd(); } });
      upd();
    },
    options() {
      body.innerHTML = `${pills('cp', [['call', 'Call'], ['put', 'Put']], 'call')}<div class="pk-assets"></div>
        <div class="pk-row-form"><label class="field"><span>Expiry</span><select name="exp"><option value="d:7">In about a week</option><option value="d:14">In about 2 weeks</option><option value="d:30" selected>In about a month</option><option value="d:60">In about 2 months</option><option value="d:90">In about 3 months</option><option value="d:180">In about 6 months</option></select></label>
        <label class="field"><span>Strike</span><select name="strike"><option value="itm:5">5% in the money</option><option value="atm" selected>At the money</option><option value="otm:5">5% out of the money</option><option value="otm:10">10% out of the money</option><option value="delta:0.5">Delta 0.50</option><option value="delta:0.3">Delta 0.30</option></select></label>
        <label class="field grow"><span>Cash (premium)</span><input name="cash" type="number" min="0" step="any" value="500"></label>
        <label class="field"><span>Take profit (+%)</span><input name="tp" type="number" class="n" value="50"></label><label class="field"><span>Stop (−%)</span><input name="sl" type="number" class="n" value="50"></label></div>
        <div class="pk-note" data-prev></div>`;
      let right = 'call', a = null, seq = 0;
      const prev = body.querySelector('[data-prev]');
      const preview = async () => {
        if (!a) return;
        const my = ++seq;
        const [m, v] = body.querySelector('[name=strike]').value.split(':');
        const days = body.querySelector('[name=exp]').value.split(':')[1];
        prev.textContent = 'Looking up the option chain…';
        try {
          const r = await api(`/api/catalog/option?asset=${encodeURIComponent(a.symbol)}&market=${a.market}&right=${right}&expiryDays=${days}&strikeMode=${m}&strikeValue=${v || 0}`);
          if (my !== seq) return;
          const c = r.contract, per = (c.ask || c.mark || 0) * c.multiplier, cash = Number(body.querySelector('[name=cash]').value) || 0;
          const step = c.multiplier === 100 ? 1 : 0.1, n = Math.floor(cash / per / step) * step;
          prev.innerHTML = `Today that is <b>${esc(a.symbol)} ${c.strike} ${right} expiring ${new Date(c.expiry + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</b> · ask ${money(c.ask || c.mark)}${c.delta != null ? ` · delta ${Number(c.delta).toFixed(2)}` : ''} · one contract ${money(per)} → ${+n.toFixed(1)} contract${n === 1 ? '' : 's'} for ${money(cash, 0)}. ${a.symbol} ${money(r.underlyingPrice)} · ${esc(r.source)}. The contract is chosen again when the action runs.`;
        } catch (e) { if (my === seq) prev.textContent = e.message; }
      };
      const upd = () => { ready(a ? () => {
        const [m, v] = body.querySelector('[name=strike]').value.split(':');
        const cash = Number(body.querySelector('[name=cash]').value);
        if (!(cash > 0)) throw new Error('How much premium?');
        const num = (n) => { const x = body.querySelector(`[name=${n}]`).value; return x === '' ? null : Number(x); };
        return { config: { kind: 'option', asset: a.symbol, market: a.market, right, expiryDays: Number(body.querySelector('[name=exp]').value.split(':')[1]), strikeMode: m, strikeValue: v ? Number(v) : undefined, amount: { type: 'usd', value: cash }, takeProfitPct: num('tp'), stopLossPct: num('sl') } };
      } : null, a ? `Buys ${right}s on ${acctName()} (paper, Alpaca, Interactive Brokers; crypto options on Deribit, OKX, Bybit). Sold 1 day before expiry.` : 'Pick the underlying.'); preview(); };
      wirePills(body, 'cp', (v) => { right = v; upd(); });
      body.addEventListener('change', (e) => { if (e.target.closest('.pk-row-form')) upd(); });
      assetList(body, { cats: ['stocks', 'indexes', 'crypto'], onPick: (x) => { a = x; upd(); } });
      upd();
    },
    closeall() {
      body.innerHTML = `<div class="mode-pick"><label><input type="radio" name="scope" value="board" checked><b>Everything this board opened</b>Positions and options from its own actions.</label><label><input type="radio" name="scope" value="account"><b>Everything on the account</b>Also positions opened elsewhere.</label></div>
        <label class="field"><span>Which positions</span><select name="filter"><option value="all">All</option><option value="long">Longs and buys</option><option value="short">Shorts</option><option value="options">Options</option></select></label>`;
      ready(() => ({ config: { kind: 'close_all', scope: body.querySelector('[name=scope]:checked').value, filter: body.querySelector('[name=filter]').value } }), 'Closes at the market price. Entries still waiting on this board are cancelled too.');
    },
    more() {
      body.innerHTML = `${pills('mk', [['follow', 'Follow trade calls'], ['notify', 'Send a notification'], ['advanced', 'All options…']], 'follow')}<div class="pk-other"></div>`;
      const box = body.querySelector('.pk-other');
      const show = (k) => {
        if (k === 'follow') { box.innerHTML = `<div class="pk-row-form"><label class="field grow"><span>Cash per trade</span><input name="cash" type="number" value="100"></label><label class="field"><span>Leverage</span><input name="lev" type="number" min="1" value="1" class="n"></label><label class="field"><span>Stop if he gives none (−%)</span><input name="stop" type="number" value="5" class="n"></label></div>`; ready(() => ({ config: { kind: 'follow', amount: { type: 'usd', value: Number(box.querySelector('[name=cash]').value) }, leverage: Number(box.querySelector('[name=lev]').value), stopLossPct: Number(box.querySelector('[name=stop]').value) } }), 'Trades the coin and direction of each call a “trade calls” signal reads.'); }
        if (k === 'notify') { box.innerHTML = `<label class="field"><span>Webhook URL</span><input name="url" placeholder="https://ntfy.sh/my-topic or a Slack/Discord webhook"></label><label class="field"><span>Message</span><input name="msg" placeholder="BTC dropped 5%"></label>`; ready(() => { const url = box.querySelector('[name=url]').value.trim(); if (!/^https?:\/\//.test(url)) throw new Error('Webhook URL?'); return { config: { kind: 'notify', url, message: box.querySelector('[name=msg]').value } }; }, 'Slack, Discord, Teams, ntfy, Zapier/Make or any URL.'); }
        if (k === 'advanced') { box.innerHTML = '<p class="muted">Opens the full action editor.</p>'; ready(() => ({ advanced: true })); }
      };
      wirePills(body, 'mk', show); show('follow');
    }
  };
  el.querySelector('.pk-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    el.querySelectorAll('.pk-tabs button').forEach((x) => x.classList.toggle('on', x === b));
    fresh();
    tabs[b.dataset.tab]();
  });
  addBtn.addEventListener('click', async () => {
    try { const r = build(); addBtn.disabled = true; await add('action', r); closePicker(); }
    catch (e) { toast(e.message, true); addBtn.disabled = false; }
  });
  tabs.buysell();
}
