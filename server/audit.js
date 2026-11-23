// Audit trail: every check, AI read, trigger decision, order, broker call, outgoing request
// and setting change, with its time, board, block and run. Kept on disk as one JSON line per
// event (data/audit/YYYY-MM-DD.jsonl), pruned after N days, and streamed live to the app.
// Deep code (signals, brokers, AI) calls trace(); the board, run and block come from the
// async context set by the engine, so nothing has to be passed down.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import zlib from 'node:zlib';

const als = new AsyncLocalStorage();
let fallback = null;
export const LEVELS = ['debug', 'info', 'event', 'warn', 'error'];
const rank = (l) => Math.max(0, LEVELS.indexOf(l));

// run fn with more context (board, run, block, or another audit for a backtest)
export function withTrace(extra, fn) { return als.run({ ...(als.getStore() || {}), ...extra }, fn); }
export function traceContext() { return als.getStore() || {}; }
export function trace(ev) {
  const st = als.getStore() || {};
  const target = st.audit || fallback;
  if (!target || st.silent) return null;
  return target.record({ ...ev, boardId: ev.boardId ?? st.boardId, run: ev.run ?? st.run, nodeId: ev.nodeId ?? st.nodeId, source: ev.source ?? st.source });
}
// time a piece of work and record it, error included
export async function traced(ev, fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    const extra = typeof ev.after === 'function' ? ev.after(r) || {} : {};
    trace({ ...ev, after: undefined, ...extra, data: { ...(ev.data || {}), ...(extra.data || {}) }, ms: Date.now() - t0 });
    return r;
  } catch (e) {
    trace({ ...ev, after: undefined, level: ev.errorLevel || 'error', text: `${ev.text ? ev.text + ' · ' : ''}${e.message}`, data: { ...(ev.data || {}), error: e.message }, ms: Date.now() - t0 });
    throw e;
  }
}

// ------------------------------------------------------------------ redaction
const SECRET_KEY = /(secret|password|passphrase|passwd|token|api[-_]?key|apikey|accesskey|authorization|cookie|session|private|signature|credential)/i;
const SECRET_PARAM = /^(key|token|secret|signature|sig|apikey|api_key|access_token|auth|password|x-api-key)$/i;
export function redactUrl(u) {
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) if (SECRET_PARAM.test(k) || SECRET_KEY.test(k)) url.searchParams.set(k, '••••');
    if (url.username || url.password) { url.username = '••••'; url.password = ''; }
    return url.toString();
  } catch { return String(u).slice(0, 500); }
}
export function redact(v, depth = 0) {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > 4000 ? v.slice(0, 4000) + ` … (${v.length - 4000} more characters)` : v;
  if (depth > 6) return '…';
  if (Array.isArray(v)) { const a = v.slice(0, 60).map((x) => redact(x, depth + 1)); if (v.length > 60) a.push(`… ${v.length - 60} more`); return a; }
  if (typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v).slice(0, 80)) {
      if (x === undefined || typeof x === 'function') continue;
      o[k] = SECRET_KEY.test(k) && x != null && x !== '' && typeof x !== 'boolean' ? '••••' : k === 'url' && typeof x === 'string' ? redactUrl(x) : redact(x, depth + 1);
    }
    return o;
  }
  return String(v);
}

