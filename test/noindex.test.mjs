// Tradeboard is private: no answer may end up in a search engine (page, files, API, sign-in page),
// and robots.txt lets crawlers read the pages (so they see the noindex) but not the API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';

let srv, base, dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-noindex-'));
  const app = createApp({ dataDir: dir, startEngine: false, fetchImpl: async () => new Response('{}') });
  srv = app.app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('every answer carries X-Robots-Tag: noindex', async () => {
  for (const p of ['/', '/index.html', '/healthz', '/api/session', '/nope', '/robots.txt']) {
    const r = await fetch(base + p);
    assert.match(r.headers.get('x-robots-tag') || '', /noindex/, p);
    assert.match(r.headers.get('x-robots-tag') || '', /nofollow/, p);
  }
});

test('the page itself says noindex too', async () => {
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
});

test('robots.txt: pages readable, API and hooks not, AI crawlers nothing', async () => {
  const r = await fetch(base + '/robots.txt');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/plain/);
  const t = await r.text();
  assert.match(t, /User-agent: \*\nDisallow: \/api\/\nDisallow: \/hooks\//);
  assert.doesNotMatch(t, /User-agent: \*\nDisallow: \/\n/);
  assert.match(t, /User-agent: GPTBot[\s\S]*Disallow: \/\n/);
});
