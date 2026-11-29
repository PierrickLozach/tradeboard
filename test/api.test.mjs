import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server/index.js';

let srv, base, app, aiSrv, aiBase, dir;
const aiRequests = [];
before(async () => {
  // a fake OpenAI-compatible AI that builds a board
  aiSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      aiRequests.push({ headers: req.headers, body: JSON.parse(body) });
      const reply = { reply: 'Built it.', rules: [{ title: 'When ETH drops 5% in 24h, buy $200 of ETH', detail: '$200 spot' }], board: { name: 'ETH dip buyer', nodes: [{ id: 'sig', type: 'signal', title: 'ETH drops 5% in 24h', config: { kind: 'change', asset: 'ETH', direction: 'down', pct: 5, window: '24h' } }, { id: 'trg', type: 'trigger', config: { mode: 'once' } }, { id: 'act', type: 'action', title: 'Buy $200 of ETH', config: { kind: 'trade', asset: 'ETH', side: 'buy', amount: { type: 'usd', value: 200 } } }], edges: [{ from: 'sig', to: 'trg' }, { from: 'trg', to: 'act' }] }, status: null };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
    });
  });
  await new Promise((r) => aiSrv.listen(0, '127.0.0.1', r));
  aiBase = `http://127.0.0.1:${aiSrv.address().port}/v1`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-api-'));
  app = createApp({ dataDir: dir, startEngine: false });
  // keep tests offline: the market answers from memory
  app.market.price = async () => ({ price: 2000, change24h: -1 });
  app.market.candles = async () => Array.from({ length: 100 }, (_, i) => ({ t: Date.now() - (100 - i) * 9e5, o: 2000, h: 2000, l: 2000, c: 2000 }));
  srv = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); aiSrv.close(); app.shutdown(); });

const j = async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('provider secrets are encrypted at rest and never returned', async () => {
  const r = await j('POST', '/api/providers', { type: 'custom', name: 'Fake AI', model: 'fake-1', baseUrl: aiBase, auth: 'apikey', apiKey: 'sk-very-secret-123456' });
  assert.equal(r.status, 200);
  assert.equal(r.body.secrets.apiKey, '••••3456');
  const state = await j('GET', '/api/state');
  assert.ok(!JSON.stringify(state.body).includes('very-secret'));
  app.store.flush();
  assert.ok(!fs.readFileSync(path.join(dir, 'db.json'), 'utf8').includes('very-secret'));
  // an edit with the mask or empty keeps the saved key
  await j('PATCH', '/api/providers/' + r.body.id, { apiKey: '', model: 'fake-2' });
  const t = await j('POST', '/api/providers/test', { id: r.body.id });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(aiRequests.at(-1).headers.authorization, 'Bearer sk-very-secret-123456');
  assert.equal(aiRequests.at(-1).body.model, 'fake-2');
});

test('chat builds a board through the AI and runs a test', async () => {
  const b = (await j('POST', '/api/boards', {})).body;
  const r = await j('POST', `/api/boards/${b.id}/chat`, { text: 'Buy $200 of ETH when it drops 5% in a day' });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'ETH dip buyer');
  assert.deepEqual(r.body.nodes.map((n) => n.type), ['signal', 'trigger', 'action']);
  assert.equal(r.body.edges.length, 2);
  const last = r.body.chat.at(-1);
  assert.equal(last.rules.length, 1);
  assert.match(last.text, /Built it\.\n\nChanges on the board: added ETH drops 5% in 24h, Once, when this is true, Buy \$200 of ETH\.\n\nTest run:/, 'the app lists what really changed');
  assert.ok(last.undoAt, 'the change can be undone');
  const sent = aiRequests.at(-1).body.messages.at(-1).content;
  assert.match(sent, /Current prices: ETH: 2000/);
  assert.match(sent, /User: Buy \$200 of ETH/);
  assert.equal(r.body.status, 'off', 'the AI never turns a board on by itself');
});

