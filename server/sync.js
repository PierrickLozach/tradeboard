// Keeps the data folder in a remote store, for hosting where the disk does not survive a restart
// (Cloudflare Containers: the store is the Durable Object that runs the container, see deploy/cloudflare).
// On start every file is restored before the app reads it; then only what changed is sent, and for the
// append-only audit files (.jsonl) only the new bytes. The master key never leaves: it comes from TB_MASTER_KEY.
//
// Protocol (all relative to TB_SYNC_URL):
//   GET    /files                         → [{ path, size, mtime }]
//   GET    /file?path=P                   → bytes
//   PUT    /file?path=P&mtime=M           ← bytes (replaces)
//   POST   /append?path=P&offset=O&mtime=M ← bytes (409 when the stored size is not O)
//   DELETE /file?path=P
import fs from 'node:fs';
import path from 'node:path';

const LOCAL_ONLY = new Set(['master.key', '.moved-to-cloud']);
export const skipFile = (rel) => LOCAL_ONLY.has(rel) || rel.endsWith('.tmp') || rel.includes('.corrupt-') || rel.split('/').some((p) => p === 'node_modules');

export class DataSync {
  constructor({ dir, url, fetchImpl = fetch, everyMs = 15000, log = console }) {
    Object.assign(this, { dir, url: url.replace(/\/+$/, ''), fetch: fetchImpl, everyMs, log });
    this.known = new Map(); // rel → { size, mtime } as stored remotely
    this.busy = null;
    this.timer = null;
    this.stats = { puts: 0, appends: 0, deletes: 0, bytes: 0, lastSync: 0, lastError: null };
  }
  async #call(method, p, body) {
    const r = await this.fetch(this.url + p, { method, body, headers: body ? { 'content-type': 'application/octet-stream' } : {}, signal: AbortSignal.timeout(60000) });
    return r;
  }
  walk() {
    const out = [];
    const rec = (d) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(d, e.name);
        const rel = path.relative(this.dir, full).split(path.sep).join('/');
        if (skipFile(rel)) continue;
        if (e.isDirectory()) rec(full);
        else if (e.isFile()) { const st = fs.statSync(full); out.push({ rel, full, size: st.size, mtime: Math.floor(st.mtimeMs) }); }
      }
    };
    rec(this.dir);
    return out;
  }

  // every file from the store into the folder; refuses to continue (throws) when the store cannot be read,
  // so that an empty disk never overwrites the saved data
  async restore({ tries = 8 } = {}) {
    let list, lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await this.#call('GET', '/files');
        if (!r.ok) throw new Error(`store answered ${r.status}`);
        list = await r.json();
        break;
      } catch (e) { lastErr = e; await new Promise((res) => setTimeout(res, Math.min(15000, 500 * 2 ** i))); }
    }
    if (!list) throw new Error(`cannot read the saved data (${lastErr?.message}); not starting, so nothing is overwritten`);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let bytes = 0;
    for (const f of list) {
      if (skipFile(f.path) || f.path.includes('..') || path.isAbsolute(f.path)) continue;
      const r = await this.#call('GET', '/file?path=' + encodeURIComponent(f.path));
      if (!r.ok) throw new Error(`cannot read ${f.path} (${r.status})`);
      const buf = Buffer.from(await r.arrayBuffer());
      const full = path.resolve(this.dir, ...String(f.path).split('/'));
      if (!full.startsWith(path.resolve(this.dir) + path.sep)) continue; // never outside the data folder
      fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
      fs.writeFileSync(full, buf, { mode: 0o600 });
      const t = new Date(f.mtime);
      fs.utimesSync(full, t, t);
      this.known.set(f.path, { size: buf.length, mtime: Math.floor(fs.statSync(full).mtimeMs) });
      bytes += buf.length;
    }
    return { files: list.length, bytes };
  }

  async syncOnce() {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const seen = new Set();
      for (const f of this.walk()) {
        seen.add(f.rel);
        const k = this.known.get(f.rel);
        if (k && k.size === f.size && k.mtime === f.mtime) continue;
        try {
          if (k && f.rel.endsWith('.jsonl') && f.size > k.size) {
            const tail = Buffer.alloc(f.size - k.size);
            const fd = fs.openSync(f.full, 'r');
            try { fs.readSync(fd, tail, 0, tail.length, k.size); } finally { fs.closeSync(fd); }
            const r = await this.#call('POST', `/append?path=${encodeURIComponent(f.rel)}&offset=${k.size}&mtime=${f.mtime}`, tail);
            if (r.status === 409) await this.#put(f);
            else if (!r.ok) throw new Error(`append answered ${r.status}`);
            else { this.stats.appends++; this.stats.bytes += tail.length; }
          } else await this.#put(f);
          this.known.set(f.rel, { size: f.size, mtime: f.mtime });
        } catch (e) { this.stats.lastError = `${f.rel}: ${e.message}`; this.log.error?.('[sync]', this.stats.lastError); }
      }
      for (const rel of [...this.known.keys()]) {
        if (seen.has(rel)) continue;
        try { const r = await this.#call('DELETE', '/file?path=' + encodeURIComponent(rel)); if (r.ok || r.status === 404) { this.known.delete(rel); this.stats.deletes++; } }
        catch (e) { this.stats.lastError = `${rel}: ${e.message}`; }
      }
      this.stats.lastSync = Date.now();
    })().finally(() => { this.busy = null; });
    return this.busy;
  }
  async #put(f) {
    const buf = fs.readFileSync(f.full);
    const r = await this.#call('PUT', `/file?path=${encodeURIComponent(f.rel)}&mtime=${f.mtime}`, buf);
    if (!r.ok) throw new Error(`put answered ${r.status}`);
    this.stats.puts++; this.stats.bytes += buf.length;
    f.size = buf.length;
  }
  start() { this.timer = setInterval(() => this.syncOnce().catch(() => {}), this.everyMs); this.timer.unref?.(); }
  async stop() { clearInterval(this.timer); await this.busy?.catch(() => {}); await this.syncOnce(); }
}
