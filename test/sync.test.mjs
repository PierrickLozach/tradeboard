import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { FileStore } from '../deploy/cloudflare/src/files.js';
import { DataSync } from '../server/sync.js';

// the Durable Object's sql.exec(), on node:sqlite
export function sqlAdapter(db = new DatabaseSync(':memory:')) {
  return { exec: (q, ...b) => { const st = db.prepare(q); if (/^\s*select/i.test(q)) { const rows = st.all(...b); return { toArray: () => rows }; } st.run(...b); return { toArray: () => [] }; } };
}
// the same HTTP protocol the Worker serves at /store
export async function storeServer(files, { failFirst = 0 } = {}) {
  let fails = failFirst;
  const srv = http.createServer(async (req, res) => {
    if (fails-- > 0) { res.statusCode = 503; return res.end('starting'); }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = 'http://store' + req.url.replace(/^\/store/, '');
    const r = await files.handle(new Request(url, { method: req.method, body: ['GET', 'DELETE', 'HEAD'].includes(req.method) ? undefined : body }), new URL(url).pathname);
    res.statusCode = r.status;
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/store`, close: () => srv.close() };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tb-sync-'));
const quiet = { error() {}, log() {} };

test('file store: chunks over 1 MB, appends that fill the last chunk, conflicts, delete, bad paths refused', async () => {
  const f = new FileStore(sqlAdapter());
  const big = new Uint8Array(2.5 * 1024 * 1024).map((_, i) => i % 251);
  f.put('a/big.bin', big, 1);
  assert.deepEqual(Buffer.from(f.get('a/big.bin')), Buffer.from(big));
  f.put('audit/day.jsonl', new TextEncoder().encode('one\n'), 2);
  const extra = new Uint8Array(1.2 * 1024 * 1024).fill(65);
  assert.deepEqual(f.append('audit/day.jsonl', 4, extra, 3), { size: 4 + extra.length });
  assert.equal(f.get('audit/day.jsonl').length, 4 + extra.length);
  assert.equal(new TextDecoder().decode(f.get('audit/day.jsonl').subarray(0, 4)), 'one\n');
  assert.deepEqual(f.append('audit/day.jsonl', 1, new Uint8Array([1])), { conflict: true, size: 4 + extra.length }, 'an append at the wrong offset is refused');
  f.put('empty.json', new Uint8Array(0));
  assert.equal(f.get('empty.json').length, 0);
  f.delete('a/big.bin');
  assert.equal(f.get('a/big.bin'), null);
  assert.deepEqual(f.list().map((x) => x.path), ['audit/day.jsonl', 'empty.json']);
  for (const bad of ['../etc/passwd', '/abs', 'a//b', 'a/./b', '']) assert.equal((await f.handle(new Request('http://store/file?path=' + encodeURIComponent(bad)), '/file')).status, 400, bad);
});

test('sync: restore before start, then only changes (appends for audit files), deletes, final save; the master key never leaves', async () => {
  const files = new FileStore(sqlAdapter());
  files.put('db.json', new TextEncoder().encode('{"boards":[1]}'), Date.parse('2026-11-01'));
  files.put('audit/2026-11-23.jsonl', new TextEncoder().encode('{"a":1}\n'), Date.parse('2026-11-23'));
  const s = await storeServer(files);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'master.key'), 'secret-key');
  const sync = new DataSync({ dir, url: s.url, log: quiet });
  try {
    const r = await sync.restore();
    assert.equal(r.files, 2);
    assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), '{"boards":[1]}');
    assert.equal(fs.statSync(path.join(dir, 'db.json')).mtime.toISOString().slice(0, 10), '2026-11-01', 'times kept');
    // nothing changed: nothing sent
    await sync.syncOnce();
    assert.equal(sync.stats.puts + sync.stats.appends, 0);
    // a change, a new file, an audit line, a deleted file
    fs.writeFileSync(path.join(dir, 'db.json'), '{"boards":[1,2]}');
    fs.mkdirSync(path.join(dir, 'backtests'));
    fs.writeFileSync(path.join(dir, 'backtests', 'bt_1.json'), '{}');
    fs.appendFileSync(path.join(dir, 'audit', '2026-11-23.jsonl'), '{"a":2}\n');
    fs.writeFileSync(path.join(dir, 'db.json.tmp'), 'half-written');
    await sync.syncOnce();
    assert.equal(sync.stats.appends, 1, 'the audit file got only its new line');
    assert.equal(sync.stats.puts, 2);
    assert.equal(new TextDecoder().decode(files.get('audit/2026-11-23.jsonl')), '{"a":1}\n{"a":2}\n');
    assert.equal(new TextDecoder().decode(files.get('db.json')), '{"boards":[1,2]}');
    assert.equal(files.get('master.key'), null, 'the master key is never stored');
    assert.equal(files.get('db.json.tmp'), null, 'half-written files are not stored');
    fs.rmSync(path.join(dir, 'backtests', 'bt_1.json'));
    // an audit file compressed meanwhile (prune) is replaced as a whole
    fs.writeFileSync(path.join(dir, 'audit', '2026-11-23.jsonl'), 'X');
    await sync.stop();
    assert.equal(files.get('backtests/bt_1.json'), null, 'deleted locally → deleted in the store');
    assert.equal(new TextDecoder().decode(files.get('audit/2026-11-23.jsonl')), 'X');
    // a fresh container restores exactly that
    const dir2 = tmp();
    await new DataSync({ dir: dir2, url: s.url, log: quiet }).restore();
    assert.equal(fs.readFileSync(path.join(dir2, 'db.json'), 'utf8'), '{"boards":[1,2]}');
    assert.ok(!fs.existsSync(path.join(dir2, 'master.key')));
  } finally { s.close(); }
});

test('sync: waits for a store that is still starting; refuses to start (no empty overwrite) when it never answers', async () => {
  const files = new FileStore(sqlAdapter());
  files.put('db.json', new TextEncoder().encode('{}'));
  const s = await storeServer(files, { failFirst: 2 });
  try { assert.equal((await new DataSync({ dir: tmp(), url: s.url, log: quiet }).restore()).files, 1); } finally { s.close(); }
  await assert.rejects(new DataSync({ dir: tmp(), url: 'http://127.0.0.1:9/store', log: quiet }).restore({ tries: 2 }), /not starting, so nothing is overwritten/);
});

test('hosted Bedrock: keys from the environment, the provider’s region kept (an empty key region must not erase it)', async () => {
  const { complete } = await import('../server/ai/index.js');
  const saved = { ...process.env };
  process.env.AWS_SHARED_CREDENTIALS_FILE = '/nonexistent/credentials';
  process.env.AWS_ACCESS_KEY_ID = 'AKIATEST'; process.env.AWS_SECRET_ACCESS_KEY = 'secret'; delete process.env.AWS_REGION; delete process.env.AWS_DEFAULT_REGION;
  let seen;
  try {
    const r = await complete({ type: 'bedrock', model: 'eu.amazon.nova-lite-v1:0', region: 'eu-central-1', auth: 'profile', profile: 'default' }, { messages: [{ role: 'user', content: 'hi' }], maxTokens: 5 },
      async (url, opts) => { seen = { url, auth: opts.headers.authorization }; return new Response(JSON.stringify({ output: { message: { content: [{ text: 'ok' }] } } })); });
    assert.equal(r.text, 'ok');
    assert.match(seen.url, /bedrock-runtime\.eu-central-1\.amazonaws\.com/);
    assert.match(seen.auth, /Credential=AKIATEST\/\d{8}\/eu-central-1\/bedrock\/aws4_request/);
  } finally { process.env = saved; }
});
