// Offline: the service worker Tradeboard serves at /sw.js. The list of the app's files and its
// version (a hash of them) are worked out when the server starts, so a new deployment is a new
// version with nothing to remember.
//
// What it does
//   - The app (public/) is kept in the browser: Tradeboard opens with no network. Online, every file
//     still comes from the server first, so the newest version is always the one shown.
//   - Reading data (GET /api/...) always asks the server first. When the network is gone it shows
//     the last answer it got, marked with the header x-tb-offline (the time of that copy), so the
//     page can say "offline, showing the data of 14:32". Changes (POST, PATCH, DELETE) are never
//     kept or replayed: offline they fail and the page says the change was not saved.
//   - Never kept: the live events stream, audit exports, webhooks, sign-in and sign-out.
//   - The data copy is deleted when the session ends (a 401 from the server, or Sign out).
// Boards keep running on the server: being offline only stops this browser from seeing and
// changing them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function filesOf(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesOf(p, base));
    else out.push(p);
  }
  return out;
}

export function serviceWorker(publicDir) {
  const files = filesOf(publicDir).sort();
  const h = crypto.createHash('sha256').update(SW);
  for (const f of files) { h.update(path.relative(publicDir, f)); h.update(fs.readFileSync(f)); }
  const version = h.digest('hex').slice(0, 12);
  const shell = ['/', ...files.map((f) => '/' + path.relative(publicDir, f).split(path.sep).join('/')).filter((u) => u !== '/index.html')];
  return { version, body: SW.replace('__CONF__', JSON.stringify({ version, shell })) };
}

const SW = String.raw`/* Tradeboard offline (served by server/offline.js; the version changes with the app's files). */
const C = __CONF__;
const SHELL = 'tb-app-' + C.version, DATA = 'tb-data';
const NEVER = [/^\/api\/events/, /^\/api\/audit\/export/, /^\/api\/login/, /^\/api\/logout/, /^\/hooks\//];
self.addEventListener('install', (e) => {
  self.skipWaiting();                                            // network first: no mix of versions to fear
  e.waitUntil(caches.open(SHELL).then(async (c) => {
    for (const u of C.shell) { const r = await fetch(u, { cache: 'no-cache', credentials: 'same-origin' }); if (r.ok) await c.put(u, r); }
  }));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('tb-app-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});
const forget = () => caches.delete(DATA);
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'forget-data') e.waitUntil(forget());
  if (e.data && e.data.type === 'skip-waiting') self.skipWaiting();
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname === '/api/logout') { e.waitUntil(forget()); return; }   // signing out: the copy goes too
  if (NEVER.some((r) => r.test(url.pathname))) return;
  if (req.method !== 'GET') return;                              // changes always go to the server, or fail
  // the worker is kept alive until the copy is written: asked for at once (Firefox refuses a late ask)
  let saved = () => {};
  e.waitUntil(new Promise((r) => { saved = r; setTimeout(r, 30000); }));
  if (url.pathname.startsWith('/api/')) {
    e.respondWith((async () => {
      try {
        const r = await fetch(req);
        if (r.status === 401) { await forget(); saved(); return r; }   // the session ended: nothing stays behind
        if (r.ok) {
          const copy = r.clone(), headers = new Headers(copy.headers);
          headers.set('x-tb-copied-at', String(Date.now()));
          copy.blob().then((body) => caches.open(DATA).then((c) => c.put(url.pathname + url.search, new Response(body, { status: 200, headers })))).catch(() => {}).finally(saved);
        } else saved();
        return r;
      } catch (err) {
        saved();
        const hit = await caches.match(url.pathname + url.search, { cacheName: DATA });
        if (hit) {
          const headers = new Headers(hit.headers);
          headers.set('x-tb-offline', hit.headers.get('x-tb-copied-at') || '0');
          return new Response(await hit.blob(), { status: 200, headers });
        }
        return new Response(JSON.stringify({ error: 'You are offline, and this was not seen before on this device.', offline: true }), { status: 503, headers: { 'content-type': 'application/json', 'x-tb-offline': '0' } });
      }
    })());
    return;
  }
  // the app: from the server when it answers (always the newest), else the copy kept here
  e.respondWith((async () => {
    const key = req.mode === 'navigate' ? '/' : url.pathname;
    try {
      const r = await fetch(req);
      if (r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(key, copy)).catch(() => {}).finally(saved); } else saved();
      return r;
    } catch (err) {
      saved();
      const hit = await caches.match(key, { cacheName: SHELL });
      if (hit) return hit;
      throw err;
    }
  })());
});
`;
