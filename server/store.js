// Small JSON database with atomic writes, and an AES-256-GCM box for secrets
// (API keys, exchange secrets). Secrets are sealed at rest and never sent to
// the browser: the API only returns a masked hint.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFAULT_SETTINGS = {
  liveTrading: false,          // global switch: real orders on non-paper accounts
  allowPrivateUrls: false,     // feed and notification addresses in blocks may point at this computer / the local network
  maxOrderUsd: 5000,           // refuse any single order above this (margin, before leverage)
  maxLeverage: 20,
  maxOrdersPerHour: 20,
  maxAiReadsPerHour: 300,      // AI reads of posts, all boards together (cost ceiling)        // per board: more positions than this in an hour switches the board Off
  dailyLossLimitUsd: 0,        // 0 = off; stops live actions once realised loss today exceeds it
  defaultProviderId: null,     // AI provider used by the chat and by text signals
  judgeProviderId: null,       // optional cheaper provider for judging posts
  marketExchange: 'binance',   // public price data for crypto
  tickSeconds: 15,
  checkEverySeconds: 300,      // posts and news: how often each signal checks, unless it sets its own
  xSource: null,               // 'xapi' | 'twitterapiio' | 'rss' (null = first one configured)
  xRssTemplate: '',            // e.g. https://rsshub.example.com/twitter/user/{handle}
  secrets: {}                  // sealed: x = {bearerToken, twitterapiKey}
};

export function emptyDb() {
  return { version: 1, boards: [], accounts: [], providers: [], plays: [], positions: [], pending: [], paper: {}, settings: structuredClone(DEFAULT_SETTINGS) };
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'db.json');
    this.data = this.#load();
    this.timer = null;
  }
  #load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const base = emptyDb();
      return { ...base, ...d, settings: { ...base.settings, ...(d.settings || {}) } };
    } catch (e) {
      if (e.code !== 'ENOENT') {
        const bad = this.file + '.corrupt-' + Date.now();
        try { fs.renameSync(this.file, bad); } catch {}
        console.error('[store] could not read db.json, kept it as', bad, e.message);
      }
      return emptyDb();
    }
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 150);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    // keep the play log bounded
    if (this.data.plays.length > 5000) this.data.plays = this.data.plays.slice(-5000);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

export class SecretBox {
  constructor(dir, envKey = process.env.TB_MASTER_KEY) {
    let key;
    if (envKey) {
      key = /^[0-9a-f]{64}$/i.test(envKey) ? Buffer.from(envKey, 'hex') : Buffer.from(envKey, 'base64');
      if (key.length !== 32) throw new Error('TB_MASTER_KEY must be 32 bytes (64 hex chars or base64)');
    } else {
      const f = path.join(dir, 'master.key');
      try { key = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex'); }
      catch {
        key = crypto.randomBytes(32);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(f, key.toString('hex'), { mode: 0o600 });
      }
    }
    this.key = key;
  }
  seal(obj) {
    if (obj == null) return null;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  open(str) {
    if (!str) return null;
    if (!str.startsWith('v1:')) throw new Error('unknown secret format');
    const b = Buffer.from(str.slice(3), 'base64');
    if (b.length < 28) throw new Error('secret too short');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  }
}

// "sk-abc...wxyz" -> "••••wxyz"
export function mask(v) {
  if (v == null || v === '') return '';
  const s = String(v);
  return s.length <= 8 ? '••••' : '••••' + s.slice(-4);
}

export const uid = (p = '') => p + crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').toLowerCase();
