// A stand-in for the Durable Object's file store, for running the container on your own computer:
//   node deploy/cloudflare/tools/local-store.mjs --db /tmp/tb-store.sqlite --port 8798 [--import ./data]
// then: docker run -e TB_SYNC_URL=http://host.docker.internal:8798/store ... (see DEPLOY.md)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileStore } from '../src/files.js';
import { skipFile } from '../../../server/sync.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const db = new DatabaseSync(arg('db', '/tmp/tb-store.sqlite'));
const sql = { exec: (q, ...b) => { const st = db.prepare(q); if (/^\s*select/i.test(q)) { const rows = st.all(...b); return { toArray: () => rows }; } st.run(...b); return { toArray: () => [] }; } };
const files = new FileStore(sql);

const from = arg('import');
if (from) {
  let n = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const full = path.join(d, e.name); const rel = path.relative(from, full).split(path.sep).join('/'); if (skipFile(rel)) continue; if (e.isDirectory()) walk(full); else { files.put(rel, new Uint8Array(fs.readFileSync(full)), Math.floor(fs.statSync(full).mtimeMs)); n++; } } };
  walk(from);
  console.log(`imported ${n} file(s) from ${from}`);
}
const srv = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const url = 'http://store' + req.url.replace(/^\/store/, '');
  const r = await files.handle(new Request(url, { method: req.method, body: ['GET', 'DELETE', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }), new URL(url).pathname);
  if (req.method !== 'GET') console.log(new Date().toISOString().slice(11, 19), req.method, decodeURIComponent(req.url).slice(0, 90), r.status);
  res.statusCode = r.status;
  res.end(Buffer.from(await r.arrayBuffer()));
});
srv.listen(Number(arg('port', 8798)), '0.0.0.0', () => console.log(`store on :${srv.address().port}, ${files.totals().files} file(s)`));
