import { everyOptions } from './intervals.js';
let SET = {};
export const setEditorSettings = (x) => { SET = x || {}; };
const S_SETTINGS = () => SET;
// Edit windows for signals, triggers and actions.
import { modal, esc, formValues, wireShowIf } from './ui.js';

const sel = (name, label, opts, value, showIf) => `<label class="field"${showIf ? ` data-showif='${esc(JSON.stringify(showIf))}'` : ''}><span>${esc(label)}</span><select name="${name}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(value) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
const inp = (name, label, value, { showIf, ph = '', type = 'text', hint = '' } = {}) => `<label class="field"${showIf ? ` data-showif='${esc(JSON.stringify(showIf))}'` : ''}><span>${esc(label)}</span><input name="${name}" type="${type}" value="${esc(value ?? '')}" placeholder="${esc(ph)}" autocomplete="off" spellcheck="false">${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
const localDT = (iso) => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return ''; const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const fromLocal = (v) => (v ? new Date(v).toISOString() : undefined);
const numOrNull = (v) => (v === '' || v == null ? null : Number(v));
// same groups and order as the tabs of the + Signal picker
const KIND_GROUPS = [['Market', ['price', 'change', 'indicator']], ['Company reports', ['earnings', 'earnings_call']], ['News', ['news', 'rss']], ['Social media', ['x', 'instagram', 'telegram']], ['Prediction markets', ['odds']], ['Other', ['webhook', 'time']]];
const OPS = [['above', 'is above'], ['below', 'is below'], ['crosses_above', 'crosses above'], ['crosses_below', 'crosses below']];
const MARKETS = [['', 'Detect'], ['commodity', 'Commodity'], ['crypto', 'Crypto'], ['forex', 'Forex'], ['index', 'Index'], ['stock', 'Stock / ETF']]; // Detect first, then A→Z

export function editSignal(node, { kinds, onSave, isNew }) {
  const c = node?.config || { kind: 'price', asset: 'BTC', op: 'below', value: '' };
  const K = (k) => ({ kind: k });
  const text = ['x', 'telegram', 'news', 'rss', 'webhook', 'instagram'];
  const OUTLETS = [['bloomberg', 'Bloomberg'], ['reuters', 'Reuters'], ['wsj', 'WSJ'], ['ft', 'Financial Times'], ['cnbc', 'CNBC'], ['ap', 'AP']];
  const mode = c.mode || (c.kind === 'x' || c.kind === 'telegram' ? 'calls' : 'statement');
  const sideBox = (v, l) => `<label class="check"><input type="checkbox" name="cs_${v}" ${!c.sides || c.sides.includes(v) ? 'checked' : ''}>${l}</label>`;
  const hookUrl = c.token ? `${location.origin}/hooks/${c.token}` : '';
  const body = `
    <label class="field"><span>Watch</span><select name="kind">${KIND_GROUPS.map(([g, ks]) => { const opts = ks.filter((k) => kinds[k]).map((k) => [k, kinds[k].label]).sort((a, b) => a[1].localeCompare(b[1])); return opts.length ? `<optgroup label="${g}">${opts.map(([k, l]) => `<option value="${k}" ${k === c.kind ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>` : ''; }).join('')}${Object.keys(kinds).filter((k) => !KIND_GROUPS.some(([, ks]) => ks.includes(k))).map((k) => `<option value="${k}" ${k === c.kind ? 'selected' : ''}>${esc(kinds[k].label)}</option>`).join('')}</select></label>
    <div class="grid2">
      ${inp('asset', 'Asset', c.asset, { showIf: K(['price', 'change', 'indicator']), ph: 'BTC, ETH, AAPL, EUR/USD, gold' })}
      ${sel('market', 'Market', MARKETS, c.market || '', K(['price', 'change', 'indicator']))}
    </div>
    <div class="grid2" data-showif='{"kind":"price"}'>${sel('op', 'Price', OPS, c.op || 'below')}${inp('value', 'Level', c.kind === 'price' ? c.value : '', { ph: '60000', type: 'number' })}</div>
    <div class="grid3" data-showif='{"kind":"change"}'>${sel('direction', 'Direction', [['down', 'Falls'], ['up', 'Rises'], ['either', 'Moves either way']], c.direction || 'down')}${inp('pct', 'By (%)', c.pct ?? 5, { type: 'number' })}${sel('window', 'Within', [['15m', '15 min'], ['1h', '1 hour'], ['4h', '4 hours'], ['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']], c.window || '24h')}</div>
    <div data-showif='{"kind":"indicator"}' class="grid3">
      ${sel('indicator', 'Indicator', [['rsi', 'RSI'], ['ema', 'Price vs EMA'], ['sma', 'Price vs SMA'], ['ema_cross', 'EMA cross'], ['sma_cross', 'SMA cross']], c.indicator || 'rsi')}
      ${sel('timeframe', 'Candles', ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].map((x) => [x, x]), c.timeframe || '1h')}
      ${sel('iop', 'Condition', OPS, c.kind === 'indicator' ? c.op : 'below')}
      ${inp('period', 'Period', c.period ?? 14, { type: 'number', showIf: { indicator: ['rsi', 'sma', 'ema'] } })}
      ${inp('ivalue', 'RSI level', c.kind === 'indicator' ? c.value ?? 30 : 30, { type: 'number', showIf: { indicator: 'rsi' } })}
      ${inp('fast', 'Fast', c.fast ?? 20, { type: 'number', showIf: { indicator: ['sma_cross', 'ema_cross'] } })}
      ${inp('slow', 'Slow', c.slow ?? 50, { type: 'number', showIf: { indicator: ['sma_cross', 'ema_cross'] } })}
    </div>
    ${inp('handle', 'Accounts to watch', (c.handles || [c.handle]).filter(Boolean).map((h) => '@' + h).join(', '), { showIf: K(['x', 'instagram']), ph: '@DrProfitCrypto, another account', hint: 'A post from any of them counts. Reposts and replies to other people don’t.' })}
    <div class="grid2" data-showif='{"kind":["earnings","earnings_call"]}'>
      ${inp('symbol', 'Company (ticker)', c.symbol || '', { ph: 'NVDA' })}
      ${sel('econd', 'When it', [['reported', 'publishes its earnings'], ['beat', 'beats the EPS estimate'], ['miss', 'misses the EPS estimate'], ['statement', 'says that…']], c.condition || 'reported', { kind: 'earnings' })}
    </div>
    ${inp('minSurprisePct', 'By at least (%)', c.minSurprisePct ?? '', { type: 'number', ph: '0', showIf: { kind: 'earnings', econd: ['beat', 'miss'] } })}
    ${inp('estatement', 'The earnings release says that…', c.kind === 'earnings' ? c.statement || '' : '', { showIf: { kind: 'earnings', econd: 'statement' }, ph: 'raises its full-year guidance', hint: 'Read by your AI in the press release filed with the SEC.' })}
    ${inp('cstatement', 'On the call, someone says that…', c.kind === 'earnings_call' ? c.statement || '' : '', { showIf: { kind: 'earnings_call' }, ph: 'demand for AI chips is accelerating', hint: 'Read by your AI in the transcript (The Motley Fool), a few hours after the call. Empty = any new call.' })}
    <div data-showif='{"kind":"odds"}' class="list">
      <div class="callout blue">${esc(c.question || 'Pick a market with + Signal → Prediction markets.')}</div>
      <div class="grid3">${inp('outcome', 'Outcome', c.outcome || 'Yes')}${sel('oop', 'Chance', OPS, c.op || 'above')}${inp('opct', 'Level (%)', c.pct ?? 50, { type: 'number' })}</div>
    </div>
    <div class="field" data-showif='{"kind":"news"}'><span>Outlets</span><div class="kv">${OUTLETS.map(([k, l]) => `<label class="check"><input type="checkbox" name="out_${k}" ${!c.outlets || c.outlets.includes(k) ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    ${inp('channel', 'Telegram channel', c.channel || '', { showIf: K('telegram'), ph: 'channel name, from t.me/<name>', hint: 'Public channels only (the ones you can open at t.me/s/<name>). No key needed.' })}
    <div class="field" data-showif='{"kind":["x","telegram","rss","webhook","news","instagram"]}'><span>Read each new post as</span><div class="mode-pick">
      <label><input type="radio" name="mode" value="calls" ${mode === 'calls' ? 'checked' : ''}><b>Trade calls to follow</b>An AI finds the coin, long / short / close, entry, stop and targets he gives in every post.</label>
      <label><input type="radio" name="mode" value="statement" ${mode === 'statement' ? 'checked' : ''}><b>One statement</b>Yes when a post says one thing you write, e.g. “he is buying DOGE”.</label>
    </div></div>
    <div data-showif='{"kind":["x","telegram","rss","webhook","news","instagram"],"mode":"calls"}' class="list">
      ${inp('assets', 'Only these coins (optional)', (c.assets || []).join(', '), { ph: 'BTC, ETH, SOL — empty = any coin he calls' })}
      <div class="field"><span>Follow these calls</span><div class="kv">${sideBox('long', 'Longs')}${sideBox('short', 'Shorts')}${sideBox('close', 'Closes')}${sideBox('update', 'Stop / target updates')}</div></div>
      ${sel('minConfidence', 'How sure the AI must be', [['0.6', 'A bit (more trades, more mistakes)'], ['0.7', 'Fairly (default)'], ['0.85', 'Very (only explicit calls)']], String(c.minConfidence ?? 0.7))}
      <label class="check" data-showif='{"kind":"x"}'><input type="checkbox" name="includeReplies" ${c.includeReplies ? 'checked' : ''}> Also read his replies to other people (his replies to his own posts are always read)</label>
    </div>
    ${inp('query', 'Also search Google News for (optional)', c.query, { showIf: K('news'), ph: 'bitcoin ETF', hint: 'Leave empty to read the outlets above.' })}
    ${inp('url', 'Feed URL', c.url, { showIf: K('rss'), ph: 'https://www.reddit.com/r/CryptoCurrency/.rss', hint: 'Any RSS or Atom feed: blogs, Substack, Reddit (.rss), YouTube channels (https://www.youtube.com/feeds/videos.xml?channel_id=…).' })}
    ${inp('statement', 'It says that…', c.statement, { showIf: { kind: text, mode: 'statement' }, ph: 'Elon Musk says he is buying Dogecoin', hint: 'An AI reads every new item and checks that it clearly says this. Leave empty on a webhook to fire on any call.' })}
    ${inp('keywords', 'Must contain (optional)', (c.keywords || []).join(', '), { showIf: K(text), ph: 'btc|bitcoin, long', hint: 'Comma-separated; use | for alternatives. Items without them are skipped before the AI reads them (cheaper).' })}
    <label class="field" data-showif='{"kind":["x","telegram","news","rss","instagram"]}'><span>Check for new posts</span><select name="everySeconds">${everyOptions(c, S_SETTINGS())}</select><span class="hint">The default is set for the whole app in Settings → Data sources. Faster means quicker trades. On the official X API, checks that find nothing are free; twitterapi.io charges $0.00015 per check (≈ $1.30/month at 5 min, ≈ $6.50 at 1 min).</span></label>
    ${inp('at', 'Date and time', localDT(c.at), { showIf: K('time'), type: 'datetime-local' })}
    <div data-showif='{"kind":"webhook"}' class="field"><span>Webhook URL</span>${hookUrl ? `<div class="copy"><input readonly value="${esc(hookUrl)}"><button type="button" class="btn small" data-copy="${esc(hookUrl)}">Copy</button></div><span class="hint">POST anything to it (TradingView: Alert → Notifications → Webhook URL). Keep it secret: anyone with it can fire this signal. TradingView needs a public address (see the README).</span>` : '<span class="hint">The URL appears once the signal is saved.</span>'}</div>
    ${inp('title', 'Title on the board (optional)', node?.title || '', { ph: 'Written for you' })}`;
  modal({
    title: isNew ? 'New signal' : 'Edit signal', body,
    buttons: [{ label: 'Cancel', act: 'cancel' }, { label: isNew ? 'Add' : 'Save', act: 'save', kind: 'primary' }],
    onOpen: (el) => { wireShowIf(el); el.addEventListener('click', (e) => { const b = e.target.closest('[data-copy]'); if (b) { navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } }); },
    onAction: async (act, el) => {
      const v = formValues(el);
      const cfg = { kind: v.kind };
      if (['price', 'change', 'indicator'].includes(v.kind)) { cfg.asset = v.asset.trim(); if (v.market) cfg.market = v.market; else cfg.market = null; }
      if (v.kind === 'price') Object.assign(cfg, { op: v.op, value: Number(v.value) });
      if (v.kind === 'change') Object.assign(cfg, { direction: v.direction, pct: Number(v.pct), window: v.window });
      if (v.kind === 'indicator') Object.assign(cfg, { indicator: v.indicator, timeframe: v.timeframe, op: v.iop, period: Number(v.period) || undefined, value: Number(v.ivalue), fast: Number(v.fast) || undefined, slow: Number(v.slow) || undefined });
      if (v.kind === 'x' || v.kind === 'instagram') { cfg.handles = v.handle.split(/[,\s]+/).map((h) => h.replace(/^@/, '')).filter(Boolean); cfg.handle = cfg.handles[0] || ''; cfg.includeReplies = !!v.includeReplies; if (!cfg.handle) throw new Error('Which account?'); }
      if (v.kind === 'earnings' || v.kind === 'earnings_call') { cfg.symbol = v.symbol.trim().toUpperCase(); if (!cfg.symbol) throw new Error('Which company?'); cfg.statement = (v.kind === 'earnings' ? v.estatement || '' : v.cstatement || '').trim(); if (v.kind === 'earnings') { cfg.condition = v.econd; cfg.minSurprisePct = Number(v.minSurprisePct) || undefined; if (cfg.condition === 'statement' && !cfg.statement) throw new Error('What should the report say?'); } }
      if (v.kind === 'odds') { if (!c.marketId) throw new Error('Pick a market with + Signal → Prediction markets'); Object.assign(cfg, { venue: c.venue, marketId: c.marketId, question: c.question, outcome: v.outcome, op: v.oop, pct: Number(v.opct) }); }
      if (v.kind === 'news') cfg.outlets = OUTLETS.map(([k]) => k).filter((k) => el.querySelector(`[name=out_${k}]`)?.checked);
      if (v.kind === 'telegram') cfg.channel = v.channel;
      if (v.kind === 'news') cfg.query = v.query;
      if (v.kind === 'rss') cfg.url = v.url;
      if (text.includes(v.kind)) {
        cfg.mode = v.mode || 'statement';
        if (cfg.mode === 'calls') {
          cfg.assets = (v.assets || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
          cfg.sides = ['long', 'short', 'close', 'update'].filter((x) => el.querySelector(`[name=cs_${x}]`)?.checked);
          cfg.minConfidence = Number(v.minConfidence) || 0.7;
          if (!cfg.sides.length) throw new Error('Pick at least one kind of call to follow');
        }
      }
      if (text.includes(v.kind)) { cfg.statement = cfg.mode === 'calls' ? '' : v.statement; cfg.keywords = v.keywords.split(',').map((x) => x.trim()).filter(Boolean); if (v.everySeconds !== undefined) cfg.everySeconds = v.everySeconds === '' ? null : Number(v.everySeconds); if (false) cfg.everySeconds = Number(v.everySeconds); }
      if (v.kind === 'webhook' && c.token) cfg.token = c.token;
      if (v.kind === 'time') cfg.at = fromLocal(v.at);
      const needsAsset = ['price', 'change', 'indicator'].includes(v.kind) && !cfg.asset;
      if (needsAsset) throw new Error('Which asset?');
      if (v.kind === 'price' && !v.value) throw new Error('Which price level?');

      if (v.kind === 'telegram' && !v.channel.trim()) throw new Error('Which Telegram channel?');
      await onSave({ config: cfg, title: v.title.trim() });
    }
  });
}

export function editTrigger(node, { onSave, isNew }) {
  const c = node?.config || { when: 'anytime', mode: 'once', logic: 'all' };
  const when = c.when || (c.mode === 'schedule' ? 'schedule' : c.from && c.until ? 'between' : c.from ? 'after' : c.until ? 'before' : 'anytime');
  const sc = c.schedule || {};
  const freq = sc.freq || (sc.everyMinutes ? 'minutes' : 'weekly');
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const body = `
    ${sel('when', 'When should it act?', [['anytime', 'Any time'], ['after', 'Only after a time'], ['before', 'Only before a time'], ['between', 'Between two times'], ['schedule', 'On a schedule']], when)}
    ${inp('from', 'After', localDT(c.from), { type: 'datetime-local', showIf: { when: ['after', 'between', 'schedule'] }, hint: 'In your own time zone.' + (when === 'schedule' ? ' Optional on a schedule.' : '') })}
    ${inp('until', 'Before', localDT(c.until), { type: 'datetime-local', showIf: { when: ['before', 'between', 'schedule'] } })}
    <div class="grid3" data-showif='{"when":"schedule"}'>
      ${sel('freq', 'Repeat', [['minutes', 'Every few minutes'], ['hourly', 'Every hour'], ['daily', 'Every day'], ['weekdays', 'Every weekday'], ['weekly', 'Every week'], ['monthly', 'Every month']], freq)}
      ${inp('every', 'Every (minutes)', sc.every || sc.everyMinutes || 15, { type: 'number', showIf: { freq: 'minutes' } })}
      ${inp('minute', 'At minute', sc.minute ?? 0, { type: 'number', showIf: { freq: 'hourly' } })}
      ${sel('weekday', 'On', [1, 2, 3, 4, 5, 6, 0].map((i) => [String(i), DAYS[i]]), String(sc.weekday ?? 1), { freq: 'weekly' })}
      ${inp('monthday', 'On day', sc.monthday ?? 1, { type: 'number', showIf: { freq: 'monthly' } })}
      ${inp('time', 'At', sc.time || '09:00', { type: 'time', showIf: { freq: ['daily', 'weekdays', 'weekly', 'monthly'] } })}
    </div>
    ${sel('mode', 'While its signals are true, it acts', [['once', 'Once'], ['every', 'Every time they become true']], c.mode === 'every' ? 'every' : 'once', { when: ['anytime', 'after', 'before', 'between'] })}
    ${inp('cooldownMinutes', 'Wait at least (minutes) between two', c.cooldownMinutes ?? 60, { type: 'number', showIf: { mode: 'every', when: ['anytime', 'after', 'before', 'between'] } })}
    ${sel('logic', 'With several signals', [['all', 'All of them must be true'], ['any', 'Any of them is enough']], c.logic)}
    ${inp('maxFires', 'Stop after this many times (optional)', c.maxFires ?? '', { type: 'number' })}
    <p class="hint muted">With no signal connected, it acts once as soon as its time allows (or on each slot of the schedule). A schedule starts the next time it comes round after you press Start.</p>`;
  modal({
    title: isNew ? 'New trigger' : 'Edit trigger', body,
    buttons: [{ label: 'Cancel', act: 'cancel' }, { label: isNew ? 'Add' : 'Save', act: 'save', kind: 'primary' }],
    onOpen: (el) => wireShowIf(el),
    onAction: async (act, el) => {
      const v = formValues(el);
      const w = el.querySelector('[name=when]').value;
      const cfg = { when: w, logic: v.logic, from: ['after', 'between', 'schedule'].includes(w) ? fromLocal(v.from) || null : null, until: ['before', 'between', 'schedule'].includes(w) ? fromLocal(v.until) || null : null };
      if (w === 'after' && !cfg.from) throw new Error('After when?');
      if (w === 'before' && !cfg.until) throw new Error('Before when?');
      if (w === 'schedule') { cfg.mode = 'schedule'; cfg.schedule = { freq: v.freq, every: Number(v.every) || 15, minute: Number(v.minute) || 0, weekday: Number(v.weekday ?? 1), monthday: Number(v.monthday) || 1, time: v.time || '09:00' }; }
      else { cfg.mode = v.mode || 'once'; if (cfg.mode === 'every') cfg.cooldownMinutes = Number(v.cooldownMinutes) || 0; }
      if (v.maxFires) cfg.maxFires = Number(v.maxFires);
      await onSave({ config: cfg, title: '' });
    }
  });
}

export function editAction(node, { accounts, board, onSave, onRun, isNew }) {
  const c = node?.config || { kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 100 }, leverage: 1, stopLossPct: 5, takeProfitSteps: [] };
  const steps = c.takeProfitSteps || [];
  const stepRow = (s = { pct: '', sizePct: '' }) => `<div class="st"><input name="sp" type="number" placeholder="+% price" value="${esc(s.pct)}" aria-label="Price move"><input name="ss" type="number" placeholder="% of position" value="${esc(s.sizePct)}" aria-label="Share of the position"><button type="button" class="btn small" data-rm>✕</button></div>`;
  const acctOpts = [['', `Board account (${accounts.find((a) => a.id === board.accountId)?.name || 'Paper trading'})`], ...accounts.map((a) => [a.id, a.name])];
  const T = (k) => ({ kind: k });
  const body = `
    ${sel('kind', 'Do', [['trade', 'Buy, sell, long or short'], ['option', 'Buy an option (call or put)'], ['follow', 'Follow the trade call from the post'], ['close', 'Close a position'], ['close_all', 'Close all'], ['notify', 'Send a notification']], c.kind)}
    <div data-showif='{"kind":"option"}' class="list">
      <div class="grid3">${inp('oasset', 'Underlying', c.kind === 'option' ? c.asset : 'SPY', { ph: 'AAPL, SPY, ^GSPC, BTC' })}${sel('right', 'Type', [['call', 'Call'], ['put', 'Put']], c.right || 'call')}${inp('expiryDays', 'Expires in about (days)', c.expiryDays ?? 30, { type: 'number' })}</div>
      <div class="grid3">${sel('strikeMode', 'Strike', [['itm', 'In the money (%)'], ['atm', 'At the money'], ['otm', 'Out of the money (%)'], ['delta', 'Delta'], ['fixed', 'Fixed strike']], c.strikeMode || 'atm')}${inp('strikeValue', 'Value', c.strikeValue ?? '', { type: 'number', showIf: { strikeMode: ['otm', 'itm', 'delta', 'fixed'] }, ph: '5 / 0.3 / 350' })}${inp('closeDaysBeforeExpiry', 'Sell before expiry (days)', c.closeDaysBeforeExpiry ?? 1, { type: 'number' })}</div>
      <div class="grid3">${inp('oamount', 'Amount', c.kind === 'option' ? c.amount?.value : 500, { type: 'number' })}${sel('oamountType', 'In', [['usd', 'Dollars of premium'], ['contracts', 'Contracts']], c.kind === 'option' ? c.amount?.type : 'usd')}<span></span></div>
      <div class="grid2">${inp('otp', 'Take profit (+% of premium)', c.kind === 'option' ? c.takeProfitPct ?? '' : 50, { type: 'number', ph: 'none' })}${inp('osl', 'Stop (−% of premium)', c.kind === 'option' ? c.stopLossPct ?? '' : 50, { type: 'number', ph: 'none' })}</div>
    </div>
    <div data-showif='{"kind":"close_all"}' class="grid2">
      ${sel('scope', 'Close', [['board', 'Everything this board opened'], ['account', 'Everything on the account']], c.scope || 'board')}
      ${sel('cfilter', 'Which', [['all', 'All'], ['long', 'Longs and buys'], ['short', 'Shorts'], ['options', 'Options']], c.filter || 'all')}
    </div>
    <div data-showif='{"kind":"follow"}' class="list">
      <p class="hint muted">Coin and direction come from each post the signal reads. You choose the size and the risk.</p>
      <div class="grid2">
        ${inp('famount', 'Amount per trade', c.kind === 'follow' ? c.amount?.value : 100, { type: 'number' })}
        ${sel('famountType', 'In', [['usd', 'Dollars (margin)'], ['pct', '% of free balance']], c.amount?.type || 'usd')}
      </div>
      <div class="grid2">
        ${sel('instrument', 'Trade as', [['futures', 'Futures (long and short, leverage)'], ['spot', 'Spot (buy only, no leverage)']], c.instrument || 'futures')}
        ${inp('fleverage', 'Leverage (×)', c.kind === 'follow' ? c.leverage : 1, { type: 'number', showIf: { instrument: 'futures' } })}
      </div>
      <label class="check" data-showif='{"instrument":"futures"}'><input type="checkbox" name="useCallLeverage" ${c.useCallLeverage ? 'checked' : ''}> Use his leverage when he gives one (capped by Settings → Safety)</label>
      <div class="field" data-showif='{"instrument":"futures"}'><span>Follow</span><div class="kv"><label class="check"><input type="checkbox" name="fs_long" ${!c.sides || c.sides.includes('long') ? 'checked' : ''}>his longs</label><label class="check"><input type="checkbox" name="fs_short" ${!c.sides || c.sides.includes('short') ? 'checked' : ''}>his shorts</label></div></div>
      <label class="check"><input type="checkbox" name="useCallLevels" ${c.useCallLevels !== false ? 'checked' : ''}> Use his stop and targets when the post gives them</label>
      <div class="grid2">
        ${inp('fstop', 'Stop when he gives none (−% price)', c.kind === 'follow' ? c.stopLossPct ?? '' : 5, { type: 'number', ph: '5' })}
        ${inp('ftp', 'Take profit when he gives none (+%)', c.kind === 'follow' ? c.takeProfitPct ?? '' : '', { type: 'number', ph: 'none' })}
      </div>
      <label class="check"><input type="checkbox" name="followCloses" ${c.followCloses !== false ? 'checked' : ''}> Close when he says he closed or took profit</label>
      <label class="check"><input type="checkbox" name="followUpdates" ${c.followUpdates !== false ? 'checked' : ''}> Move the stop / targets when he does</label>
      ${sel('onOpposite', 'When he calls the other direction on a coin already open', [['flip', 'Close it and open the new direction'], ['close', 'Only close it'], ['ignore', 'Ignore the new call']], c.onOpposite || 'flip')}
      <div class="grid3">
        ${inp('maxChasePct', 'Skip if price is past his entry by (%)', c.maxChasePct ?? 2, { type: 'number' })}
        ${inp('entryWaitHours', 'Wait for his entry up to (hours)', c.entryWaitHours ?? 24, { type: 'number' })}
        ${inp('maxOpenPositions', 'Max open positions', c.maxOpenPositions ?? 5, { type: 'number' })}
      </div>
      <label class="check"><input type="checkbox" name="waitForEntry" ${c.waitForEntry !== false ? 'checked' : ''}> When his post gives an entry price (“long above 62k”, “buy at 58k”), wait for it</label>
    </div>
    <div class="grid2">
      ${inp('asset', 'Asset', c.asset, { showIf: T(['trade', 'close']), ph: 'BTC, ETH, AAPL, EUR/USD' })}
      ${sel('market', 'Market', MARKETS, c.market || '', T(['trade', 'close']))}
    </div>
    <div class="grid2" data-showif='{"kind":"trade"}'>
      ${sel('side', 'Side', [['long', 'Long (leveraged)'], ['short', 'Short (leveraged)'], ['buy', 'Buy (spot)'], ['sell', 'Sell (spot)']], c.side)}
      ${inp('leverage', 'Leverage (×)', c.leverage ?? 1, { type: 'number', showIf: { side: ['long', 'short'] } })}
    </div>
    <div class="grid2" data-showif='{"kind":"trade"}'>
      ${inp('amount', 'Amount', c.amount?.value ?? 100, { type: 'number' })}
      ${sel('amountType', 'In', [['usd', 'Dollars (margin)'], ['pct', '% of free balance']], c.amount?.type || 'usd')}
    </div>
    <div class="grid3" data-showif='{"kind":"trade"}'>
      ${inp('stopLossPct', 'Stop loss (−% price)', c.stopLossPct ?? '', { type: 'number', ph: 'none' })}
      ${inp('takeProfitPct', 'Take profit (+% price)', c.takeProfitPct ?? '', { type: 'number', ph: 'none' })}
      ${inp('trailingStopPct', 'Trailing stop (%)', c.trailingStopPct ?? '', { type: 'number', ph: 'none' })}
    </div>
    <div class="field" data-showif='{"kind":"trade"}'><span>Take profit in steps (replaces the single take profit)</span><div class="steps" id="steps">${steps.map(stepRow).join('')}</div><div><button type="button" class="btn small" data-add-step>+ Add a step</button></div><span class="hint">Example: +5% → close 50%, +10% → close the rest.</span></div>
    <div class="grid2" data-showif='{"kind":"close"}'>
      ${sel('closeSide', 'Which position', [['any', 'Any'], ['long', 'Long'], ['short', 'Short']], c.side || 'any')}
      ${inp('fraction', 'Close (% of it)', c.fraction ?? 100, { type: 'number' })}
    </div>
    ${sel('accountId', 'Trading account', acctOpts, c.accountId || '', T(['trade', 'close', 'follow', 'option', 'close_all']))}
    ${inp('url', 'Webhook URL', c.url, { showIf: T('notify'), ph: 'https://hooks.slack.com/services/… or https://ntfy.sh/my-topic', hint: 'Slack, Discord, Teams incoming webhooks, ntfy.sh, Zapier/Make, or your own endpoint. It receives JSON with "text" and "content".' })}
    ${inp('message', 'Message', c.message, { showIf: T('notify'), ph: 'BTC long signal fired' })}
    ${inp('title', 'Title on the board (optional)', node?.title || '', { ph: 'Written for you' })}`;
  modal({
    title: isNew ? 'New action' : 'Edit action', body,
    left: !isNew && c.kind === 'notify' ? [{ label: 'Send a test', act: 'run' }] : !isNew && c.kind !== 'follow' ? [{ label: 'Run now', act: 'run' }] : [],
    buttons: [{ label: 'Cancel', act: 'cancel' }, { label: isNew ? 'Add' : 'Save', act: 'save', kind: 'primary' }],
    onOpen: (el) => {
      wireShowIf(el);
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-add-step]')) el.querySelector('#steps').insertAdjacentHTML('beforeend', stepRow());
        const rm = e.target.closest('[data-rm]'); if (rm) rm.parentElement.remove();
      });
    },
    onAction: async (act, el) => {
      if (act === 'run') { await onRun(); return; }
      const v = formValues(el);
      const cfg = { kind: v.kind };
      if (v.kind === 'notify') Object.assign(cfg, { url: v.url.trim(), message: v.message });
      else if (v.kind === 'close_all') Object.assign(cfg, { scope: v.scope, filter: v.cfilter, accountId: v.accountId || null });
      else if (v.kind === 'option') {
        Object.assign(cfg, { asset: v.oasset.trim(), market: null, accountId: v.accountId || null, right: v.right, expiryDays: Number(v.expiryDays) || 30, strikeMode: v.strikeMode, strikeValue: v.strikeValue === '' || v.strikeValue == null ? undefined : Number(v.strikeValue), amount: { type: v.oamountType, value: Number(v.oamount) || 0 }, takeProfitPct: numOrNull(v.otp), stopLossPct: numOrNull(v.osl), closeDaysBeforeExpiry: Number(v.closeDaysBeforeExpiry) || 0 });
        if (!cfg.asset) throw new Error('Which underlying?');
        if (!(cfg.amount.value > 0)) throw new Error('How much?');
      }
      else if (v.kind === 'follow') {
        Object.assign(cfg, {
          accountId: v.accountId || null, amount: { type: v.famountType, value: Number(v.famount) || 0 }, instrument: v.instrument, leverage: Number(v.fleverage) || 1,
          useCallLeverage: !!v.useCallLeverage, useCallLevels: !!v.useCallLevels, stopLossPct: numOrNull(v.fstop), takeProfitPct: numOrNull(v.ftp),
          sides: v.instrument === 'spot' ? ['long'] : ['long', 'short'].filter((x) => el.querySelector(`[name=fs_${x}]`)?.checked),
          followCloses: !!v.followCloses, followUpdates: !!v.followUpdates, onOpposite: v.onOpposite, waitForEntry: !!v.waitForEntry,
          maxChasePct: Number(v.maxChasePct), entryWaitHours: Number(v.entryWaitHours) || 24, maxOpenPositions: Number(v.maxOpenPositions) || 5
        });
        if (!(cfg.amount.value > 0)) throw new Error('How much per trade?');
        if (!cfg.sides.length) throw new Error('Follow his longs, his shorts, or both');
      } else {
        cfg.asset = v.asset.trim(); cfg.market = v.market || null; cfg.accountId = v.accountId || null;
        if (!cfg.asset) throw new Error('Which asset?');
        if (v.kind === 'close') Object.assign(cfg, { side: v.closeSide, fraction: Number(v.fraction) || 100 });
        else {
          const sp = [...el.querySelectorAll('[name=sp]')].map((i) => i.value), ss = [...el.querySelectorAll('[name=ss]')].map((i) => i.value);
          const st = sp.map((p, i) => ({ pct: Number(p), sizePct: Number(ss[i]) })).filter((s) => s.pct > 0 && s.sizePct > 0);
          Object.assign(cfg, { side: v.side, leverage: Number(v.leverage) || 1, amount: { type: v.amountType, value: Number(v.amount) || 0 }, stopLossPct: numOrNull(v.stopLossPct), takeProfitPct: st.length ? null : numOrNull(v.takeProfitPct), trailingStopPct: numOrNull(v.trailingStopPct), takeProfitSteps: st });
          if (!(cfg.amount.value > 0)) throw new Error('How much?');
        }
      }
      await onSave({ config: cfg, title: v.title.trim() });
    }
  });
}
