// End-to-end test of the interface in Chromium (run: node test/browser/ui.pw.mjs)
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createApp } from '../../server/index.js';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), 'out');
fs.mkdirSync(OUT, { recursive: true });
let step = 0;
const ok = (msg) => console.log(`  ✔ ${++step}. ${msg}`);

// fake AI: answers the chat with a two-rule board, like the Blink screenshot
const ai = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    const body = JSON.parse(b);
    const sys = body.messages[0].content;
    const last = body.messages.at(-1).content;
    let reply;
    if (/extract the trade calls/.test(sys)) {
      const post = (last.match(/<<<(?:POST|ITEM) \w+>>>\n([\s\S]*?)\n<<<END/) || [])[1] || '';
      reply = /long/i.test(post) ? { calls: [{ asset: 'BTC', market: 'crypto', action: 'long', stopLoss: 59000, takeProfits: [64000, 66000], confidence: 0.95 }], reason: 'explicit long' }
        : /clos/i.test(post) ? { calls: [{ asset: 'BTC', action: 'close', closePct: 100, confidence: 0.95 }], reason: 'he closed' } : { calls: [], reason: 'no call' };
    } else if (/\$1000/.test(last)) {
      reply = { reply: 'The board follows every trade call @DrProfitCrypto posts, on futures at 5×, with $1000 per trade. A 5% stop is used when he gives none (≈ $250 at 5×).', rules: [{ title: 'When @DrProfitCrypto tweets a trade call, follow it with a futures trade at 5×', detail: '$1000 per trade; coin and direction from his post' }], board: { name: 'DrProfitCrypto calls 5×', nodes: [
          { id: 'sig', type: 'signal', title: 'Trade calls from @DrProfitCrypto', config: { kind: 'x', handle: 'DrProfitCrypto', mode: 'calls' } },
          { id: 'trg', type: 'trigger', config: { mode: 'every' } },
          { id: 'act', type: 'action', title: 'Follow his calls at 5×', config: { kind: 'follow', amount: { type: 'usd', value: 1000 }, instrument: 'futures', leverage: 5, stopLossPct: 5 } }],
        edges: [{ from: 'sig', to: 'trg' }, { from: 'trg', to: 'act' }] } };
    } else if (/backtest/i.test(last.split('User:').pop())) {
      reply = { reply: 'Running it now.', board: null, backtest: { days: 14 } };
    } else reply = /ready/.test(sys) ? 'ready' : { reply: 'How much per trade?', board: null };
    reply = typeof reply === 'string' ? reply : JSON.stringify(reply);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
});
await new Promise((r) => ai.listen(0, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-ui-'));
process.env.TB_TEST_HISTORY = '1';
const tb = createApp({ dataDir: dir, startEngine: false });
let btc = 61520.5;
tb.market.price = async (a) => ({ price: a.symbol === 'BTC' ? btc : 2000, change24h: -4.33 });
tb.market.candles = async () => Array.from({ length: 168 }, (_, i) => ({ t: Date.now() - (168 - i) * 36e5, c: 64000 - i * 15 + Math.sin(i / 4) * 600 }));
tb.store.data.settings.tickSeconds = 5;
const C = tb.catalog;
C.assets = async (cat, q) => ({
  stocks: [{ symbol: 'AAPL', name: 'Apple', market: 'stock', price: 347.29 }, { symbol: 'NVDA', name: 'NVIDIA', market: 'stock', price: 137.22 }],
  crypto: [{ symbol: 'BTC', name: 'Bitcoin', market: 'crypto', price: 61520.5 }, { symbol: 'ETH', name: 'Ethereum', market: 'crypto', price: 2000 }],
  commodities: [{ symbol: 'GC=F', name: 'Gold', market: 'commodity', price: 3622.6 }],
  indexes: [{ symbol: '^GSPC', name: 'S&P 500', market: 'index', price: 6910.39 }],
  forex: [{ symbol: 'EUR/USD', name: 'Euro / US dollar', market: 'forex', price: 1.099 }]
}[cat] || []).filter((r) => !q || r.symbol.includes(q.toUpperCase()) || r.name.toLowerCase().includes(q.toLowerCase()));
C.earningsCalendar = async () => [{ date: '2026-11-23', symbol: 'HPE', name: 'Hewlett Packard Enterprise', time: 'After the close', epsForecast: 1.18 }, { date: '2026-11-24', symbol: 'ZM', name: 'Zoom Communications', time: 'After the close', epsForecast: 1.5 }];
C.odds = async ({ venue }) => [{ venue, event: 'Fed Decision in December?', markets: [{ venue, id: venue === 'kalshi' ? 'KXFED-26DEC-T2.75' : '3215005', question: 'Will the Fed cut rates by 50+ bps in December?', label: '50+ bps decrease', outcomes: ['Yes', 'No'], prices: [0.12, 0.88], chance: 0.12 }] }];
C.oddsNow = async () => ({ chance: 0.12, closed: false });
C.optionChain = async () => ({ underlyingPrice: 345, source: 'test chain', contracts: [{ id: 'AAPL261224C00360000', expiry: '2026-12-24', right: 'call', strike: 360, bid: 5.3, ask: 5.5, delta: 0.31, multiplier: 100 }, { id: 'AAPL261224P00330000', expiry: '2026-12-24', right: 'put', strike: 330, bid: 4, ask: 4.2, delta: -0.28, multiplier: 100 }] });
C.nextEarnings = async () => null; C.earningsFilings = async () => []; C.transcripts = async () => [];
C.logo = async () => null;
const { runBacktest: realRun } = await import('../../server/backtest/index.js');
const btMod = await import('../../server/backtest/history.js');
void realRun; void btMod;
const srv = tb.app.listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const api = async (p, o = {}) => (await fetch(base + p, { ...o, headers: { 'content-type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined })).json();

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', (d) => d.accept());

try {
  await page.goto(base);
  // "/" is the landing page: headline, one box, plays to start from; no board yet, so no "Your boards"
  await page.waitForSelector('#home:not([hidden]) h1:has-text("Build your trading edge")');
  assert.ok(await page.locator('.home-boards').isHidden(), 'no boards yet');
  assert.equal(await page.locator('#home-plays li').count(), 6);
  assert.ok((await page.textContent('.home-idea')).length > 20, 'an example idea shows in the empty box');
  await page.click('#home-plays li:nth-child(3) button');
  assert.equal(await page.inputValue('#home-input'), 'Every Monday at 9:00, buy $100 of ETH', 'a play fills the box');
  assert.ok(await page.locator('.home-idea').isHidden(), 'the idea hides once the box has text');
  await page.fill('#home-input', '');
  await page.click('[data-act=toggle-side]');
  await page.click('.side [data-act=new-board]');
  await page.waitForSelector('#home', { state: 'hidden' });
  assert.match(new URL(page.url()).pathname, /^\/board\//, '+ New board opens a new board');
  await page.waitForSelector('.example');
  ok('landing page: headline, idea in the box, plays fill it; + New board opens an empty board with examples');

  // ---- settings: add the AI provider through the form (Bedrock fields first, then custom)
  await page.click('.top [data-act=settings]');
  await page.click('[data-add]');
  await page.selectOption('[name=type]', 'bedrock');
  assert.ok(await page.isVisible('[name=accessKeyId]'));
  assert.ok(await page.isVisible('[name=secretAccessKey]'));
  await page.selectOption('[name=auth]', 'oauth');
  assert.ok(await page.isVisible('[name=clientId]'));
  assert.ok(await page.isVisible('[name=clientSecret]'));
  assert.ok(!(await page.isVisible('[name=accessKeyId]')));
  await page.selectOption('[name=auth]', 'apikey');
  assert.ok(await page.isVisible('[name=bedrockApiKey]'));
  ok('Bedrock form switches between access keys, OAuth client id/secret and API key');
  await page.selectOption('[name=type]', 'custom');
  await page.fill('[name=baseUrl]', `http://127.0.0.1:${ai.address().port}/v1`);
  await page.fill('[name=model]', 'fake');
  await page.fill('[name=apiKey]', 'sk-test-abcdef');
  await page.click('[data-m=test]');
  await page.waitForSelector('.toast.show:has-text("Works")');
  await page.click('[data-m=save]');
  await page.waitForSelector('.item:has-text("Custom")');
  ok('AI provider tested and saved from the Settings window');
  await page.click('.set-tabs [data-tab=accounts]');
  await page.waitForSelector('.item:has-text("Paper trading") [data-bal]:has-text("balance $10,000.00")');
  await page.click('[data-add]');
  await page.selectOption('[name=exchange]', 'okx');
  assert.ok(await page.isVisible('#excreds [name=password]'), 'OKX asks for a passphrase');
  await page.selectOption('[name=exchange]', 'hyperliquid');
  assert.ok(await page.isVisible('#excreds [name=privateKey]'));
  await page.selectOption('[name=platform]', 'alpaca');
  assert.ok(await page.isVisible('[name=secret]'));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  ok('accounts tab: paper balance, exchange-specific credential fields');

  // ---- chat builds the board
  await page.fill('#composer-input', 'The second @DrProfitCrypto tweets, follow his recommendations and trade futures at x5 leverage');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.msg.assistant:has-text("How much per trade?")');
  await page.fill('#composer-input', '$1000');
  await page.click('#send-btn');
  await page.waitForSelector('.node.action');
  assert.equal(await page.locator('.node').count(), 3);
  assert.equal(await page.locator('.rule').count(), 1);
  assert.equal(await page.inputValue('#board-name'), 'DrProfitCrypto calls 5×');
  await page.waitForSelector('.node.signal .state:has-text("No call yet")');
  await page.waitForSelector('.node.trigger:has-text("Fires on every new trade call")');
  await page.waitForSelector('.node.action:has-text("the coin he calls")');
  assert.match(await page.getAttribute('.node.action .act-title', 'title'), /closes when he closes/, 'the follow rules are in the tooltip, not on the card');
  assert.equal(await page.inputValue('.node.action [data-field=amount]'), '1000');
  assert.equal(await page.inputValue('.node.action input[type=range]'), '5');
  await page.waitForSelector('.msg.assistant:has-text("needs an X source")');
  // how often it checks: 5 min by default, changed on the card, kept
  assert.equal(await page.$eval('.node.signal [data-field=everySeconds] option:checked', (o) => o.textContent), '5 min');
  assert.deepEqual(await page.$$eval('.node.signal [data-field=everySeconds] option', (os) => os.map((o) => o.textContent)), ['30 s', '1 min', '2 min', '5 min', '10 min', '15 min', '30 min', '1 h'], 'intervals from shortest to longest, the default in its place');
  await page.selectOption('.node.signal [data-field=everySeconds]', '60');
  await page.waitForFunction(() => document.querySelector('.node.signal [data-field=everySeconds]')?.value === '60');
  {
    const bidC = new URL(page.url()).pathname.split('/').pop();
    const bC = await api('/api/boards/' + bidC);
    assert.equal(bC.nodes.find((n) => n.type === 'signal').config.everySeconds, 60);
  }
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '1-chat-board.png') });
  ok('chat: "follow his recommendations at x5" → asks how much, then builds trade calls → every call → follow at 5×');

  // ---- the signal and action editors show the new options
  await page.click('.node.signal [data-act=edit-node]');
  assert.ok(await page.isChecked('[name=mode][value=calls]'));
  assert.ok(await page.isVisible('[name=assets]'));
  assert.ok(!(await page.isVisible('[name=statement]')));
  await page.check('[name=mode][value=statement]');
  assert.ok(await page.isVisible('[name=statement]'));
  await page.check('[name=mode][value=calls]');
  await page.fill('[name=assets]', 'BTC, ETH');
  await page.click('[data-m=save]');
  await page.waitForSelector('.node.signal .head .badge:has-text("BTC, ETH only")');
  await page.click('.node.action [data-act=edit-node]');
  assert.equal(await page.inputValue('[name=kind]'), 'follow');
  assert.equal(await page.inputValue('[name=famount]'), '1000');
  assert.equal(await page.inputValue('[name=fleverage]'), '5');
  assert.ok(await page.isChecked('[name=useCallLevels]'));
  await page.selectOption('[name=onOpposite]', 'close');
  await page.click('[data-m=save]');
  await page.waitForFunction(() => /closes on an opposite call/.test(document.querySelector('.node.action .act-title')?.title || ''));
  ok('editors: trade-calls mode with coin filter; follow action with amount, leverage, his levels, opposite calls');

  // ---- settings: X source and BloFin help
  await page.click('.top [data-act=settings]');
  await page.click('.set-tabs [data-tab=data]');
  await page.waitForSelector('.callout:has-text("X is not connected yet")');
  await page.fill('[name=twitterapiKey]', 'tw-test-key-123');
  await page.click('[data-save]');
  await page.waitForSelector('.callout:has-text("X is connected")');
  await page.click('.set-tabs [data-tab=accounts]');
  await page.click('[data-add]');
  await page.selectOption('[name=exchange]', 'blofin');
  assert.ok(await page.isVisible('#excreds [name=password]'), 'BloFin asks for the passphrase');
  await page.waitForSelector('.callout:has-text("BloFin is futures only")');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  ok('settings: twitterapi.io key saved (X connected); BloFin form asks key, secret, passphrase with its own help');

  // ---- manual board through the pickers
  await page.click('[data-act=new-board]');
  await page.waitForSelector('.example');
  await page.click('[data-act=add][data-type=signal]');
  await page.waitForSelector('.picker:has-text("What should it watch?")');
  for (const tab of ['Market', 'Company reports', 'News', 'Social media', 'Prediction markets']) assert.ok(await page.isVisible(`.pk-tabs button:has-text("${tab}")`), tab);
  await page.waitForSelector('.pk-row:has-text("AAPL")');
  assert.ok(await page.isVisible('.pk-row:has-text("$347.29")'));
  await page.click('.pk-subtabs [data-cat=crypto]');
  await page.click('.pk-row:has-text("BTC")');
  await page.selectOption('.pk-cond [name=op]', 'below');
  await page.fill('.pk-cond [name=value]', '70000');
  await page.click('.pk-add');
  await page.waitForSelector('.node.signal:has-text("BTC price is below 70,000")');
  await page.click('[data-act=add][data-type=action]');
  await page.click('.pk-tabs button:has-text("Long & short")');
  await page.waitForSelector('.pk-row:has-text("BTC")');
  await page.click('.pk-row:has-text("BTC")');
  await page.fill('.pk-body [name=cash]', '100');
  await page.locator('.pk-body [name=lev]').fill('3');
  await page.fill('.pk-body [name=stop]', '4');
  await page.click('.pk-add');
  await page.waitForSelector('.node.action:has-text("Long")');
  await page.click('[data-act=add][data-type=trigger]');
  await page.waitForSelector('.picker:has-text("When should it act?")');
  for (const w of ['Any time', 'Only after', 'Only before', 'On a schedule']) assert.ok(await page.isVisible(`.pk-pill:has-text("${w}")`));
  await page.click('.pk-add');
  await page.waitForSelector('.node.trigger');
  await page.waitForFunction(() => document.querySelectorAll('#edges path.hit').length === 2);
  // take profit in steps through the pencil editor
  await page.click('.node.action [data-act=edit-node]');
  await page.click('[data-add-step]');
  await page.fill('[name=sp]', '5'); await page.fill('[name=ss]', '50');
  await page.click('[data-add-step]');
  await page.locator('[name=sp]').nth(1).fill('10'); await page.locator('[name=ss]').nth(1).fill('50');
  await page.click('[data-m=save]');
  await page.click('[data-act=zoom-fit]');
  {
    const bid0 = new URL(page.url()).pathname.split('/').pop();
    const b0 = await api('/api/boards/' + bid0);
    const act0 = b0.nodes.find((n) => n.type === 'action').config;
    assert.equal(act0.leverage, 3); assert.equal(act0.stopLossPct, 4); assert.equal(act0.side, 'long');
    // remove the automatic links to test drawing them by hand
    for (const e of b0.edges) await api(`/api/boards/${bid0}/edges/${e.id}`, { method: 'DELETE' });
    await page.reload();
    await page.waitForSelector('.node.trigger');
  }
  ok('pickers: Market → BTC below 70,000; Long & short → BTC 3× stop 4%; Any time trigger links both automatically');

  // ---- connect by dragging ports
  const drag = async (fromSel, toSel) => {
    const a = await page.locator(fromSel).boundingBox(), b = await page.locator(toSel).boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
  };
  await drag('.node.signal .port.out', '.node.trigger .port.in');
  await page.waitForFunction(() => document.querySelectorAll('#edges path.hit').length === 1);
  await drag('.node.trigger .port.out', '.node.action .port.in');
  await page.waitForFunction(() => document.querySelectorAll('#edges path.hit').length === 2);
  const bid = new URL(page.url()).pathname.split('/').pop();
  let board = await api('/api/boards/' + bid);
  assert.equal(board.edges.length, 2);
  // every line ends exactly at the centre of its dots
  const miss = await page.evaluate(() => {
    const ends = [...document.querySelectorAll('#edges path:not(.hit)')].flatMap((path) => { const L = path.getTotalLength(), m = path.getScreenCTM(); return [0, L].map((t) => { const q = path.getPointAtLength(t); return [q.x * m.a + q.y * m.c + m.e, q.x * m.b + q.y * m.d + m.f]; }); });
    const dots = [...document.querySelectorAll('.port')].map((e) => { const q = e.getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2]; });
    return Math.max(...ends.map(([x, y]) => Math.min(...dots.map(([a, c]) => Math.hypot(a - x, c - y)))));
  });
  assert.ok(miss < 0.5, `line ends ${miss.toFixed(2)} px away from the dot centre`);
  ok('links drawn by dragging from a port to the next block, ending at the centre of the dots');

  // ---- drag a block by its header
  const head = await page.locator('.node.trigger .head').boundingBox();
  await page.mouse.move(head.x + 30, head.y + 8); await page.mouse.down(); await page.mouse.move(head.x + 90, head.y + 68, { steps: 5 }); await page.mouse.up();
  await page.waitForTimeout(200);
  board = await api('/api/boards/' + bid);
  const tnode = board.nodes.find((n) => n.type === 'trigger');
  assert.ok(tnode.y > 0 && tnode.x > 0);
  ok('blocks move by dragging their header, position saved');

  // ---- inline edits on the action card
  await page.fill('.node.action [data-field=amount]', '250');
  await page.press('.node.action [data-field=amount]', 'Enter');
  await page.waitForFunction(async () => true);
  await page.waitForTimeout(300);
  await page.locator('.node.action input[type=range]').fill('7');
  await page.waitForTimeout(300);
  board = await api('/api/boards/' + bid);
  const act = board.nodes.find((n) => n.type === 'action');
  assert.equal(act.config.amount.value, 250);
  assert.equal(act.config.leverage, 7);
  assert.deepEqual(act.config.takeProfitSteps, [{ pct: 5, sizePct: 50 }, { pct: 10, sizePct: 50 }]);
  ok('inline amount and leverage slider save to the board');

  // ---- trigger links
  await page.click('.node.trigger [data-act=trigger-mode][data-mode=every]');
  await page.waitForSelector('.node.trigger .sub:has-text("every time")');
  await page.click('.node.trigger [data-act=trigger-mode][data-mode=once]');
  await page.waitForSelector('.node.trigger .sub:has-text("Fires once")');
  ok('trigger: "Fire every time" / "Fire once" toggle');

  // ---- test run
  await page.click('[data-act=test-run]');
  await page.waitForSelector('.modal:has-text("Test run") >> text=would fire now');
  await page.keyboard.press('Escape');
  ok('test run shows the signal true and the trigger that would fire, without trading');

  // ---- switch on → paper order
  await page.click('#run-btn');
  await page.waitForSelector('#run-btn.on');
  await tb.engine.tick();
  await page.waitForSelector('.node.action .pos-line:has-text("Open: long")');
  // the card's price chart: hover shows the price at that time
  {
    await page.waitForSelector('.node.action .chart svg[data-hover]');
    const box = await page.locator('.node.action .chart svg').boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
    await page.mouse.move(box.x + box.width * 0.52, box.y + box.height / 2, { steps: 3 });
    await page.waitForSelector('.node.action .chart .hv-tip:not([hidden])');
    assert.match(await page.textContent('.node.action .chart .hv-tip'), /Price\s*\$[\d,.]+\s*[+−][\d.]+%/);
    await page.mouse.move(5, 5);
  }
  await page.click('[data-tab=plays]');
  await page.waitForSelector('.pos:has-text("Long BTC")');
  await page.waitForSelector('.play.order');
  await page.screenshot({ path: path.join(OUT, '2-plays.png') });
  const pos = tb.store.data.positions.find((p) => p.boardId === bid);
  assert.equal(pos.margin, 250);
  assert.equal(pos.leverage, 7);
  ok('board On: the paper long opens and shows in Plays');

  // ---- take profit step then stop
  btc = 61520.5 * 1.051; tb.market.cache?.clear?.();
  await tb.engine.tick();
  assert.ok(Math.abs(pos.qty - pos.initialQty / 2) < 1e-9, 'half closed at +5%');
  await page.click('.pos [data-act=close-pos]');
  await page.click('[data-m=ok]');
  await page.waitForSelector('.pos:has-text("Closed by hand")');
  ok('take-profit step closes half; Close button closes the rest');

  // ---- edge removal
  const hit = await page.locator('#edges path.hit').first().boundingBox();
  void hit;
  board = await api('/api/boards/' + bid);
  await api(`/api/boards/${bid}/edges/${board.edges[0].id}`, { method: 'DELETE' });
  ok('links can be removed');

  // ---- boards list
  assert.equal(await page.locator('.recent').count(), 2);
  await page.click('.recent >> nth=1');
  await page.waitForSelector('.node.signal:has-text("Trade calls from @DrProfitCrypto")');
  ok('recent boards switch');

  // ---- live follow: a post arrives (through a webhook signal in calls mode), the AI reads it, the paper trade follows
  btc = 61520.5;
  const fb = await api('/api/boards', { method: 'POST', body: { name: 'Follow via webhook' } });
  const g = await api(`/api/boards/${fb.id}/graph`, { method: 'PUT', body: { nodes: [
    { id: 'w', type: 'signal', config: { kind: 'webhook', mode: 'calls' } }, { id: 't', type: 'trigger', config: { mode: 'every' } },
    { id: 'f', type: 'action', config: { kind: 'follow', amount: { type: 'usd', value: 500 }, leverage: 3 } }], edges: [{ from: 'w', to: 't' }, { from: 't', to: 'f' }] } });
  const token = g.nodes.find((n) => n.id === 'w').config.token;
  await page.goto(base + '/board/' + fb.id);
  await page.waitForSelector('.node.signal:has-text("Trade calls sent to the webhook")');
  await page.click('#run-btn');
  await page.waitForSelector('#run-btn.on');
  await fetch(`${base}/hooks/${token}`, { method: 'POST', body: 'Going long BTC here, SL 59k, TP 64k / 66k' });
  await tb.engine.tick();
  await page.waitForSelector('.node.signal .call.long:has-text("Long BTC · stop 59,000 · TP 64,000 / 66,000")');
  await page.waitForSelector('.node.action .pos-line:has-text("Open: long")');
  const fp = tb.store.data.positions.find((p) => p.boardId === fb.id);
  assert.equal(fp.leverage, 3); assert.equal(fp.stopLossPrice, 59000); assert.deepEqual(fp.tpSteps.map((x) => x.price), [64000, 66000]);
  await page.click('[data-tab=plays]');
  await page.waitForSelector('.play.call:has-text("Long BTC")');
  await page.waitForSelector('.play.call .post:has-text("Going long BTC here")');
  await page.screenshot({ path: path.join(OUT, '4-follow.png') });
  await fetch(`${base}/hooks/${token}`, { method: 'POST', body: 'Closed BTC, done for today' });
  await tb.engine.tick();
  assert.equal(fp.status, 'closed');
  await page.waitForSelector('.play.close:has-text("He closed")');
  ok('a post with a call opens the paper trade with his stop and targets; his "closing" post closes it; Plays shows the post');

  // ---- audit trail: decisions, then every AI read, live while open, per block
  {
    tb.audit.flush();
    // the LED at the top middle: green while it checks, red when checks fail, back to green, opens the trail
    await page.waitForSelector('#health.ok .health-text:has-text("Running")');
    const box = await page.locator('#health').boundingBox(), vw = page.viewportSize().width;
    assert.ok(Math.abs(box.x + box.width / 2 - vw / 2) < 4, 'centred at the top');
    const sigNode = tb.store.data.boards.find((x) => x.id === fb.id).nodes.find((n) => n.id === 'w');
    Object.assign(sigNode.state, { error: 'connection timed out (UND_ERR_CONNECT_TIMEOUT), also after a retry', failCount: 3, failingSince: Date.now() - 120000 });
    await api(`/api/boards/${fb.id}`, { method: 'PATCH', body: { name: fb.name } });
    await page.reload();
    await page.waitForSelector('#health.bad .health-text:has-text("Checks failing · connection timed out")');
    Object.assign(sigNode.state, { error: null, failCount: 0, failingSince: null, lastCheck: Date.now() });
    await page.reload();
    await page.waitForSelector('#health.ok');
    await page.click('[data-tab=plays]');
    await page.click('.plays-audit [data-act=audit]');
    await page.waitForSelector('.audit-modal .au-row');
    assert.match(await page.textContent('.au-status'), /Running\.|Last check/, 'the status line says the board is running');
    const kinds = await page.$$eval('.audit-modal .au-row .au-main b', (xs) => xs.map((x) => x.textContent));
    assert.ok(kinds.some((t) => /^Order: /.test(t)), 'the order: ' + kinds.join(' | '));
    assert.ok(kinds.some((t) => /^Trade call: /.test(t)));
    assert.ok(kinds.some((t) => /fires$/.test(t)), 'the trigger that fired');
    assert.ok(kinds.some((t) => /Board switched On/.test(t)), 'your own change');
    await page.click('.au-show [data-level=info]');
    await page.waitForSelector('.au-row .au-k.k-ai');
    await page.click('.au-row:has(.au-k.k-ai):has-text("Long BTC")');
    await page.waitForSelector('.au-detail:has-text("The AI\'s raw answer")');
    assert.ok(await page.isVisible('.au-detail blockquote:has-text("Going long BTC here")'), 'the post the AI read');
    await page.click('.au-row:has(.au-k.k-broker)');
    await page.waitForSelector('.au-detail:has-text("Sent")');
    assert.ok(await page.isVisible('.au-detail:has-text("paper")'));
    // something happens while the window is open: it appears at the top, live
    await api(`/api/boards/${fb.id}`, { method: 'PATCH', body: { name: 'Follow via webhook (renamed)' } });
    await page.waitForSelector('.au-row:first-child:has-text("Board renamed")', { timeout: 5000 });
    await page.screenshot({ path: path.join(OUT, '10-audit.png') });
    // one block only
    await page.selectOption('.au-node', 'f');
    await page.waitForFunction(() => [...document.querySelectorAll('.au-row .au-n')].every((x) => /Follow/.test(x.textContent)));
    assert.ok(await page.isVisible('[data-export=csv]'));
    await page.keyboard.press('Escape');
    await page.click('.node.action [data-act=audit-node]');
    await page.waitForSelector('.audit-modal .au-row');
    assert.equal(await page.inputValue('.au-node'), 'f', 'opened from the card: that block only');
    await page.keyboard.press('Escape');
  }
  ok('audit trail: orders, calls, triggers and your changes; every AI read with the post and raw answer; broker calls; new events appear live; one block at a time');

  // ---- the logo goes to the landing page; boards are listed there; Back and a row return to the board; Build it builds
  {
    const boardUrl = page.url();
    await page.click('.brand');
    await page.waitForSelector('#home:not([hidden]) .home-boards:not([hidden]) li');
    assert.equal(new URL(page.url()).pathname, '/');
    assert.ok(await page.locator('#home-list li').count() >= 2, 'the boards made so far are listed');
    assert.ok(await page.isVisible('#home-list li span:has-text("Running"), #home-list li span:has-text("Not started"), #home-list li span:has-text("Off")'));
    await page.goBack();
    await page.waitForURL(boardUrl);
    await page.waitForSelector('#home', { state: 'hidden' });
    await page.click('.brand');
    const id = new URL(boardUrl).pathname.split('/').pop();
    await page.click(`#home-list a[data-id="${id}"]`);
    await page.waitForURL(boardUrl);
    await page.waitForSelector('#home', { state: 'hidden' });
    // Build it: a new board, and the text goes to the chat
    await page.click('.brand');
    const before = (await api('/api/boards')).length;
    await page.fill('#home-input', 'Every Monday at 9:00, buy $100 of ETH');
    await page.click('.home-go');
    await page.waitForSelector('#home', { state: 'hidden' });
    await page.waitForSelector('.msg.user:has-text("Every Monday at 9:00, buy $100 of ETH")');
    assert.equal((await api('/api/boards')).length, before + 1, 'Build it made a board');
    const madeUrl = page.url();
    // delete it from the landing page
    await page.click('.brand');
    const madeId = new URL(madeUrl).pathname.split('/').pop();
    await page.click(`#home-list button[data-id="${madeId}"]`);
    await page.click('.modal [data-m=ok]');
    await page.waitForFunction((x) => !document.querySelector(`#home-list a[data-id="${x}"]`), madeId);
    assert.equal((await api('/api/boards')).length, before);
    await page.goto(boardUrl);
    await page.waitForSelector('.node');
  }
  ok('the logo opens the landing page with every board; Back and a row return to it; Build it makes a board and sends the text; delete from the list');

  // ---- every picker tab on a fresh board
  await page.goto(base);
  await page.click('[data-act=toggle-side]');
  await page.click('.side [data-act=new-board]');
  await page.waitForSelector('.example');
  const addSig = async (tab) => { await page.click('[data-act=add][data-type=signal]'); await page.click(`.pk-tabs button:has-text("${tab}")`); };
  await addSig('Company reports');
  await page.waitForSelector('.pk-row:has-text("HPE")');
  assert.ok(await page.isVisible('.pk-day:has-text("Monday")'));
  await page.click('.pk-row:has-text("HPE")');
  await page.selectOption('.pk-cond [name=cond]', 'beat');
  await page.click('.pk-add');
  await page.waitForSelector('.node.signal:has-text("HPE beats the EPS estimate")');
  await addSig('Company reports');
  await page.click('.pk-pill:has-text("Earnings call")');
  await page.waitForSelector('.pk-row:has-text("ZM")');
  await page.click('.pk-row:has-text("ZM")');
  await page.fill('.pk-cond [name=st]', 'AI products are growing faster than expected');
  await page.click('.pk-add');
  await page.waitForSelector('.node.signal:has-text("earnings call")');
  await addSig('News');
  assert.ok(await page.isVisible('.pk-outlets:has-text("Bloomberg")') && await page.isVisible('.pk-outlets:has-text("Reuters")'));
  await page.uncheck('[name=o_cnbc]');
  await page.fill('.pk-body [name=kw]', 'Jensen Huang, steps down');
  await page.click('.pk-add');
  await page.waitForSelector('.node.signal:has-text("“Jensen Huang” + “steps down”")');
  await addSig('Social media');
  await page.fill('.pk-body [name=acc]', 'DegenerateNews, unusual_whales');
  await page.fill('.pk-body [name=st]', 'Jensen Huang is confirmed back as NVIDIA\'s CEO');
  await page.click('.pk-add');
  await page.waitForSelector('.node.signal:has-text("@DegenerateNews, @unusual_whales")');
  await addSig('Prediction markets');
  await page.waitForSelector('.pk-row:has-text("50+ bps decrease")');
  await page.click('.pk-pill:has-text("Kalshi")');
  await page.waitForSelector('.pk-row:has-text("50+ bps decrease")');
  await page.click('.pk-row:has-text("50+ bps decrease")');
  await page.fill('.pk-cond [name=pct]', '30');
  await page.click('.pk-add');
  await page.waitForSelector('.node.signal:has-text("Kalshi")');
  // schedule trigger (all five signals link to it)
  await page.click('[data-act=add][data-type=trigger]');
  await page.click('.pk-pill:has-text("On a schedule")');
  await page.selectOption('.pk-body [name=freq]', 'weekly');
  await page.selectOption('.pk-body [name=weekday]', '1');
  await page.fill('.pk-body [name=time]', '09:00');
  assert.ok(await page.isVisible('.pk-hint:has-text("starting the next time this comes round after you press Start")'));
  await page.click('.pk-add');
  await page.waitForSelector('.node.trigger:has-text("Acts every Monday at 09:00")');
  await page.waitForSelector('.node.trigger .meta:has-text("Next ")');
  // options and close all (link to the only trigger)
  await page.click('[data-act=add][data-type=action]');
  await page.click('.pk-tabs button:has-text("Options")');
  await page.waitForSelector('.pk-row:has-text("AAPL")');
  await page.click('.pk-row:has-text("AAPL")');
  await page.selectOption('.pk-body [name=strike]', 'otm:5');
  await page.fill('.pk-body [name=cash]', '1200');
  await page.waitForSelector('[data-prev]:has-text("AAPL 360 call")');
  assert.ok(await page.isVisible('[data-prev]:has-text("2 contracts")'));
  await page.click('.pk-add');
  await page.waitForSelector('.node.action:has-text("AAPL call")');
  await page.click('[data-act=add][data-type=action]');
  await page.click('.pk-tabs button:has-text("Close all")');
  await page.click('.pk-add');
  await page.waitForSelector('.node.action:has-text("Close all")');
  await page.click('[data-act=add][data-type=action]');
  await page.click('.pk-tabs button:has-text("Buy & sell")');
  await page.click('.pk-pill:has-text("Sell")');
  await page.click('.pk-subtabs [data-cat=commodities]');
  await page.click('.pk-row:has-text("Gold")');
  await page.check('.pk-body [name=all]');
  await page.click('.pk-add');
  await page.waitForSelector('.node.action:has-text("Everything held")');
  {
    const bid2 = new URL(page.url()).pathname.split('/').pop();
    const b2 = await api('/api/boards/' + bid2);
    const kinds = b2.nodes.map((n) => n.type === 'signal' ? n.config.kind : n.type === 'action' ? n.config.kind : 'trigger').sort();
    assert.deepEqual(kinds, ['close_all', 'earnings', 'earnings_call', 'news', 'odds', 'option', 'trade', 'trigger', 'x']);
    const t = b2.nodes.find((n) => n.type === 'trigger');
    assert.deepEqual(t.config.schedule, { freq: 'weekly', weekday: 1, time: '09:00' });
    assert.equal(b2.edges.length, 8, '5 signals → trigger → 3 actions');
    assert.deepEqual(b2.nodes.find((n) => n.config.kind === 'news').config.outlets, ['bloomberg', 'reuters', 'wsj', 'ft', 'ap']);
    assert.deepEqual(b2.nodes.find((n) => n.config.kind === 'x').config.handles, ['DegenerateNews', 'unusual_whales']);
    assert.equal(b2.nodes.find((n) => n.config.kind === 'odds').config.marketId, 'KXFED-26DEC-T2.75');
    const opt = b2.nodes.find((n) => n.config.kind === 'option').config;
    assert.equal(opt.strikeMode, 'otm'); assert.equal(opt.strikeValue, 5); assert.equal(opt.amount.value, 1200);
  }
  await page.click('[data-act=zoom-fit]');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '5-all-blocks.png') });
  // the pencil editors open on the new kinds
  await page.click('.node.trigger [data-act=edit-node]');
  assert.equal(await page.inputValue('[name=when]'), 'schedule');
  assert.equal(await page.inputValue('[name=freq]'), 'weekly');
  await page.selectOption('[name=freq]', 'monthly');
  await page.fill('[name=monthday]', '15');
  await page.click('[data-m=save]');
  await page.waitForSelector('.node.trigger:has-text("every month on day 15")');
  ok('pickers: earnings beat, earnings call, news outlets + keywords, X accounts, Kalshi odds, weekly schedule, option preview, close all, sell all; editors reopen them');

  // ---- backtest from the button, then from the chat
  {
    const bid3 = new URL(page.url()).pathname.split('/').pop();
    // a simple board: buy BTC when it is below 70,000
    await api(`/api/boards/${bid3}/graph`, { method: 'PUT', body: { nodes: [
      { id: 's', type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'below', value: 70000 } }, { id: 't', type: 'trigger', config: { when: 'anytime' } },
      { id: 'a', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', leverage: 2, amount: { type: 'usd', value: 1000 }, stopLossPct: 5 } }], edges: [{ from: 's', to: 't' }, { from: 't', to: 'a' }] } });
    await page.reload();
    await page.waitForSelector('.node.action');
    await page.click('[data-act=backtest]');
    await page.waitForSelector('.modal:has-text("Backtest")');
    await page.click('[data-days] [data-d="7"]');
    await page.fill('[name=startBalance]', '5000');
    // 10% of the cash per trade by default: the form says what the first trade puts in
    assert.equal(await page.inputValue('[name=perType]'), 'pct');
    await page.waitForSelector('.bt-exposure:has-text("First trade: $500 of margin × 2 = $1,000")');
    await page.click('[data-run]');
    await page.waitForSelector('.bt-verdict', { timeout: 60000 });
    const verdict = await page.textContent('.bt-verdict');
    assert.match(verdict, /in 7 days/);
    assert.ok(await page.isVisible('.bt-period:has-text("10% of the cash per trade")'));
    assert.ok(await page.isVisible('.bt-stat:has-text("Margin per trade")'));
    const firstMargin = await page.textContent('.bt-table tbody tr:first-child td:nth-child(2)');
    assert.match(firstMargin, /\$500/, 'the first trade put 10% of $5,000 in: ' + firstMargin);
    // re-run: same period, other money settings
    const period1 = await page.textContent('.bt-period');
    await page.click('[data-rerun]');
    await page.waitForSelector('.bt-body .callout:has-text("Re-running")');
    assert.ok(await page.isVisible('[data-days] .pk-pill.on:has-text("Same period")'));
    assert.equal(await page.inputValue('[name=startBalance]'), '5000');
    await page.selectOption('[name=perType]', 'usd');
    await page.fill('[name=perValue]', '750');
    await page.click('[data-run]');
    await page.waitForSelector('.bt-period:has-text("$750 per trade")', { timeout: 60000 });
    const period2 = await page.textContent('.bt-period');
    assert.equal(period2.split(' · ')[0], period1.split(' · ')[0], 'the same period');
    assert.match(await page.textContent('.bt-table tbody tr:first-child td:nth-child(2)'), /\$750/);
    assert.ok(await page.isVisible('.bt-stat:has-text("BTC buy & hold")'));
    assert.ok(await page.isVisible('.bt-table td:has-text("Long BTC")'));
    assert.ok(await page.isVisible('.bt-chart svg path'));
    // hover: date, the board's value and buy & hold, the dot on the line
    {
      const box = await page.locator('.bt-chart svg').boundingBox();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
      await page.waitForSelector('.bt-chart .hv-tip:not([hidden])');
      const tip = await page.textContent('.bt-chart .hv-tip');
      assert.match(tip, /This board\s*\$[\d,]+/);
      assert.match(tip, /BTC buy & hold\s*\$[\d,]+/);
      assert.match(tip, /(Ahead of|Behind) holding by \$[\d,]+/);
      assert.match(tip, /20\d\d, \d\d:\d\d/, 'the date and time');
      await page.keyboard.press('Tab'); // focus moves on; keyboard: focus the chart, arrows step
      await page.locator('.bt-chart svg').focus();
      await page.keyboard.press('End');
      const end = await page.textContent('.bt-chart .hv-tip');
      await page.keyboard.press('Home');
      assert.notEqual(await page.textContent('.bt-chart .hv-tip'), end, 'Home and End move along the chart');
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    }
    await page.screenshot({ path: path.join(OUT, '7-backtest.png') });
    await page.waitForSelector('.bt-past');
    await page.click('[data-bt-audit]');
    await page.waitForSelector('.audit-modal .au-row:has-text("Order: ")');
    assert.ok(await page.isVisible('.au-stats:has-text("in simulated time")'));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.fill('#composer-input', 'Backtest this over the last 2 weeks');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.msg.assistant:has-text("Running a backtest over the last 14 days")');
    await page.waitForSelector('.msg.assistant:has-text("Backtest over the last 14 days")', { timeout: 60000 });
    await page.click('.bt-open');
    await page.waitForSelector('.bt-verdict:has-text("in 14 days")');
    await page.keyboard.press('Escape');
  }
  ok('backtest: from the button (7 days, $5,000) with verdict, stats, chart and trades; from the chat (“over the last 2 weeks”) with the result posted back');

  // ---- light / dark mode
  {
    const theme = () => page.evaluate(() => ({ set: document.documentElement.dataset.theme || null, bg: getComputedStyle(document.body).backgroundColor, card: getComputedStyle(document.querySelector('.node')).backgroundColor }));
    const before = await theme();
    assert.equal(before.set, null, 'follows the system at first');
    assert.equal(await page.getAttribute('[data-act=toggle-theme]', 'title'), 'Switch to dark mode');
    await page.click('[data-act=toggle-theme]');
    const dark = await theme();
    assert.equal(dark.set, 'dark');
    assert.notEqual(dark.card, before.card, 'the cards change colour');
    assert.equal(await page.getAttribute('[data-act=toggle-theme]', 'title'), 'Switch to light mode');
    assert.ok(!(await page.isVisible('.modal')), 'the theme button does not open Settings');
    await page.reload();
    await page.waitForSelector('.node');
    assert.equal((await theme()).set, 'dark', 'remembered after a reload');
    await page.click('[data-act=zoom-fit]');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, '8-dark.png') });
    await page.click('[data-act=backtest]');
    await page.click('.bt-past');
    await page.waitForSelector('.bt-verdict');
    await page.screenshot({ path: path.join(OUT, '9-dark-backtest.png') });
    await page.keyboard.press('Escape');
    await page.click('[data-act=settings]');
    await page.waitForSelector('.modal .set-tabs');
    await page.keyboard.press('Escape');
    await page.click('[data-act=toggle-theme]');
    assert.equal((await theme()).set, 'light');
  }
  ok('the sun/moon button switches light and dark mode (remembered); the gear opens Settings');

  // ---- resize the panes: drag the bars, keyboard, double-click to reset, kept after a reload
  {
    const width = (sel) => page.locator(sel).evaluate((e) => Math.round(e.getBoundingClientRect().width));
    const drag = async (pane, dx) => { const b = await page.locator(`.pane-bar[data-pane=${pane}]`).boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + 200); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2 + dx, b.y + 200, { steps: 6 }); await page.mouse.up(); };
    const side0 = await width('.side'), left0 = await width('.left');
    await drag('side', 60);
    assert.equal(await width('.side'), side0 + 60, 'the boards list is wider');
    await drag('left', 120);
    assert.equal(await width('.left'), left0 + 120, 'the chat is wider');
    await drag('left', -2000);
    assert.equal(await width('.left'), 280, 'the chat stops at its minimum');
    await page.locator('.pane-bar[data-pane=left]').focus();
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await width('.left'), 320, 'Shift + → widens by 40 px');
    if (process.env.V) console.log('   … before reload', JSON.stringify((await api('/api/state')).settings.panes), await page.evaluate(() => localStorage.getItem('tb.panes')));
    await page.reload();
    if (process.env.V) { await page.waitForSelector('.node'); console.log('   … after reload', JSON.stringify((await api('/api/state')).settings.panes), await page.evaluate(() => localStorage.getItem('tb.panes'))); }
    await page.waitForSelector('.node');
    assert.equal(await width('.left'), 320, 'kept after a reload');
    assert.equal(await width('.side'), side0 + 60);
    // saved in the app too: another browser (empty storage) opens with the same widths
    let saved;
    for (let i = 0; i < 30; i++) { saved = (await api('/api/state')).settings.panes; if (saved?.left === 320) break; await page.waitForTimeout(100); }
    assert.deepEqual({ side: saved?.side, left: saved?.left }, { side: side0 + 60, left: 320 }, 'saved in the app even though the page reloaded right after');
    assert.ok(saved.at > 0, 'with the time it was chosen (the newest wins)');
    {
      const other = await browser.newContext({ viewport: page.viewportSize() });
      const p2 = await other.newPage();
      await p2.goto(page.url());
      await p2.waitForSelector('.node');
      await p2.waitForFunction(() => Math.round(document.querySelector('.left').getBoundingClientRect().width) === 320);
      assert.equal(await p2.locator('.side').evaluate((e) => Math.round(e.getBoundingClientRect().width)), side0 + 60);
      await other.close();
    }
    await page.locator('.pane-bar[data-pane=left]').dblclick();
    await page.locator('.pane-bar[data-pane=side]').dblclick();
    assert.equal(await width('.left'), 380, 'double-click resets');
    assert.equal(await width('.side'), 160);
    // the bar follows when the boards list is hidden
    await page.click('[data-act=toggle-side]');
    const bar = await page.locator('.pane-bar[data-pane=left]').boundingBox();
    assert.ok(Math.abs(bar.x + bar.width / 2 - 380) <= 1, 'the chat bar moves to the left edge of the hidden list');
    await page.click('[data-act=toggle-side]');
  }
  // ---- a script in a board name (from the chat or a request) is shown as text, never run
  {
    const id = new URL(page.url()).pathname.split('/').pop();
    let dialogs = 0; const onD = () => dialogs++; page.on('dialog', onD);
    await api(`/api/boards/${id}`, { method: 'PATCH', body: { name: '<img src=x onerror=alert(1)>"><svg onload=alert(2)>' } });
    await page.reload(); await page.waitForSelector('.node');
    await page.click('.brand'); await page.waitForSelector('#home-list li');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('img[src="x"], svg[onload]').count(), 0, 'no element was created from the name');
    assert.equal(dialogs, 0, 'nothing ran');
    assert.ok(await page.isVisible('#home-list li b:has-text("<img src=x onerror=alert(1)>")'), 'shown as text');
    page.off('dialog', onD);
    await api(`/api/boards/${id}`, { method: 'PATCH', body: { name: 'Board' } });
    await page.goto(`${base}/board/${id}`); await page.waitForSelector('.node');
  }
  ok('panes resize with the bars between them (drag, keyboard, double-click to reset), saved in the browser and in the app');

  // ---- picker screenshots like Blink
  await page.click('[data-act=add][data-type=signal]');
  await page.waitForSelector('.pk-row:has-text("AAPL")');
  await page.screenshot({ path: path.join(OUT, '6-signal-picker.png') });
  await page.keyboard.press('Escape');

  // ---- phone width
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '3-phone.png') });
  ok('phone layout renders');

  if (errors.length) throw new Error('browser errors: ' + errors.join(' | '));
  console.log(`\nUI test passed: ${step} checks. Screenshots in ${OUT}`);
} catch (e) {
  await page.screenshot({ path: path.join(OUT, 'failure.png') }).catch(() => {});
  console.error('\nUI test FAILED at step', step + 1, '\n', e, '\nbrowser errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  srv.close(); ai.close(); tb.shutdown();
}