test('editing blocks: add, patch config, move, link, unlink, duplicate, delete', async () => {
  const b = (await j('POST', '/api/boards', { name: 'Manual' })).body;
  const s = (await j('POST', `/api/boards/${b.id}/nodes`, { type: 'signal', config: { kind: 'price', asset: 'BTC', op: 'below', value: 50000 } })).body.node;
  const t = (await j('POST', `/api/boards/${b.id}/nodes`, { type: 'trigger', config: {} })).body.node;
  const a = (await j('POST', `/api/boards/${b.id}/nodes`, { type: 'action', config: { asset: 'BTC', side: 'long', leverage: 3, amount: { type: 'usd', value: 100 } } })).body.node;
  assert.equal(s.title, 'BTC below 50000');
  assert.equal(a.title, 'Long BTC');
  let r = await j('POST', `/api/boards/${b.id}/edges`, { from: s.id, to: t.id });
  r = await j('POST', `/api/boards/${b.id}/edges`, { from: t.id, to: a.id });
  assert.equal(r.body.edges.length, 2);
  r = await j('POST', `/api/boards/${b.id}/edges`, { from: s.id, to: a.id });
  assert.equal(r.body.edges.length, 2, 'signal → action is not allowed');
  r = await j('PATCH', `/api/boards/${b.id}/nodes/${a.id}`, { config: { leverage: 7, stopLossPct: 3 } });
  const na = r.body.nodes.find((n) => n.id === a.id);
  assert.equal(na.config.leverage, 7);
  assert.equal(na.config.amount.value, 100, 'other fields kept');
  r = await j('PATCH', `/api/boards/${b.id}/nodes/${a.id}`, { x: 999, y: 111 });
  assert.equal(app.store.data.boards.find((x) => x.id === b.id).nodes.find((n) => n.id === a.id).x, 999);
  r = await j('POST', `/api/boards/${b.id}/nodes/${t.id}/duplicate`);
  assert.equal(r.body.nodes.length, 4);
  r = await j('DELETE', `/api/boards/${b.id}/edges/${r.body.edges[0].id}`);
  r = await j('DELETE', `/api/boards/${b.id}/nodes/${t.id}`);
  assert.ok(r.body.edges.every((e) => e.from !== t.id && e.to !== t.id));
  r = await j('POST', `/api/boards/${b.id}/test`);
  assert.equal(r.status, 200);
  assert.equal(r.body.report.signals[0].value, true, 'BTC at 2000 is below 50000');
});