// ------------------------------------------------------------------ the store
export class Audit {
  // dir: folder for the files (null = memory only, e.g. a backtest); days: how long files are kept
  constructor({ dir = null, emit = () => {}, now = () => Date.now(), days = 30, memoryMax = 3000, minLevel = 'debug', accept = null } = {}) {
    Object.assign(this, { dir, emit, now, days, memoryMax, minLevel, accept });
    this.ring = [];
    this.queue = [];
    this.seq = 0;
    this.timer = null;
    if (dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); this.prune(); }
  }
  makeDefault() { fallback = this; return this; }
  record(ev) {
    const level = LEVELS.includes(ev.level) ? ev.level : 'info';
    if (rank(level) < rank(this.minLevel)) return null;
    if (this.accept && !this.accept({ ...ev, level })) return null;
    const at = ev.at ?? this.now();
    const out = { id: `a${at.toString(36)}${(this.seq++ % 46656).toString(36).padStart(3, '0')}${crypto.randomBytes(2).toString('hex')}`, at, level, type: ev.type || 'note' };
    for (const k of ['boardId', 'nodeId', 'run', 'source', 'title', 'text', 'ms']) if (ev[k] != null && ev[k] !== '') out[k] = k === 'title' || k === 'text' ? String(ev[k]).slice(0, 600) : ev[k];
    if (ev.data && Object.keys(ev.data).length) out.data = redact(ev.data);
    this.ring.push(out);
    if (this.ring.length > this.memoryMax) this.ring.splice(0, this.ring.length - this.memoryMax);
    if (this.dir) { this.queue.push(out); if (!this.timer) this.timer = setTimeout(() => this.flush(), 400); this.timer.unref?.(); }
    try { this.emit(out); } catch {}
    return out;
  }
  file(t) { const d = new Date(t); return path.join(this.dir, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.jsonl`); }
  flush() {
    clearTimeout(this.timer); this.timer = null;
    if (!this.dir || !this.queue.length) return;
    const by = new Map();
    for (const e of this.queue.splice(0)) { const f = this.file(e.at); by.set(f, (by.get(f) || '') + JSON.stringify(e) + '\n'); }
    for (const [f, lines] of by) { try { fs.appendFileSync(f, lines, { mode: 0o600 }); } catch (e) { console.error('[audit] cannot write', f, e.message); } }
  }
  // delete days older than the kept period; compress finished days (about 10× smaller)
  prune() {
    if (!this.dir) return;
    this.flush();
    const keep = Date.now() - Math.max(1, this.days) * 864e5;
    const today = path.basename(this.file(Date.now()));
    for (const f of fs.readdirSync(this.dir)) {
      const m = f.match(/^(\d{4})-(\d{2})-(\d{2})\.jsonl(\.gz)?$/);
      if (!m) continue;
      const full = path.join(this.dir, f);
      if (new Date(+m[1], +m[2] - 1, +m[3] + 1).getTime() < keep) { fs.rmSync(full, { force: true }); continue; }
      if (!m[4] && f !== today) {
        try {
          const gz = full + '.gz';
          const old = fs.existsSync(gz) ? zlib.gunzipSync(fs.readFileSync(gz)) : Buffer.alloc(0);
          fs.writeFileSync(gz, zlib.gzipSync(Buffer.concat([old, fs.readFileSync(full)])), { mode: 0o600 });
          fs.rmSync(full);
        } catch (e) { console.error('[audit] cannot compress', f, e.message); }
      }
    }
  }
  readDay(name) {
    const full = path.join(this.dir, name);
    let text = '';
    try { if (fs.existsSync(full + '.gz')) text += zlib.gunzipSync(fs.readFileSync(full + '.gz')).toString('utf8'); } catch {}
    try { if (fs.existsSync(full)) text += fs.readFileSync(full, 'utf8'); } catch {}
    return text;
  }
  // newest first. f: {boardId, nodeId, run, level (minimum), types[], q, from, to, before (id or time), limit, source}
  query(f = {}) {
    this.flush();
    const limit = Math.min(5000, Math.max(1, Number(f.limit) || 300));
    const min = rank(f.level || 'debug');
    const types = f.types?.length ? new Set(f.types) : null;
    const q = f.q ? String(f.q).toLowerCase() : '';
    const to = Number(f.to) || Infinity, from = Number(f.from) || 0;
    const before = f.before ? Number(f.before) : Infinity;
    const ok = (e) => e.at <= to && e.at >= from && e.at < before && rank(e.level) >= min && (!f.boardId || e.boardId === f.boardId) && (!f.nodeId || e.nodeId === f.nodeId) && (!f.run || e.run === f.run) && (!types || types.has(e.type)) && (!f.source || (f.source === 'live' ? !e.source : e.source === f.source)) && (!q || JSON.stringify(e).toLowerCase().includes(q));
    const out = [];
    if (!this.dir) {
      for (let i = this.ring.length - 1; i >= 0 && out.length < limit; i--) if (ok(this.ring[i])) out.push(this.ring[i]);
      return out;
    }
    const files = [...new Set(fs.readdirSync(this.dir).filter((x) => /^\d{4}-\d{2}-\d{2}\.jsonl(\.gz)?$/.test(x)).map((x) => x.replace(/\.gz$/, '')))].sort().reverse();
    for (const name of files) {
      const day = Date.parse(name.slice(0, 10) + 'T00:00:00');
      if (day - 864e5 > Math.min(to, before)) continue;
      if (day + 2 * 864e5 < from) break;
      const lines = this.readDay(name).split('\n');
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        if (!lines[i]) continue;
        let e; try { e = JSON.parse(lines[i]); } catch { continue; }
        if (ok(e)) out.push(e);
      }
      if (out.length >= limit) break;
    }
    return out;
  }
  all() { return this.ring.slice(); }
  stats() {
    if (!this.dir) return { events: this.ring.length };
    let bytes = 0, files = 0;
    for (const f of fs.readdirSync(this.dir)) { if (!/\.jsonl(\.gz)?$/.test(f)) continue; files++; bytes += fs.statSync(path.join(this.dir, f)).size; }
    return { files, bytes, days: this.days };
  }
}

export function toCsv(events) {
  // a cell starting with = + - @ (or tab / CR) would run as a formula in Excel or Numbers: prefix it with '
  const cell = (v) => { let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['time', 'level', 'type', 'board', 'block', 'run', 'title', 'text', 'ms', 'data'];
  return [head.join(','), ...events.map((e) => [new Date(e.at).toISOString(), e.level, e.type, e.boardId, e.nodeId, e.run, e.title, e.text, e.ms, e.data].map(cell).join(','))].join('\n') + '\n';
}

// AI usage in one shape across providers
export function usageOf(u) {
  if (!u) return undefined;
  const i = u.prompt_tokens ?? u.input_tokens ?? u.inputTokens ?? u.promptTokenCount;
  const o = u.completion_tokens ?? u.output_tokens ?? u.outputTokens ?? u.candidatesTokenCount;
  return i == null && o == null ? undefined : { in: i, out: o };
}
