// Moves Tradeboard's data from this computer into the Cloudflare deployment, then restarts it there.
//   node deploy/cloudflare/tools/import-data.mjs --url https://tradeboard.<you>.workers.dev --token <ADMIN_TOKEN> [--data ./data] [--yes]
// After the import, the local copy is marked as moved (data/.moved-to-cloud): it keeps its files but stops
// checking and trading, so the same board never runs twice. Delete that file to run it locally again.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { skipFile } from '../../../server/sync.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const url = (arg('url') || '').replace(/\/+$/, '');
const token = arg('token') || process.env.ADMIN_TOKEN;
const dir = path.resolve(arg('data', path.join(path.dirname(new URL(import.meta.url).pathname), '../../../data')));
if (!url || !token) { console.error('Usage: import-data.mjs --url https://… --token ADMIN_TOKEN [--data ./data]'); process.exit(1); }
const H = { authorization: 'Bearer ' + token };
const api = async (p, opts = {}) => { const r = await fetch(url + '/__admin' + p, { ...opts, headers: { ...H, ...(opts.headers || {}) } }); if (!r.ok) throw new Error(`${opts.method || 'GET'} ${p} → ${r.status} ${await r.text()}`); return r; };

const local = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const full = path.join(d, e.name); const rel = path.relative(dir, full).split(path.sep).join('/'); if (skipFile(rel)) continue; if (e.isDirectory()) walk(full); else local.push({ rel, full, size: fs.statSync(full).size, mtime: Math.floor(fs.statSync(full).mtimeMs) }); } };
walk(dir);
const remote = await (await api('/store/files')).json();
const db = JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'));
console.log(`From ${dir}: ${local.length} file(s), ${(local.reduce((s, f) => s + f.size, 0) / 1024).toFixed(0)} KB; ${db.boards.length} board(s) (${db.boards.filter((b) => b.status === 'on').length} On), ${db.positions.filter((p) => p.status === 'open').length} open position(s)`);
console.log(`To ${url}: ${remote.length} file(s) there now${remote.length ? ' — they will be REPLACED' : ''}`);
if (!process.argv.includes('--yes')) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question('Copy, restart it in the cloud, and stop this copy from trading? [y/N] ');
  rl.close();
  if (!/^y/i.test(a)) { console.log('Nothing done.'); process.exit(0); }
}
// stop the cloud copy first: it saves its own files when it stops, which must not land on top of the import
console.log('Stopping the cloud copy…');
await api('/stop', { method: 'POST' });
const after = await (await api('/store/files')).json();
for (const f of after) if (!local.some((l) => l.rel === f.path)) await api('/store/file?path=' + encodeURIComponent(f.path), { method: 'DELETE' });
for (const f of local) await api(`/store/file?path=${encodeURIComponent(f.rel)}&mtime=${f.mtime}`, { method: 'PUT', body: fs.readFileSync(f.full) });
const check = await (await api('/store/files')).json();
for (const f of local) { const r = check.find((x) => x.path === f.rel); if (!r || r.size !== f.size) throw new Error(`${f.rel} did not arrive whole`); }
console.log(`Copied and checked ${local.length} file(s).`);
fs.writeFileSync(path.join(dir, '.moved-to-cloud'), JSON.stringify({ at: Date.now(), url }), { mode: 0o600 });
console.log('This copy is marked as moved: restart the local app and it will not check or trade.');
const st = await (await api('/start', { method: 'POST' })).json();
console.log(`Cloud: running ${st.running}, ready ${st.ready}, ${st.store.files} file(s) in its store.`);