test('run an action by hand on paper, see it in plays, close the position', async () => {
  const b = (await j('POST', '/api/boards', { name: 'Hand' })).body;
  const a = (await j('POST', `/api/boards/${b.id}/nodes`, { type: 'action', config: { asset: 'ETH', side: 'long', leverage: 2, amount: { type: 'usd', value: 100 }, stopLossPct: 5 } })).body.node;
  const r = await j('POST', `/api/boards/${b.id}/nodes/${a.id}/run`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = await j('GET', `/api/boards/${b.id}/plays`);
  assert.equal(p.body.positions[0].status, 'open');
  assert.equal(p.body.positions[0].stopLossPrice, 1900);
  assert.equal(p.body.plays[0].type, 'order');
  const c = await j('POST', `/api/positions/${p.body.positions[0].id}/close`);
  assert.equal(c.body.status, 'closed');
  const ov = await j('GET', '/api/accounts/paper/overview');
  assert.equal(ov.body.balance.currency, 'USD');
});

test('webhook URL fires the signal; unknown tokens are refused', async () => {
  const b = (await j('POST', '/api/boards', { name: 'Hook' })).body;
  const s = (await j('POST', `/api/boards/${b.id}/nodes`, { type: 'signal', config: { kind: 'webhook' } })).body.node;
  assert.match(s.config.token, /^[a-z0-9]{12,40}$/);
  let r = await fetch(`${base}/hooks/${s.config.token}`, { method: 'POST', body: 'BUY BTC', headers: { 'content-type': 'text/plain', origin: 'https://www.tradingview.com' } });
  assert.equal(r.status, 200);
  // the board is Off: the alert is not kept (it would trade late, when the board is switched On)
  assert.ok(!(app.store.data.boards.find((x) => x.id === b.id).nodes[0].state?.inbox || []).length);
  app.store.data.boards.find((x) => x.id === b.id).status = 'on';
  r = await fetch(`${base}/hooks/${s.config.token}`, { method: 'POST', body: 'BUY BTC', headers: { 'content-type': 'text/plain', origin: 'https://www.tradingview.com' } });
  assert.equal(r.status, 200);
  assert.equal(app.store.data.boards.find((x) => x.id === b.id).nodes[0].state.inbox[0].text, 'BUY BTC');
  // the same alert again within a minute is counted once
  r = await fetch(`${base}/hooks/${s.config.token}`, { method: 'POST', body: 'BUY BTC', headers: { 'content-type': 'text/plain' } });
  assert.equal(r.status, 200);
  assert.equal(app.store.data.boards.find((x) => x.id === b.id).nodes[0].state.inbox.length, 1);
  app.store.data.boards.find((x) => x.id === b.id).status = 'off';
  r = await fetch(`${base}/hooks/wrongtoken123456`, { method: 'POST', body: 'x' });
  assert.equal(r.status, 404);
});

test('cross-site requests and foreign Host headers are refused', async () => {
  let r = await j('POST', '/api/boards', {}, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  r = await j('PATCH', '/api/settings', { liveTrading: true }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(r.status, 403);
  assert.equal(app.store.data.settings.liveTrading, false);
  // DNS rebinding: a page on another name pointing at 127.0.0.1
  const res = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: srv.address().port, path: '/api/state', headers: { host: 'attacker.example' } }, resolve));
  assert.equal(res.statusCode, 403);
  res.resume();
});

test('settings: live trading switch, limits, X token stored as a secret', async () => {
  const r = await j('PATCH', '/api/settings', { maxOrderUsd: '250', maxLeverage: 10, xBearerToken: 'AAAA-x-token-9876' });
  assert.equal(r.body.maxOrderUsd, 250);
  assert.equal(r.body.xBearerToken, '••••9876');
  assert.ok(!JSON.stringify(app.store.data.settings).includes('x-token'));
  assert.equal(app.box.open(app.store.data.settings.secrets.x).bearerToken, 'AAAA-x-token-9876');
});

test('meta lists AI providers, platforms and exchanges', async () => {
  const r = await j('GET', '/api/meta');
  assert.ok(r.body.ai.some((p) => p.type === 'bedrock'));
  assert.ok(r.body.exchanges.length > 90);
  assert.deepEqual(r.body.platforms.map((p) => p.platform), ['paper', 'ccxt', 'alpaca', 'oanda', 'ibkr']);
});

test('password mode: API locked until sign in, wrong passwords throttled', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-pw-'));
  const a2 = createApp({ dataDir: d, startEngine: false, password: 'correct horse' });
  const s2 = a2.app.listen(0, '127.0.0.1');
  await new Promise((r) => s2.once('listening', r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  try {
    assert.equal((await fetch(b2 + '/api/state')).status, 401);
    assert.equal((await fetch(b2 + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'nope' }) })).status, 401);
    const ok = await fetch(b2 + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse' }) });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    assert.equal((await fetch(b2 + '/api/state', { headers: { cookie } })).status, 200);
    assert.equal((await fetch(b2 + '/api/state', { headers: { cookie: cookie.slice(0, -2) + 'xx' } })).status, 401);
    for (let i = 0; i < 5; i++) await fetch(b2 + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'bad' }) });
    assert.equal((await fetch(b2 + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse' }) })).status, 429);
  } finally { s2.close(); a2.shutdown(); }
});

test('security headers and the SPA route', async () => {
  const r = await fetch(base + '/board/whatever');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
});
