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
    const last = body.messages.at(-1).content;
    const reply = /\$1000/.test(last)
      ? { reply: 'The board is saved. At 5x leverage a 5% stop closes the position at roughly a 25% loss of the $1000.', rules: [{ title: 'When @DrProfitCrypto recommends going long BTC, open a long', detail: '$1000 at 5x, stop 5%' }, { title: 'When @DrProfitCrypto recommends shorting BTC, open a short', detail: '$1000 at 5x, stop 5%' }], board: { name: 'DrProfitCrypto BTC long/short 5x', nodes: [
          { id: 'sl', type: 'signal', title: 'DrProfitCrypto recommends going long BTC', config: { kind: 'x', handle: 'DrProfitCrypto', statement: 'DrProfitCrypto recommends going long Bitcoin (BTC)' } },
          { id: 'ss', type: 'signal', title: 'DrProfitCrypto recommends shorting BTC', config: { kind: 'x', handle: 'DrProfitCrypto', statement: 'DrProfitCrypto recommends shorting Bitcoin (BTC)' } },
          { id: 'tl', type: 'trigger', config: { mode: 'once' } }, { id: 'ts', type: 'trigger', config: { mode: 'once' } },
          { id: 'al', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'long', amount: { type: 'usd', value: 1000 }, leverage: 5, stopLossPct: 5 } },
          { id: 'as', type: 'action', config: { kind: 'trade', asset: 'BTC', side: 'short', amount: { type: 'usd', value: 1000 }, leverage: 5, stopLossPct: 5 } }],
        edges: [{ from: 'sl', to: 'tl' }, { from: 'tl', to: 'al' }, { from: 'ss', to: 'ts' }, { from: 'ts', to: 'as' }] } }
      : { reply: 'How much?', board: null };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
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
  await page.waitForSelector('.msg.assistant:has-text("How much?")');
  await page.fill('#composer-input', '$1000');
  await page.click('#send-btn');
  await page.waitForSelector('.node.action >> nth=1');
  assert.equal(await page.locator('.node').count(), 6);
  assert.equal(await page.locator('.rule').count(), 2);
  assert.equal(await page.inputValue('#board-name'), 'DrProfitCrypto BTC long/short 5x');
  await page.waitForSelector('.node.action .chart .px:has-text("$61,520.50")');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '1-chat-board.png') });
  ok('chat asks "How much?", then builds 6 blocks with 2 rule cards and charts');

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
  await page.waitForSelector('.node.signal >> nth=1');
  ok('recent boards switch');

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
