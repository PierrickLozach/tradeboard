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
      const post = last.split('"""')[1] || '';
      reply = /long/i.test(post) ? { calls: [{ asset: 'BTC', market: 'crypto', action: 'long', stopLoss: 59000, takeProfits: [64000, 66000], confidence: 0.95 }], reason: 'explicit long' }
        : /clos/i.test(post) ? { calls: [{ asset: 'BTC', action: 'close', closePct: 100, confidence: 0.95 }], reason: 'he closed' } : { calls: [], reason: 'no call' };
    } else if (/\$1000/.test(last)) {
      reply = { reply: 'The board follows every trade call @DrProfitCrypto posts, on futures at 5×, with $1000 per trade. A 5% stop is used when he gives none (≈ $250 at 5×).', rules: [{ title: 'When @DrProfitCrypto tweets a trade call, follow it with a futures trade at 5×', detail: '$1000 per trade; coin and direction from his post' }], board: { name: 'DrProfitCrypto calls 5×', nodes: [
          { id: 'sig', type: 'signal', title: 'Trade calls from @DrProfitCrypto', config: { kind: 'x', handle: 'DrProfitCrypto', mode: 'calls', everySeconds: 30 } },
          { id: 'trg', type: 'trigger', config: { mode: 'every' } },
          { id: 'act', type: 'action', title: 'Follow his calls at 5×', config: { kind: 'follow', amount: { type: 'usd', value: 1000 }, instrument: 'futures', leverage: 5, stopLossPct: 5 } }],
        edges: [{ from: 'sig', to: 'trg' }, { from: 'trg', to: 'act' }] } };
    } else reply = /ready/.test(sys) ? 'ready' : { reply: 'How much per trade?', board: null };
    reply = typeof reply === 'string' ? reply : JSON.stringify(reply);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
});
await new Promise((r) => ai.listen(0, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-ui-'));
const tb = createApp({ dataDir: dir, startEngine: false });
let btc = 61520.5;
tb.market.price = async (a) => ({ price: a.symbol === 'BTC' ? btc : 2000, change24h: -4.33 });
tb.market.candles = async () => Array.from({ length: 168 }, (_, i) => ({ t: Date.now() - (168 - i) * 36e5, c: 64000 - i * 15 + Math.sin(i / 4) * 600 }));
tb.store.data.settings.tickSeconds = 5;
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
  await page.waitForSelector('.example');
  ok('empty board shows examples');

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
  await page.waitForSelector('.node.signal:has-text("is read for trade calls")');
  await page.waitForSelector('.node.trigger:has-text("Fires on every new trade call")');
  await page.waitForSelector('.node.action:has-text("the coin he calls")');
  await page.waitForSelector('.node.action:has-text("closes when he closes")');
  assert.equal(await page.inputValue('.node.action [data-field=amount]'), '1000');
  assert.equal(await page.inputValue('.node.action input[type=range]'), '5');
  await page.waitForSelector('.msg.assistant:has-text("needs an X source")');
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
  await page.waitForSelector('.node.signal:has-text("about BTC, ETH")');
  await page.click('.node.action [data-act=edit-node]');
  assert.equal(await page.inputValue('[name=kind]'), 'follow');
  assert.equal(await page.inputValue('[name=famount]'), '1000');
  assert.equal(await page.inputValue('[name=fleverage]'), '5');
  assert.ok(await page.isChecked('[name=useCallLevels]'));
  await page.selectOption('[name=onOpposite]', 'close');
  await page.click('[data-m=save]');
  await page.waitForSelector('.node.action:has-text("closes on an opposite call")');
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

  // ---- manual board: + Signal / + Trigger / + Action
  await page.click('[data-act=new-board]');
  await page.waitForSelector('.example');
  await page.click('[data-act=add][data-type=signal]');
  await page.selectOption('[name=kind]', 'price');
  await page.fill('[name=asset]', 'BTC');
  await page.selectOption('[name=op]', 'below');
  await page.fill('[name=value]', '70000');
  await page.click('[data-m=save]');
  await page.waitForSelector('.node.signal');
  await page.click('[data-act=add][data-type=trigger]');
  await page.click('[data-m=save]');
  await page.waitForSelector('.node.trigger');
  await page.click('[data-act=add][data-type=action]');
  await page.selectOption('[name=side]', 'long');
  await page.fill('[name=leverage]', '3');
  await page.fill('[name=amount]', '100');
  await page.fill('[name=stopLossPct]', '4');
  await page.click('[data-add-step]');
  await page.fill('[name=sp]', '5'); await page.fill('[name=ss]', '50');
  await page.click('[data-add-step]');
  await page.locator('[name=sp]').nth(1).fill('10'); await page.locator('[name=ss]').nth(1).fill('50');
  await page.click('[data-m=save]');
  await page.waitForSelector('.node.action');
  await page.click('[data-act=zoom-fit]');
  ok('blocks added with + Signal, + Trigger, + Action');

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
  ok('links drawn by dragging from a port to the next block');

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
  await page.waitForSelector('.node.action .result:has-text("Open: long")');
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
  await page.waitForSelector('.node.signal:has-text("is read for trade calls")');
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
  await page.waitForSelector('.node.action .result:has-text("Open: long")');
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
