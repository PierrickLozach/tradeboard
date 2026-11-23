// One command to put Tradeboard on Cloudflare (run it after switching the account to Workers Paid):
//   cd deploy/cloudflare && node tools/setup.mjs
// 1. checks the account can run Containers   2. builds and deploys (image + Worker + Durable Object)
// 3. sets the secrets: master key (from ../../data/master.key), app password, admin token, AWS keys for Bedrock
// 4. waits until it answers   5. copies your data and stops this Mac's copy from trading (asks first)
// Options: --password <pw>  (else one is generated and printed once)   --no-aws   --no-import
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const cf = path.resolve(here, '..');
const root = path.resolve(cf, '../..');
const wrangler = path.join(cf, 'node_modules/.bin/wrangler');
const has = (f) => process.argv.includes(f);
const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const run = (args, opts = {}) => { const r = spawnSync(wrangler, args, { cwd: cf, encoding: 'utf8', ...opts }); return { ok: r.status === 0, out: (r.stdout || '') + (r.stderr || '') }; };

console.log('1/5 Checking the Cloudflare account…');
const who = run(['whoami']);
if (!who.ok || /not authenticated/i.test(who.out)) { console.error('Sign in first: npx wrangler login'); process.exit(1); }
const list = run(['containers', 'list']);
if (/Workers Paid plan/i.test(list.out)) {
  console.error('\nThis account cannot run Containers yet: it needs the Workers Paid plan ($5/month + usage).\nUpgrade at https://dash.cloudflare.com/?to=/:account/workers/plans and run this again.');
  process.exit(2);
}

console.log('2/5 Building the image and deploying (a few minutes the first time)…');
const dep = spawnSync(wrangler, ['deploy'], { cwd: cf, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
process.stdout.write(dep.stdout || '');
if (dep.status !== 0) process.exit(dep.status || 1);
const url = (dep.stdout.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/) || [])[0];
if (!url) { console.error('Deployed, but could not read the address from wrangler; see above.'); process.exit(1); }

console.log('3/5 Setting the secrets…');
const masterKey = fs.readFileSync(path.join(root, 'data/master.key'), 'utf8').trim();
const password = arg('password') || crypto.randomBytes(12).toString('base64url');
const tokenFile = path.join(cf, '.admin-token');
const adminToken = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : crypto.randomBytes(24).toString('hex');
fs.writeFileSync(tokenFile, adminToken, { mode: 0o600 });
const secrets = { TB_MASTER_KEY: masterKey, APP_PASSWORD: password, ADMIN_TOKEN: adminToken };
if (!has('--no-aws')) {
  const ini = fs.existsSync(path.join(os.homedir(), '.aws/credentials')) ? fs.readFileSync(path.join(os.homedir(), '.aws/credentials'), 'utf8') : '';
  const sec = (ini.split(/^\[/m).find((x) => x.startsWith('default]')) || '');
  const get = (k) => (sec.match(new RegExp(`^${k}\\s*=\\s*(.+)$`, 'm')) || [])[1]?.trim();
  if (get('aws_access_key_id')) { secrets.AWS_ACCESS_KEY_ID = get('aws_access_key_id'); secrets.AWS_SECRET_ACCESS_KEY = get('aws_secret_access_key'); console.log('   AWS keys of the "default" profile copied for Bedrock (use --no-aws to skip; a key limited to Bedrock is safer)'); }
}
const tmp = path.join(os.tmpdir(), `tb-secrets-${process.pid}.json`);
fs.writeFileSync(tmp, JSON.stringify(secrets), { mode: 0o600 });
try { const r = run(['secret', 'bulk', tmp]); if (!r.ok) { console.error(r.out); process.exit(1); } } finally { fs.rmSync(tmp, { force: true }); }

console.log('4/5 Waiting for it to answer…');
let ok = false;
for (let i = 0; i < 60 && !ok; i++) {
  try { const r = await fetch(url + '/__admin/status', { headers: { authorization: 'Bearer ' + adminToken } }); if (r.ok) ok = true; } catch {}
  if (!ok) await new Promise((r) => setTimeout(r, 5000));
}
if (!ok) { console.error('No answer after 5 minutes; check the logs: npx wrangler tail'); process.exit(1); }
const first = await fetch(url + '/healthz').then((r) => r.status).catch(() => 0);
console.log(`   ${url} answers (${first}).`);

if (!has('--no-import')) {
  console.log('5/5 Copying your data (it asks before doing anything)…');
  const r = spawnSync(process.execPath, [path.join(here, 'import-data.mjs'), '--url', url, '--token', adminToken, '--data', path.join(root, 'data')], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}
console.log(`\nDone. Open ${url}\nPassword: ${password}   (not stored anywhere else: keep it in your password manager)\nAdmin token for import/restart: deploy/cloudflare/.admin-token`);
