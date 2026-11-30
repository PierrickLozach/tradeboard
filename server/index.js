// Tradeboard server: REST API + live events + static frontend.
import { serviceWorker } from './offline.js';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, SecretBox, mask, uid } from './store.js';
import { CATALOGUE, byType, complete } from './ai/index.js';
import { PLATFORMS, ccxtExchanges, makeBroker } from './brokers/index.js';
import { Market, resolveAsset } from './market/index.js';
import { SIGNAL_KINDS } from './signals/index.js';
import { Engine, PAPER_ACCOUNT } from './engine.js';
import { applyGraph, normalizeNode, newBoard, layout, newToken } from './board.js';
import { chat, describeTest } from './agent.js';
import { Catalog, NEWS_OUTLETS, ODDS_CATEGORIES } from './catalog.js';
import { nextSlot } from './engine.js';
import { runBacktest } from './backtest/index.js';
import { installNetwork, resilientFetch } from './net.js';
import { Audit, trace, toCsv, LEVELS } from './audit.js';
import { ipv6Words, embeddedV4 } from './urlguard.js';

// real runs: short-lived keep-alive and one retry on a fresh connection; tests pass their own fetch
function defaultFetch() { installNetwork(); return resilientFetch(); }
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ACCOUNT_SECRETS = ['apiKey', 'secret', 'password', 'uid', 'walletAddress', 'privateKey', 'login', 'twofa', 'token'];

export function createApp({ dataDir = process.env.TB_DATA || path.join(ROOT, 'data'), fetchImpl = defaultFetch(), startEngine = true, movedToCloud = null, password = process.env.APP_PASSWORD || '', allowedHosts = (process.env.ALLOWED_HOSTS || '').split(',').filter(Boolean) } = {}) {
  const store = new Store(dataDir);
  const box = new SecretBox(dataDir);
  const market = new Market({ exchange: store.data.settings.marketExchange, fetchImpl });
  const clients = new Set();
  const emit = (ev) => { const s = `data: ${JSON.stringify(ev.type === 'board' ? { type: 'board', board: publicBoard(ev.board) } : ev)}\n\n`; for (const c of clients) c.write(s); };
  const audit = new Audit({ dir: path.join(dataDir, 'audit'), emit: (ev) => emit({ type: 'audit', ev }), days: Number(store.data.settings.auditDays) || 30 }).makeDefault();
  setInterval(() => audit.prune(), 6 * 3600000).unref();
  const catalog = new Catalog({ market, fetchImpl });
  const engine = new Engine({ store, box, market, catalog, emit, fetchImpl, readsFile: path.join(dataDir, 'cache', 'ai-reads.json') });
  const db = store.data;
  let exchangesCache = null;

  const app = express();
  app.disable('x-powered-by');
  // "/API/state" must not be a different path from "/api/state" for the checks and the same one for the router (CWE-178)
  app.set('case sensitive routing', true);
  app.set('strict routing', false);
  if (allowedHosts.length && !password) throw new Error('ALLOWED_HOSTS opens Tradeboard to other computers: set APP_PASSWORD too (at least 12 characters).');
  if (password && password.length < 12) throw new Error('APP_PASSWORD must be at least 12 characters.');
  // only the first hop (Cloudflare) is trusted, so an X-Forwarded-For the client adds cannot pick the address
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

  // ---------- security headers, host check (DNS rebinding), origin check (CSRF), optional password
  // the password is part of the session key: a new APP_PASSWORD ends every session made with the old one (OWASP A07)
  const sessionKey = crypto.createHash('sha256').update(box.key).update('session').update(crypto.createHash('sha256').update(password || '').digest()).digest();
  const sign = (v) => v + '.' + crypto.createHmac('sha256', sessionKey).update(v).digest('base64url');
  // session cookie: "<expiry>:<random id>:<epoch>" signed; signing out bumps the epoch, which ends every session
  const verify = (s) => {
    if (!s || s.length > 200) return false;
    const i = s.lastIndexOf('.'); if (i < 1) return false;
    const v = s.slice(0, i); const good = sign(v);
    if (good.length !== s.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(s))) return false;
    const [exp, , epoch] = v.split(':');
    return Number(exp) > Date.now() && Number(epoch) === (Number(db.settings.sessionEpoch) || 0);
  };
  const newSession = () => sign(`${Date.now() + 30 * 864e5}:${crypto.randomBytes(16).toString('base64url')}:${Number(db.settings.sessionEpoch) || 0}`);
  const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];
  app.use((req, res, next) => {
    // a private board: never in search results, whatever links to it (header on every answer, files and API included)
    res.set({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
    const lp = req.path.toLowerCase();
    if (lp.startsWith('/hooks/')) return next(); // webhooks: any host, authenticated by their secret token
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
    if (!local && !allowedHosts.includes(host) && !password) return res.status(403).type('text').send('Unknown host. Set ALLOWED_HOSTS (and APP_PASSWORD) to open Tradeboard to other computers.');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      let originHost = null;
      if (origin) { try { originHost = new URL(origin).host; } catch { originHost = '(invalid)'; } } // "null" (sandboxed frames, file:) is refused too
      if (origin && originHost !== req.headers.host) return res.status(403).json({ error: 'Cross-site request refused' });
      if (!origin && req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: 'Cross-site request refused' });
    }
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    // account data never stays in the browser's HTTP cache (the offline copy is the service worker's, deleted on sign-out)
    if (lp.startsWith('/api/') && !lp.startsWith('/api/logo/')) res.set('Cache-Control', 'no-store');
    // everything under /api needs a session, whatever the letter case; only signing in is open
    if (password && (lp.startsWith('/api/') || lp === '/api') && !['/api/login', '/api/session'].includes(lp) && !verify(cookie(req, 'tb_sid'))) return res.status(401).json({ error: 'Sign in first', login: true });
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  // who changed what: every successful change made through the app is written to the audit trail
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || !req.path.startsWith('/api/')) return next();
    let r;
    try { r = describeChange(req); } catch { r = null; }
    if (!r) return next();
    const before = r.before?.();
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      try {
        const extra = r.after ? r.after(before) : {};
        if (extra === null) return;
        trace({ type: 'config', level: r.level || 'info', boardId: r.boardId, nodeId: r.nodeId, source: 'you', title: extra.title || r.title, text: extra.text ?? r.text, data: { request: `${req.method} ${req.path.replace(/\/hooks\/.*/, '/hooks/…')}`, ...(r.data || {}), ...(extra.data || {}) } });
      } catch {}
    });
    next();
  });
  const cfgDiff = (a = {}, b = {}) => { const d = {}; for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) if (JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])) d[k] = { from: a?.[k] ?? null, to: b?.[k] ?? null }; return d; };
  const short = (v) => { const s2 = v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v); return s2.length > 60 ? s2.slice(0, 57) + '…' : s2; };
  const diffWords = (d) => Object.entries(d).map(([k, v]) => `${k}: ${short(v.from)} → ${short(v.to)}`).join(', ');
  const nodeOf = (bid, nid) => db.boards.find((b) => b.id === bid)?.nodes.find((n) => n.id === nid);
  const boardDiff = (beforeNodes, b) => {
    const was = new Map(beforeNodes.map((n) => [n.id, n]));
    const now = new Map(b.nodes.map((n) => [n.id, n]));
    return {
      added: b.nodes.filter((n) => !was.has(n.id)).map((n) => n.title),
      removed: beforeNodes.filter((n) => !now.has(n.id)).map((n) => n.title),
      changed: b.nodes.filter((n) => was.has(n.id) && JSON.stringify(was.get(n.id).config) !== JSON.stringify(n.config)).map((n) => ({ block: n.title, changes: cfgDiff(was.get(n.id).config, n.config) }))
    };
  };
  function describeChange(req) {
    const m = req.method, p = req.path, b = req.body || {};
    let x;
    if (p === '/api/login' || /\/test$/.test(p)) return null;
    if (m === 'POST' && p === '/api/boards') return { title: 'Board created', text: b.name || 'New board', after: () => ({ data: { boardId: db.boards.at(-1)?.id } }) };
    if ((x = p.match(/^\/api\/boards\/([^/]+)$/))) {
      const id = x[1];
      const bd = db.boards.find((y) => y.id === id);
      if (m === 'DELETE') return { boardId: id, level: 'event', title: 'Board deleted', text: bd?.name };
      if (m === 'PATCH') {
        const was = { name: bd?.name, status: bd?.status, accountId: bd?.accountId };
        return { boardId: id, level: b.status ? 'event' : 'info', before: () => was, after: (w) => {
          const now = db.boards.find((y) => y.id === id) || {};
          const d = cfgDiff(w, { name: now.name, status: now.status, accountId: now.accountId });
          if (!Object.keys(d).length) return null;
          return { title: d.status ? `Board switched ${now.status === 'on' ? 'On' : 'Off'}` : d.name ? 'Board renamed' : 'Board account changed', text: diffWords(d), data: { changes: d } };
        } };
      }
    }
    if ((x = p.match(/^\/api\/boards\/([^/]+)\/(duplicate|graph|nodes|edges)(?:\/([^/]+))?(?:\/(run|reset|duplicate))?$/))) {
      const [, id, what, sub, verb] = x;
      if (what === 'duplicate') return { boardId: id, title: 'Board duplicated' };
      if (what === 'graph') { const was = structuredClone(db.boards.find((y) => y.id === id)?.nodes || []); return { boardId: id, title: 'Board replaced', after: () => ({ data: boardDiff(was, db.boards.find((y) => y.id === id)) }) }; }
      if (what === 'edges') return { boardId: id, title: m === 'DELETE' ? 'Link removed' : 'Link added', text: m === 'POST' ? `${nodeOf(id, b.from)?.title || b.from} → ${nodeOf(id, b.to)?.title || b.to}` : '' };
      if (what === 'nodes' && !sub && m === 'POST') return { boardId: id, title: 'Block added', after: () => { const n = db.boards.find((y) => y.id === id)?.nodes.at(-1); return { text: n?.title, data: { nodeId: n?.id, type: n?.type, config: n?.config } }; } };
      if (what === 'nodes' && sub && verb === 'run') return { boardId: id, nodeId: sub, level: 'event', title: 'Action run by hand', text: nodeOf(id, sub)?.title };
      if (what === 'nodes' && sub && verb === 'reset') return { boardId: id, nodeId: sub, title: 'Block reset', text: nodeOf(id, sub)?.title };
      if (what === 'nodes' && sub && verb === 'duplicate') return { boardId: id, nodeId: sub, title: 'Block duplicated', text: nodeOf(id, sub)?.title };
      if (what === 'nodes' && sub && m === 'DELETE') { const n = nodeOf(id, sub); return { boardId: id, nodeId: sub, title: 'Block deleted', text: n?.title, data: { config: n?.config } }; }
      if (what === 'nodes' && sub && m === 'PATCH') {
        if (Object.keys(b).every((k) => k === 'x' || k === 'y')) return null; // moved on the canvas
        const n = nodeOf(id, sub);
        const was = { title: n?.title, config: structuredClone(n?.config || {}) };
        return { boardId: id, nodeId: sub, before: () => was, after: (w) => {
          const now = nodeOf(id, sub) || {};
          const d = cfgDiff(w.config, now.config);
          if (w.title !== now.title) d.title = { from: w.title, to: now.title };
          if (!Object.keys(d).length && !b.resetState) return null;
          return { title: `Block changed: ${now.title}`, text: diffWords(d) || 'state reset', data: { changes: d } };
        } };
      }
    }
    if ((x = p.match(/^\/api\/boards\/([^/]+)\/backtest$/))) return { boardId: x[1], title: 'Backtest started', text: `${b.days || 30} days${b.changes?.length ? ' with other settings' : ''}`, data: { params: b } };
    if ((x = p.match(/^\/api\/boards\/([^/]+)\/chat$/))) return { boardId: x[1], title: 'Chat message', text: String(b.text || '').slice(0, 300) };
    if (m === 'DELETE' && (x = p.match(/^\/api\/pending\/([^/]+)$/))) { const w = (db.pending || []).find((y) => y.id === x[1]); return { boardId: w?.boardId, nodeId: w?.actionId, title: 'Waiting entry cancelled by hand' }; }
    if (m === 'POST' && (x = p.match(/^\/api\/positions\/([^/]+)\/close$/))) { const ps = db.positions.find((y) => y.id === x[1]); return { boardId: ps?.boardId, nodeId: ps?.actionId, level: 'event', title: 'Position closed by hand', text: ps ? `${ps.side} ${ps.asset.symbol}` : '' }; }
    if (p === '/api/settings' && Object.keys(b).every((k) => k === 'panes')) return null; // pane widths: not worth an audit line
    if (p === '/api/settings') {
      const was = structuredClone({ ...db.settings, secrets: undefined });
      return { level: 'liveTrading' in b ? 'event' : 'info', before: () => was, after: (w) => {
        const d = cfgDiff(w, { ...db.settings, secrets: undefined });
        const secretsTouched = Object.keys(b).filter((k) => /token|key|session|secret/i.test(k) && b[k] && !String(b[k]).startsWith('••••'));
        if (!Object.keys(d).length && !secretsTouched.length) return null;
        return { title: d.liveTrading ? `Live trading switched ${db.settings.liveTrading ? 'ON' : 'off'}` : 'Settings changed', text: [diffWords(d), secretsTouched.length ? `new ${secretsTouched.join(', ')} saved` : ''].filter(Boolean).join(' · '), data: { changes: d, newlySaved: secretsTouched } };
      } };
    }
    if (p === '/api/accounts/paper/reset') return { level: 'event', title: 'Paper account reset', text: `$${b.balance || 10000}` };
    if ((x = p.match(/^\/api\/(providers|accounts)(?:\/([^/]+))?$/))) {
      const kind = x[1] === 'providers' ? 'AI provider' : 'Trading account';
      const name = x[2] ? db[x[1]].find((y) => y.id === x[2])?.name : b.name;
      return { level: x[1] === 'accounts' ? 'event' : 'info', title: `${kind} ${m === 'POST' ? 'added' : m === 'DELETE' ? 'removed' : 'changed'}`, text: name || b.type || b.platform || '', data: { fields: Object.keys(b) } };
    }
    if (/^\/api\/backtests\//.test(p) && m === 'DELETE') return { title: 'Backtest deleted' };
    if (/^\/api\/(sources|providers)\/test$/.test(p)) return null;
    return { title: `${m} ${p}`, text: '' };
  }
  app.use('/hooks', express.text({ type: () => true, limit: '64kb' }));

  const fails = new Map();
  const globalFails = [];
  // public (Fly's health check): says only that the app answers, nothing about the boards
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  // crawlers may read the pages (so they see the noindex above) but not the API; AI crawlers nothing
  app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /api/\nDisallow: /hooks/\n\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: CCBot\nUser-agent: Google-Extended\nUser-agent: PerplexityBot\nDisallow: /\n'));
  app.get('/api/session', (req, res) => res.json({ passwordRequired: !!password, signedIn: !password || verify(cookie(req, 'tb_sid')) }));
  app.post('/api/login', (req, res) => {
    // behind TRUST_PROXY the proxy's last hop is trusted, never a header the client wrote itself
    const ip = (process.env.TRUST_PROXY === '1' ? req.ip : req.socket.remoteAddress) || '?';
    // one IPv6 subscriber gets a whole /64: the lockout counts the /64, not each address in it
    const words = ipv6Words(String(ip).replace(/^::ffff:(?=\d)/, ''));
    const who = words && !embeddedV4(ip) ? words.slice(0, 4).map((w) => w.toString(16)).join(':') + '::/64' : String(ip).replace(/^::ffff:/, '');
    const f = fails.get(who) || { n: 0, until: 0, locks: 0 };
    if (f.until > Date.now()) return res.status(429).json({ error: `Too many attempts, wait ${Math.ceil((f.until - Date.now()) / 60000)} min` });
    // everyone together: at most 100 wrong passwords an hour, then sign-in waits (a spread-out guessing attack)
    const hourAgo = Date.now() - 3600000;
    globalFails.splice(0, globalFails.findIndex((t) => t > hourAgo) === -1 ? globalFails.length : globalFails.findIndex((t) => t > hourAgo));
    if (globalFails.length >= 100) return res.status(429).json({ error: 'Too many wrong passwords recently: sign-in is paused, try again later' });
    const a = crypto.createHash('sha256').update(String(req.body?.password || '').slice(0, 1000)).digest();
    const b = crypto.createHash('sha256').update(password).digest();
    if (!password || !crypto.timingSafeEqual(a, b)) {
      f.n++; globalFails.push(Date.now());
      // 5 wrong passwords: locked 1 min, then 2, 4, 8… up to an hour
      if (f.n >= 5) { f.until = Date.now() + Math.min(3600000, 60000 * 2 ** f.locks); f.locks++; f.n = 0; }
      fails.delete(who); fails.set(who, f);
      while (fails.size > 1000) fails.delete(fails.keys().next().value);
      trace({ type: 'system', level: f.until > Date.now() ? 'error' : 'warn', title: f.until > Date.now() ? 'Sign-in locked after wrong passwords' : 'Wrong password', text: `from ${ip}`, data: { ip, lockedUntil: f.until || null } });
      return res.status(401).json({ error: 'Wrong password' });
    }
    fails.delete(who);
    trace({ type: 'system', level: 'event', title: 'Signed in', text: `from ${ip}`, data: { ip } });
    const secure = req.secure ? '; Secure' : '';
    res.set('Set-Cookie', `tb_sid=${newSession()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 86400}${secure}`).json({ ok: true });
  });
  // signing out ends every session (all browsers)
  app.post('/api/logout', (req, res) => {
    db.settings.sessionEpoch = (Number(db.settings.sessionEpoch) || 0) + 1;
    store.save();
    trace({ type: 'system', level: 'event', title: 'Signed out everywhere', text: `from ${req.ip}` });
    res.set('Set-Cookie', 'tb_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0').json({ ok: true });
  });

  // ---------- helpers
  const cleanMsg = (m) => String(m || 'Something went wrong').replaceAll(ROOT, '…').replace(/\/(Users|home|var|private|tmp)\/[^\s'"]+/g, '…').slice(0, 500);
  const wrap = (fn) => async (req, res) => { try { const r = await fn(req, res); if (!res.headersSent) res.json(r ?? { ok: true }); } catch (e) { if (!res.headersSent) res.status(e.status || 400).json({ error: cleanMsg(e.message), ...(e.reauth ? { reauth: true } : {}) }); } };
  const err = (msg, status = 400) => Object.assign(new Error(msg), { status });
  const getBoard = (id) => db.boards.find((b) => b.id === id) || (() => { throw err('Board not found', 404); })();
  const touch = (b) => { b.updatedAt = Date.now(); store.save(); emit({ type: 'board', board: b }); };
  function publicBoard(b) {
    const { versions, ...rest } = b;
    const out = structuredClone(rest);
    out.undoable = (versions || []).map((v) => v.at);
    for (const n of out.nodes) {
      if (n.state) { delete n.state.seen; delete n.state.inbox; delete n.state.per; delete n.state.pending; }
      if (n.type === 'trigger' && n.config.mode === 'schedule') { try { n.next = nextSlot(n.config.schedule, Date.now()); } catch {} }
    }
    out.positions = db.positions.filter((p) => p.boardId === b.id && p.status === 'open');
    out.pending = (db.pending || []).filter((w) => w.boardId === b.id && w.status === 'waiting');
    return out;
  }
  const boardSummary = (b) => {
    const pos = db.positions.filter((p) => p.boardId === b.id);
    const open = pos.filter((p) => p.status === 'open');
    const closed = pos.filter((p) => p.status === 'closed');
    // the last thing that happened: a call, an order or a close (errors show only while the signal still fails)
    const lastPlay = db.plays.findLast?.((p) => p.boardId === b.id && ['order', 'close', 'call'].includes(p.type));
    return { id: b.id, name: b.name, status: b.status, updatedAt: b.updatedAt, accountId: b.accountId, account: b.accountId === 'paper' || !b.accountId ? 'Paper trading' : db.accounts.find((a) => a.id === b.accountId)?.name || 'Account',
      blocks: { signal: b.nodes.filter((n) => n.type === 'signal').length, trigger: b.nodes.filter((n) => n.type === 'trigger').length, action: b.nodes.filter((n) => n.type === 'action').length },
      signals: b.nodes.filter((n) => n.type === 'signal').map((n) => n.title).slice(0, 3),
      open: open.length, unrealized: open.reduce((s2, p) => s2 + (p.unrealized || 0), 0), realized: closed.reduce((s2, p) => s2 + (p.pnl || 0), 0), trades: closed.length,
      lastActivity: lastPlay ? { at: lastPlay.at, type: lastPlay.type, text: String(lastPlay.text || '').slice(0, 140) } : null,
      error: b.nodes.find((n) => n.state?.error)?.state.error || null };
  };
  const publicProvider = (p) => {
    const sec = box.open(p.secrets) || {};
    return { id: p.id, name: p.name, type: p.type, model: p.model, config: p.config, secrets: Object.fromEntries(Object.entries(sec).filter(([, v]) => v).map(([k, v]) => [k, mask(v)])) };
  };
  const publicAccount = (a) => {
    const sec = box.open(a.secrets) || {};
    return { id: a.id, name: a.name, platform: a.platform, config: a.config, secrets: Object.fromEntries(Object.entries(sec).filter(([, v]) => v).map(([k, v]) => [k, mask(v)])), updatedAt: a.updatedAt };
  };
  // split a form into public config and secrets; empty secret = keep the saved one
  function splitFields(body, secretNames, oldSecrets = {}, allowed = null) {
    const config = Object.create(null), secrets = Object.assign(Object.create(null), oldSecrets);
    for (const [k, v] of Object.entries(body || {})) {
      if (['name', 'type', 'model', 'platform', 'id', 'confirmPassword'].includes(k)) continue;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype' || (allowed && !allowed.includes(k) && !secretNames.includes(k))) continue;
      if (v !== null && typeof v === 'object' && !Array.isArray(v) && k !== 'headers') continue;
      if (typeof v === 'string' && v.length > 4000) throw err(`${k}: too long`);
      if (secretNames.includes(k)) { if (v === null) delete secrets[k]; else if (v !== '' && v != null && !String(v).startsWith('••••')) secrets[k] = String(v).trim(); }
      else if (v !== undefined) config[k] = typeof v === 'string' ? v.trim() : v;
    }
    return { config: { ...config }, secrets: { ...secrets } };
  }
  // fields that decide WHERE saved keys are sent: when one of them changes, the saved keys are not reused and must be
  // typed again (OWASP A01/A04, LLM02: a stolen session cannot point a provider at its own server to collect the key)
  const ADDRESS_FIELD = /url|endpoint|host|gateway|headers|^exchange$/i;
  const addressChanged = (body, oldConfig = {}) => Object.keys(body || {}).some((k) => ADDRESS_FIELD.test(k) && JSON.stringify(typeof body[k] === 'string' ? body[k].trim() : body[k] ?? '') !== JSON.stringify(oldConfig[k] ?? ''));
  const keptSecrets = (body, oldConfig, sealed, what) => {
    if (!addressChanged(body, oldConfig)) return box.open(sealed) || {};
    const old = box.open(sealed) || {};
    if (Object.keys(old).length) trace({ type: 'config', level: 'warn', source: 'you', title: `${what}: address changed, saved keys not reused`, text: 'Type the keys again for the new address' });
    return {};
  };
  const providerSecrets = (type) => (byType(type)?.fields || []).filter((f) => f.secret).map((f) => f.name);
  const providerFields = (type) => (byType(type)?.fields || []).map((f) => f.name);
  const accountFields = (platform) => [...(PLATFORMS.find((x) => x.platform === platform)?.fields || []).map((f) => f.name), ...ACCOUNT_SECRETS, 'passphrase', 'sandbox'];

  // ---------- meta
  app.get('/api/meta', wrap(() => {
    exchangesCache ||= ccxtExchanges();
    return { ai: CATALOGUE, platforms: PLATFORMS, exchanges: exchangesCache, signalKinds: SIGNAL_KINDS, outlets: Object.fromEntries(Object.entries(NEWS_OUTLETS).map(([k, v]) => [k, v.name])), oddsCategories: Object.fromEntries(Object.entries(ODDS_CATEGORIES).map(([k, v]) => [k, v.label])) };
  }));
  app.get('/api/state', wrap(() => ({
    session: { passwordRequired: !!password },
    movedToCloud,
    hosted: !!process.env.TB_SYNC_URL,
    boards: db.boards.map(boardSummary).sort((a, b) => b.updatedAt - a.updatedAt),
    providers: db.providers.map(publicProvider),
    accounts: [{ ...PAPER_ACCOUNT, secrets: {} }, ...db.accounts.map(publicAccount).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))],
    settings: publicSettings()
  })));
  function publicSettings() {
    const { secrets, ...s } = db.settings;
    const x = box.open(secrets?.x) || {};
    const ig = box.open(secrets?.instagram) || {};
    return { ...s, xBearerToken: mask(x.bearerToken), twitterapiKey: mask(x.twitterapiKey), instagramSessionId: mask(ig.sessionId) };
  }
  // switching on real orders, raising or removing a limit, opening blocks to the local network, shortening the audit
  // history or changing the addresses posts are fetched from asks for the password again (ASVS V7). The check is made
  // on the values that WILL be stored (a -1, "x" or null would otherwise be stored as 0 = "no limit" unchecked).
  const LIMITS = ['maxOrderUsd', 'maxLeverage', 'dailyLossLimitUsd', 'maxOrdersPerHour', 'maxAiReadsPerHour'];
  const LIMIT_DEFAULT = { maxAiReadsPerHour: 300 };
  const limitValue = (v) => Math.max(0, Number(v) || 0);
  const loosened = (k, b, s) => {
    if (!(k in b)) return false;
    const now = Number(s[k] ?? LIMIT_DEFAULT[k] ?? 0) || 0, next = limitValue(b[k]);
    if (now === 0) return false;                     // already off
    return next === 0 || next > now;                 // switched off, or raised
  };
  const RISKY = (b, s) => (b.liveTrading === true && !s.liveTrading) || (b.allowPrivateUrls === true && !s.allowPrivateUrls)
    || LIMITS.some((k) => loosened(k, b, s))
    || ('auditDays' in b && Math.min(365, Math.max(1, Number(b.auditDays) || 30)) < (Number(s.auditDays) || 30))
    || ['xRssTemplate', 'instagramRssTemplate'].some((k) => k in b && String(b[k] || '').trim() !== String(s[k] || '').trim() && String(b[k] || '').trim() !== '');
  const passwordOk = (v) => !password || (typeof v === 'string' && crypto.timingSafeEqual(crypto.createHash('sha256').update(v.slice(0, 1000)).digest(), crypto.createHash('sha256').update(password).digest()));
  app.patch('/api/settings', wrap((req) => {
    const b = req.body || {};
    const s = db.settings;
    if (password && RISKY(b, s) && !passwordOk(b.confirmPassword)) throw Object.assign(err('Type your password to confirm this change', 403), { reauth: true });
    for (const k of ['liveTrading', 'allowPrivateUrls']) if (k in b) s[k] = b[k] === true;
    for (const k of ['tickSeconds', ...LIMITS]) if (k in b) s[k] = limitValue(b[k]);
    if ('panes' in b && b.panes && typeof b.panes === 'object' && !(Number(b.panes.at) && Number(s.panes?.at) > Number(b.panes.at))) { const n = (v, lo, hi) => Math.round(Math.min(hi, Math.max(lo, Number(v) || 0))); s.panes = { side: n(b.panes.side, 110, 360), left: n(b.panes.left, 280, 760), at: Math.min(Date.now() + 864e5, Math.max(0, Number(b.panes.at) || Date.now())) }; }
    if ('checkEverySeconds' in b) s.checkEverySeconds = Math.min(86400, Math.max(15, Number(b.checkEverySeconds) || 300));
    if ('auditDays' in b) { s.auditDays = Math.min(365, Math.max(1, Number(b.auditDays) || 30)); audit.days = s.auditDays; audit.prune(); }
    if (s.tickSeconds && s.tickSeconds < 5) s.tickSeconds = 5;
    for (const k of ['defaultProviderId', 'judgeProviderId']) if (k in b) s[k] = b[k] || null;
    if ('xRssTemplate' in b) s.xRssTemplate = String(b.xRssTemplate || '').trim();
    if ('marketExchange' in b) { s.marketExchange = String(b.marketExchange || 'binance'); market.setExchange(s.marketExchange); }
    if ('instagramRssTemplate' in b) s.instagramRssTemplate = String(b.instagramRssTemplate || '').trim();
    if ('instagramSessionId' in b && !String(b.instagramSessionId ?? '').startsWith('••••')) {
      s.secrets ||= {};
      const v = String(b.instagramSessionId || '').trim().replace(/^sessionid=/, '').replace(/;.*$/, '');
      if (v) s.secrets.instagram = box.seal({ sessionId: decodeURIComponent(v) }); else if (b.instagramSessionId === null) s.secrets.instagram = null;
    }
    if ('xSource' in b) s.xSource = ['xapi', 'twitterapiio', 'rss'].includes(b.xSource) ? b.xSource : null;
    for (const [field, key] of [['xBearerToken', 'bearerToken'], ['twitterapiKey', 'twitterapiKey']]) {
      if (!(field in b) || String(b[field] ?? '').startsWith('••••')) continue;
      s.secrets ||= {};
      const x = box.open(s.secrets.x) || {};
      if (b[field]) x[key] = String(b[field]).trim(); else if (b[field] === null) delete x[key]; else continue;
      s.secrets.x = box.seal(x);
    }
    store.save();
    return publicSettings();
  }));

  app.post('/api/sources/test', wrap(async (req) => {
    const { kind = 'x', handle = 'elonmusk', channel } = req.body || {};
    const { xItems, telegramItems } = await import('./signals/sources.js');
    const t0 = Date.now();
    const items = kind === 'telegram' ? await telegramItems({ channel }, { fetch: fetchImpl }) : await xItems({ handle, includeReplies: false }, {}, { fetch: fetchImpl, x: engine.xSource() });
    return { ok: true, ms: Date.now() - t0, count: items.length, latest: items[0] ? { text: items[0].text.slice(0, 200), at: items[0].at, url: items[0].url } : null };
  }));

  // ---------- AI providers
  app.post('/api/providers', wrap((req) => {
    const b = req.body || {};
    const cat = byType(b.type);
    if (!cat) throw err('Unknown provider type');
    const { config, secrets } = splitFields(b, providerSecrets(b.type), {}, providerFields(b.type));
    const p = { id: uid('ai_'), name: String(b.name || cat.label).slice(0, 60), type: b.type, model: String(b.model || cat.defaultModel || '').trim(), config, secrets: box.seal(secrets), createdAt: Date.now() };
    db.providers.push(p);
    if (!db.settings.defaultProviderId) db.settings.defaultProviderId = p.id;
    store.save();
    return publicProvider(p);
  }));
  app.patch('/api/providers/:id', wrap((req) => {
    const p = db.providers.find((x) => x.id === req.params.id) || (() => { throw err('Not found', 404); })();
    const b = req.body || {};
    const { config, secrets } = splitFields(b, providerSecrets(p.type), keptSecrets(b, p.config, p.secrets, p.name), providerFields(p.type));
    p.config = { ...p.config, ...config };
    p.secrets = box.seal(secrets);
    if (b.name) p.name = String(b.name).slice(0, 60);
    if (b.model != null) p.model = String(b.model).trim();
    store.save();
    return publicProvider(p);
  }));
  app.delete('/api/providers/:id', wrap((req) => {
    db.providers = db.providers.filter((x) => x.id !== req.params.id);
    if (db.settings.defaultProviderId === req.params.id) db.settings.defaultProviderId = db.providers[0]?.id || null;
    if (db.settings.judgeProviderId === req.params.id) db.settings.judgeProviderId = null;
    store.save();
  }));
  app.post('/api/providers/test', wrap(async (req) => {
    const b = req.body || {};
    let prov;
    if (b.id) {
      const p = db.providers.find((x) => x.id === b.id) || (() => { throw err('Not found', 404); })();
      const { config, secrets } = splitFields(b, providerSecrets(p.type), addressChanged(b, p.config) ? {} : box.open(p.secrets) || {}, providerFields(p.type));
      prov = { type: p.type, model: b.model || p.model, ...p.config, ...config, ...secrets };
    } else {
      const { config, secrets } = splitFields(b, providerSecrets(b.type), {}, providerFields(b.type));
      prov = { type: b.type, model: b.model || byType(b.type)?.defaultModel, ...config, ...secrets };
    }
    const t0 = Date.now();
    const r = await complete(prov, { system: 'Reply with the single word: ready', messages: [{ role: 'user', content: 'Are you there?' }], maxTokens: 20 }, fetchImpl);
    return { ok: true, ms: Date.now() - t0, reply: r.text.trim().slice(0, 100) };
  }));

  // ---------- trading accounts
  app.post('/api/accounts', wrap(async (req) => {
    const b = req.body || {};
    if (!PLATFORMS.some((p) => p.platform === b.platform)) throw err('Unknown platform');
    const { config, secrets } = splitFields(b, ACCOUNT_SECRETS, {}, accountFields(b.platform));
    const label = b.platform === 'ccxt' ? (ccxtExchanges().find((e) => e.id === config.exchange)?.name || config.exchange) : PLATFORMS.find((p) => p.platform === b.platform).label.split(' (')[0];
    const a = { id: uid('acc_'), name: String(b.name || label).slice(0, 60), platform: b.platform, config, secrets: box.seal(secrets), createdAt: Date.now(), updatedAt: Date.now() };
    makeBroker({ ...a, secrets }, { db: { paper: {} }, market }); // validates the config
    db.accounts.push(a);
    store.save();
    return publicAccount(a);
  }));
  app.patch('/api/accounts/:id', wrap((req) => {
    const a = db.accounts.find((x) => x.id === req.params.id) || (() => { throw err('Not found', 404); })();
    const { config, secrets } = splitFields(req.body, ACCOUNT_SECRETS, keptSecrets(req.body, a.config, a.secrets, a.name), accountFields(a.platform));
    a.config = { ...a.config, ...config };
    a.secrets = box.seal(secrets);
    if (req.body?.name) a.name = String(req.body.name).slice(0, 60);
    a.updatedAt = Date.now();
    engine.forgetBroker(a.id);
    store.save();
    return publicAccount(a);
  }));
  app.delete('/api/accounts/:id', wrap((req) => {
    if (db.positions.some((p) => p.accountId === req.params.id && p.status === 'open')) throw err('This account still has open positions on a board. Close them first.');
    db.accounts = db.accounts.filter((x) => x.id !== req.params.id);
    for (const b of db.boards) if (b.accountId === req.params.id) b.accountId = 'paper';
    engine.forgetBroker(req.params.id);
    store.save();
  }));
  app.get('/api/accounts/:id/overview', wrap(async (req) => {
    const br = engine.broker(req.params.id);
    const [balance, positions] = await Promise.all([br.balance(), br.positions().catch((e) => ({ error: e.message }))]);
    return { live: br.live, balance, positions };
  }));
  app.post('/api/accounts/paper/reset', wrap((req) => { engine.broker('paper').reset(Number(req.body?.balance) || 10000); for (const p of db.positions) if (p.accountId === 'paper' && p.status === 'open') { p.status = 'closed'; p.closeReason = 'Paper account reset'; p.closedAt = Date.now(); } store.save(); }));

  // ---------- market
  app.get('/api/market/price', wrap(async (req) => market.price(resolveAsset(req.query.asset, req.query.market || undefined))));
  app.get('/api/market/candles', wrap(async (req) => {
    const a = resolveAsset(req.query.asset, req.query.market || undefined);
    const [candles, last] = await Promise.all([market.candles(a, { range: String(req.query.range || '1W') }), market.price(a).catch(() => null)]);
    return { asset: a, range: req.query.range || '1W', candles: candles.map((c) => [c.t, c.c]), price: last?.price ?? candles.at(-1)?.c, change24h: last?.change24h };
  }));

  // ---------- catalog (pickers)
  app.get('/api/catalog/assets', wrap(async (req) => catalog.assets(String(req.query.cat || 'stocks'), String(req.query.q || '').slice(0, 40))));
  app.get('/api/catalog/earnings', wrap(async (req) => (await catalog.earningsCalendar({ days: Math.min(30, Number(req.query.days) || 10), q: String(req.query.q || '') })).slice(0, 150)));
  app.get('/api/catalog/earnings/:symbol', wrap(async (req) => {
    const sym = String(req.params.symbol).toUpperCase();
    const [next, history, calls] = await Promise.all([catalog.nextEarnings(sym).catch(() => null), catalog.earningsHistory(sym).catch(() => []), catalog.transcripts(sym).catch(() => [])]);
    return { symbol: sym, next, history: history.slice(0, 4), lastCall: calls[0] || null };
  }));
  app.get('/api/catalog/odds', wrap(async (req) => catalog.odds({ venue: req.query.venue === 'kalshi' ? 'kalshi' : 'polymarket', cat: String(req.query.cat || 'trending'), q: String(req.query.q || '').slice(0, 80) })));
  app.get('/api/catalog/option', wrap(async (req) => {
    const a = resolveAsset(String(req.query.asset || 'SPY'), req.query.market || undefined);
    const chain = await catalog.optionChain(a);
    const expiries = [...new Set(chain.contracts.map((c) => c.expiry))].sort();
    const pick = await catalog.pickOption(a, { right: req.query.right === 'put' ? 'put' : 'call', expiryDays: Number(req.query.expiryDays ?? 30), expiry: req.query.expiry || undefined, strikeMode: String(req.query.strikeMode || 'atm'), strikeValue: Number(req.query.strikeValue) || 0 });
    return { asset: a, underlyingPrice: chain.underlyingPrice, source: chain.source, expiries: expiries.slice(0, 40), contract: pick };
  }));
  // logos for the pickers and cards; a letter badge when none is found
  const letterBadge = (sym) => {
    const ch = (String(sym).replace(/[^A-Za-z0-9]/g, '')[0] || '?').toUpperCase();
    const hue = [...String(sym)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="hsl(${hue},45%,92%)"/><text x="12" y="16.5" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="12" font-weight="700" fill="hsl(${hue},45%,32%)">${ch}</text></svg>`;
  };
  app.get('/api/logo/:market/:symbol', async (req, res) => {
    const l = await catalog.logo(req.params.market, req.params.symbol).catch(() => null);
    res.set({ 'cache-control': 'public, max-age=86400', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    if (!l || !/^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon)$/i.test(l.type)) return res.type('image/svg+xml').send(letterBadge(req.params.symbol));
    res.type(l.type).send(l.buf);
  });

  // ---------- boards
  app.get('/api/boards', wrap(() => db.boards.map(boardSummary)));
  app.get('/api/boards/full', wrap(() => db.boards.map((b) => ({ id: b.id, name: b.name, nodes: b.nodes.map((n) => ({ id: n.id, type: n.type, title: n.title })) }))));
  app.post('/api/boards', wrap((req) => { const b = newBoard(req.body?.name || 'New board'); if (req.body?.accountId) b.accountId = req.body.accountId; db.boards.push(b); store.save(); return publicBoard(b); }));
  app.get('/api/boards/:id', wrap((req) => publicBoard(getBoard(req.params.id))));
  app.patch('/api/boards/:id', wrap((req) => {
    const b = getBoard(req.params.id);
    const body = req.body || {};
    if (body.name != null) b.name = String(body.name).slice(0, 80) || b.name;
    if (body.accountId) { engine.account(body.accountId); b.accountId = body.accountId; }
    if (body.status === 'on' || body.status === 'off') setStatus(b, body.status);
    touch(b);
    return publicBoard(b);
  }));
  function setStatus(b, status) {
    if (b.status === status) return;
    b.status = status;
    if (status === 'on') { b.armedAt = Date.now(); for (const n of b.nodes) if (n.type === 'signal' && n.config.kind === 'webhook' && n.state) n.state.inbox = []; for (const n of b.nodes) if (n.type === 'trigger') { n.state ||= {}; n.state.armedAt = Date.now(); n.state.lastSlot = null; if (n.state.status === 'done' && n.config.mode === 'schedule') n.state.status = 'waiting'; } engine.log(b, 'board', 'Board on', `Watching ${b.nodes.filter((n) => n.type === 'signal').length} signal(s) on ${engine.account(b.accountId).name}`); setTimeout(() => engine.runBoard(b).catch(() => {}), 50); }
    else engine.log(b, 'board', 'Board off', 'Stopped watching');
  }
  app.delete('/api/boards/:id', wrap((req) => {
    const b = getBoard(req.params.id);
    const open = db.positions.filter((p) => p.boardId === b.id && p.status === 'open');
    if (open.length && !req.query.force) throw err(`This board has ${open.length} open position(s). Close them first, or delete anyway (they stay open on the account).`, 409);
    db.boards = db.boards.filter((x) => x !== b);
    db.plays = db.plays.filter((p) => p.boardId !== b.id);
    for (const p of open) p.status = 'detached';
    store.save();
  }));
  app.post('/api/boards/:id/duplicate', wrap((req) => {
    const src = getBoard(req.params.id);
    const b = { ...structuredClone(src), id: uid('b_'), name: src.name + ' (copy)', status: 'off', createdAt: Date.now(), updatedAt: Date.now(), chat: [] };
    // a copy gets its own webhook addresses: one alert must not fire both boards
    for (const n of b.nodes) { n.state = {}; if (n.config?.kind === 'webhook') n.config.token = newToken(); }
    db.boards.push(b); store.save();
    return publicBoard(b);
  }));
  app.put('/api/boards/:id/graph', wrap((req) => { const b = getBoard(req.params.id); applyGraph(b, req.body || {}); touch(b); return publicBoard(b); }));
  app.post('/api/boards/:id/nodes', wrap((req) => {
    const b = getBoard(req.params.id);
    const n = normalizeNode({ type: req.body?.type, config: req.body?.config || {}, title: req.body?.title, x: req.body?.x, y: req.body?.y });
    b.nodes.push(n); layout(b); touch(b);
    return { board: publicBoard(b), node: n };
  }));
  app.patch('/api/boards/:id/nodes/:nid', wrap((req) => {
    const b = getBoard(req.params.id);
    const i = b.nodes.findIndex((n) => n.id === req.params.nid);
    if (i < 0) throw err('Block not found', 404);
    const old = b.nodes[i];
    const body = req.body || {};
    if (Object.keys(body).every((k) => k === 'x' || k === 'y')) { old.x = Number(body.x) || 0; old.y = Number(body.y) || 0; store.save(); return { ok: true }; }
    b.nodes[i] = normalizeNode({ id: old.id, type: old.type, title: body.title ?? (body.config ? '' : old.title), config: body.config ? { ...old.config, ...body.config } : old.config, x: body.x ?? old.x, y: body.y ?? old.y }, old);
    if (body.title == null && body.config && !/^(Long|Short|Buy|Sell|Close) /.test(old.title) && old.type !== 'trigger') b.nodes[i].title = old.title; // keep a custom title
    if (body.resetState) b.nodes[i].state = {};
    touch(b);
    return publicBoard(b);
  }));
  app.delete('/api/boards/:id/nodes/:nid', wrap((req) => { const b = getBoard(req.params.id); b.nodes = b.nodes.filter((n) => n.id !== req.params.nid); b.edges = b.edges.filter((e) => e.from !== req.params.nid && e.to !== req.params.nid); touch(b); return publicBoard(b); }));
  app.post('/api/boards/:id/nodes/:nid/duplicate', wrap((req) => {
    const b = getBoard(req.params.id);
    const src = b.nodes.find((n) => n.id === req.params.nid) || (() => { throw err('Block not found', 404); })();
    const n = { ...structuredClone(src), id: uid(src.type[0] + '_'), x: src.x + 40, y: src.y + 40, state: src.config.kind === 'webhook' ? {} : {} };
    if (n.config.kind === 'webhook') n.config.token = newToken();   // 128 random bits
    b.nodes.push(n);
    for (const e of b.edges.filter((x) => x.to === src.id && src.type !== 'signal')) b.edges.push({ id: 'e_' + e.from + '_' + n.id, from: e.from, to: n.id });
    touch(b);
    return publicBoard(b);
  }));
  app.post('/api/boards/:id/edges', wrap((req) => {
    const b = getBoard(req.params.id);
    applyGraph(b, { nodes: b.nodes, edges: [...b.edges, { from: req.body?.from, to: req.body?.to }] });
    touch(b);
    return publicBoard(b);
  }));
  app.delete('/api/boards/:id/edges/:eid', wrap((req) => { const b = getBoard(req.params.id); b.edges = b.edges.filter((e) => e.id !== req.params.eid); touch(b); return publicBoard(b); }));
  app.post('/api/boards/:id/test', wrap(async (req) => { const b = getBoard(req.params.id); const r = await engine.runBoard(b, { test: true }); return { report: r, text: describeTest(r) }; }));
  app.post('/api/boards/:id/nodes/:nid/run', wrap(async (req) => {
    const b = getBoard(req.params.id);
    const a = b.nodes.find((n) => n.id === req.params.nid && n.type === 'action') || (() => { throw err('Action not found', 404); })();
    const r = await engine.runAction(b, a, {});
    touch(b);
    if (!r.ok) throw err(r.error);
    return { result: r, board: publicBoard(b) };
  }));
  app.post('/api/boards/:id/nodes/:nid/reset', wrap((req) => { const b = getBoard(req.params.id); const n = b.nodes.find((x) => x.id === req.params.nid); if (n) n.state = n.type === 'signal' ? { seen: n.state.seen, primed: n.state.primed } : {}; touch(b); return publicBoard(b); }));
  app.get('/api/boards/:id/plays', wrap((req) => {
    const b = getBoard(req.params.id);
    return { plays: db.plays.filter((p) => p.boardId === b.id).slice(-300).reverse(), positions: db.positions.filter((p) => p.boardId === b.id).slice(-100).reverse(), pending: (db.pending || []).filter((w) => w.boardId === b.id && w.status === 'waiting') };
  }));
  app.delete('/api/pending/:id', wrap((req) => { const w = (db.pending || []).find((x) => x.id === req.params.id); if (w) { w.status = 'cancelled'; w.reason = 'cancelled by hand'; store.save(); } }));
  app.post('/api/positions/:id/close', wrap(async (req) => {
    const p = db.positions.find((x) => x.id === req.params.id && x.status === 'open') || (() => { throw err('Open position not found', 404); })();
    const acct = engine.broker(p.accountId);
    if (acct.live && !db.settings.liveTrading) throw err('Live trading is off: close it on the exchange, or turn live trading on in Settings → Safety');
    await engine.closePosition(p, 'Closed by hand', 1);
    return p;
  }));

  // ---------- backtests (run as jobs; results kept in db.backtests)
  const jobs = new Map();
  // the browser test supplies made-up history (no network); never set outside tests
  const testHistory = process.env.TB_TEST_HISTORY === '1' ? { loader: async (a, from, to) => { const c = []; for (let t = Math.floor(from / 36e5) * 36e5, i = 0; t < to; t += 36e5, i++) { const px = 68000 + 2500 * Math.sin(i / 9) - i * 4; c.push({ t, o: px, h: px * 1.004, l: px * 0.996, c: px * (1 + Math.sin(i) / 400) }); } return { candles: c, source: 'test candles', tf: '1h' }; } } : null;
  const btSummary = (r) => ({ id: r.id, boardId: r.boardId, at: r.at, params: r.params, summary: r.summary });
  // "what if" settings for one backtest: [{id, config}] merged onto a copy of the board; the board itself is not changed
  // per trade in a backtest: { type: 'pct', value } (% of the cash available at that moment) or { type: 'usd', value }; null = the board's own amount
  const sizedActions = (bd) => bd.nodes.filter((n) => n.type === 'action' && (n.config.kind === 'follow' || (n.config.kind === 'trade' && n.config.side !== 'sell')));
  function cleanPerTrade(q) {
    if (!q || typeof q !== 'object' || !['pct', 'usd'].includes(q.type)) return null;
    const value = Number(q.value);
    if (!(value > 0)) throw err('Per trade: give an amount above 0', 400);
    if (q.type === 'pct' && value > 100) throw err('Per trade: at most 100% of the cash', 400);
    return { type: q.type, value: Math.round(value * 100) / 100 };
  }
  function variantOf(b, changes, perTrade) {
    changes = Array.isArray(changes) ? changes : [];
    if (!changes.length && !perTrade) return { board: b, label: '' };
    const v = structuredClone(b);
    const words = [];
    if (perTrade) for (const n of sizedActions(v)) n.config.amount = { ...perTrade };
    for (const ch of changes.slice(0, 20)) {
      const i = v.nodes.findIndex((n) => n.id === ch?.id);
      if (i < 0 || !ch.config || typeof ch.config !== 'object') throw err(`No block ${ch?.id} on this board`, 400);
      const old = v.nodes[i];
      v.nodes[i] = normalizeNode({ id: old.id, type: old.type, x: old.x, y: old.y, config: ch.config }, old);
      const c = ch.config;
      if (c.leverage != null) words.push(`${v.nodes[i].config.leverage}×`);
      if (c.assets) words.push(c.assets.length ? `${c.assets.join(', ')} only` : 'any coin');
      if (c.amount) { const a = v.nodes[i].config.amount; words.push(a.type === 'pct' ? `${a.value}% of cash per trade` : `$${a.value} per trade`); }
      if (c.stopLossPct !== undefined) words.push(c.stopLossPct == null ? 'no stop' : `stop −${c.stopLossPct}%`);
      if (c.takeProfitPct !== undefined) words.push(c.takeProfitPct == null ? 'no target' : `target +${c.takeProfitPct}%`);
      if (c.sides) words.push(c.sides.join(' + '));
      if (c.minConfidence != null) words.push(`AI confidence ≥ ${c.minConfidence}`);
    }
    return { board: v, label: words.length ? words.join(', ') : changes.length ? 'modified copy' : '' };
  }
  function startBacktest(b, opts = {}) {
    const running = [...jobs.values()].find((j) => j.boardId === b.id && j.status === 'running');
    if (running) return running;
    if ([...jobs.values()].filter((j) => j.status === 'running').length >= 2) throw err('Two backtests are already running: wait for one to finish', 429);
    const perTrade = cleanPerTrade(opts.perTrade);
    const variant = variantOf(b, opts.changes, perTrade);
    opts = { ...opts, perTrade };
    const job = { id: 'job_' + uid(), boardId: b.id, status: 'running', phase: 'Starting', progress: 0, startedAt: Date.now(), params: opts };
    jobs.set(job.id, job);
    const send = () => emit({ type: 'backtest', job: { ...job, result: undefined } });
    runBacktest({ board: variant.board, ...opts, label: variant.label, ...(testHistory || {}), main: engine, cacheDir: path.join(dataDir, 'cache', 'history'), fetchImpl, onProgress: ({ phase, progress }) => { job.phase = phase; job.progress = progress; send(); } })
      .then((r) => {
        job.status = 'done'; job.progress = 1; job.phase = 'Done'; job.resultId = r.id;
        const dir = path.join(dataDir, 'backtests');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const trail = r.audit || [];
        delete r.audit;
        fs.writeFileSync(path.join(dir, r.id + '.audit.json'), JSON.stringify({ events: trail.slice().reverse(), total: r.auditCount ?? trail.length }), { mode: 0o600 });
        fs.writeFileSync(path.join(dir, r.id + '.json'), JSON.stringify(r), { mode: 0o600 });
        const keep = [btSummary(r), ...(db.backtests || [])];
        for (const old of keep.slice(50)) { fs.rmSync(path.join(dir, old.id + '.json'), { force: true }); fs.rmSync(path.join(dir, old.id + '.audit.json'), { force: true }); }
        db.backtests = keep.slice(0, 50);
        store.save();
        opts.onDone?.(r);
      })
      .catch((e) => { job.status = 'error'; job.error = e.message; opts.onError?.(e); })
      .finally(() => { send(); setTimeout(() => jobs.delete(job.id), 3600000).unref(); });
    send();
    return job;
  }
  app.post('/api/boards/:id/backtest', wrap((req) => {
    const b = getBoard(req.params.id);
    const q = req.body || {};
    const when = (v) => (v == null || v === '' ? undefined : Number(v) || Date.parse(v) || undefined);
    const job = startBacktest(b, { days: Number(q.days) || 30, from: when(q.from), to: when(q.to), offline: q.offline === true, startBalance: Math.max(100, Number(q.startBalance) || 10000), latencySeconds: q.latencySeconds == null || q.latencySeconds === '' ? undefined : Math.max(0, Math.min(3600, Number(q.latencySeconds))), maxPosts: Math.max(10, Math.min(3000, Number(q.maxPosts) || 400)), changes: q.changes, perTrade: q.perTrade });
    return { ...job };
  }));
  app.get('/api/backtest-jobs/:id', wrap((req) => { const j = jobs.get(req.params.id); if (!j) throw err('Job not found', 404); return j; }));
  app.get('/api/boards/:id/backtests', wrap((req) => (db.backtests || []).filter((r) => r.boardId === req.params.id).map(btSummary)));
  app.get('/api/backtests/:id', wrap((req) => {
    if (!/^bt_[a-f0-9]{10}$/.test(req.params.id)) throw err('Backtest not found', 404);
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'backtests', req.params.id + '.json'), 'utf8')); } catch { throw err('Backtest not found', 404); }
  }));
  app.delete('/api/backtests/:id', wrap((req) => {
    if (!/^bt_[a-f0-9]{10}$/.test(req.params.id)) throw err('Backtest not found', 404);
    db.backtests = (db.backtests || []).filter((r) => r.id !== req.params.id);
    fs.rmSync(path.join(dataDir, 'backtests', req.params.id + '.json'), { force: true });
    fs.rmSync(path.join(dataDir, 'backtests', req.params.id + '.audit.json'), { force: true });
    store.save();
  }));

  // ---------- chat (each message is a paid AI call: at most 20 a minute and 200 an hour; LLM10 / API4)
  const chatHits = [];
  app.post('/api/boards/:id/chat', wrap(async (req) => {
    const now0 = Date.now();
    while (chatHits.length && now0 - chatHits[0] > 3600000) chatHits.shift();
    if (chatHits.filter((t) => now0 - t < 60000).length >= 20 || chatHits.length >= 200) throw err('Too many chat messages: wait a minute', 429);
    chatHits.push(now0);
    const b = getBoard(req.params.id);
    const text = String(req.body?.text || '').trim().slice(0, 4000);
    if (!text) throw err('Empty message');
    b.chat.push({ role: 'user', text, at: Date.now() });
    touch(b);
    let r;
    const beforeNodes = structuredClone(b.nodes);
    const snapshot = { at: Date.now(), name: b.name, nodes: structuredClone(b.nodes), edges: structuredClone(b.edges) };
    const c0 = Date.now();
    try { r = await chat({ engine, board: b, text, provider: engine.provider() }); }
    catch (e) { r = { reply: `The AI provider failed: ${e.message}`, error: true }; }
    trace({ type: 'ai', boardId: b.id, level: r.error ? 'error' : 'info', title: r.error ? 'Chat: the AI failed' : 'Chat: the AI answered', text: String(r.reply || '').slice(0, 400), ms: Date.now() - c0, data: { purpose: 'chat', message: text, reply: r.reply, changedBoard: !!r.changed, status: r.status, backtest: r.backtest } });
    if (r.changed) { const d = boardDiff(beforeNodes, b); trace({ type: 'config', boardId: b.id, level: 'info', source: 'chat', title: 'The chat changed the board', text: [d.added.length ? `added ${d.added.join(', ')}` : '', d.removed.length ? `removed ${d.removed.join(', ')}` : '', d.changed.length ? `changed ${d.changed.map((c) => `${c.block} (${diffWords(c.changes)})`).join('; ')}` : ''].filter(Boolean).join(' · ') || 'same blocks, new links', data: d }); }
    let reply = r.reply;
    let undoAt;
    if (r.changed) {
      // a board that is On with real money is paused by a chat change: a person checks the new blocks and switches it
      // back On (OWASP ASI09; the chat may have read posts written by others in the same thread)
      const realIds = [b.accountId, ...b.nodes.filter((n) => n.type === 'action').map((n) => n.config.accountId)].filter(Boolean);
      if (b.status === 'on' && realIds.some((id) => id !== 'paper' && db.accounts.some((a) => a.id === id))) {
        setStatus(b, 'off');
        r.status = undefined;
        reply += '\n\nThis board trades real money, so I switched it Off while it changes: check the blocks, then switch it On again yourself.';
        trace({ type: 'config', boardId: b.id, level: 'warn', source: 'chat', title: 'Board switched Off: the chat changed a real-money board', text: 'Switch it On again after checking the blocks' });
      }
      // what really changed, written by the app (not by the AI), and a way back (OWASP ASI09, ASI08)
      const d = boardDiff(beforeNodes, b);
      const parts = [d.added.length ? `added ${d.added.join(', ')}` : '', d.removed.length ? `removed ${d.removed.join(', ')}` : '', d.changed.length ? `changed ${d.changed.map((c) => `${c.block} (${diffWords(c.changes)})`).join('; ')}` : ''].filter(Boolean);
      if (parts.length) reply += `\n\nChanges on the board: ${parts.join(' · ')}.`.slice(0, 1500);
      b.versions = [...(b.versions || []), snapshot].slice(-10);
      undoAt = snapshot.at;
      const t = await engine.runBoard(b, { test: true }).catch(() => null);
      const tr = describeTest(t);
      if (tr) reply += '\n\n' + tr;
    }
    if (r.status) setStatus(b, r.status);
    const askedBacktest = /\b(back-?test|backtest|test (it|this|the strategy|that)|on (the )?past|history|historical|would (it )?have|last \d+ (days?|weeks?|months?|years?)|past \d+|over the last)\b/i.test(text);
    if (r.backtest && !askedBacktest) reply += '\n\nI did not start a backtest: ask for one (“backtest it over the last 30 days”) if you want it.';
    if (r.backtest && askedBacktest && b.nodes.some((n) => n.type === 'action')) {
      const days = Math.max(1, Math.min(365, Number(r.backtest.days) || 30));
      startBacktest(b, { days, startBalance: Number(r.backtest.startBalance) || 10000, changes: r.backtest.changes, perTrade: r.backtest.perTradePct ? { type: 'pct', value: r.backtest.perTradePct } : r.backtest.perTradeUsd ? { type: 'usd', value: r.backtest.perTradeUsd } : null, maxPosts: Math.min(1500, Math.max(400, days * 4)), onDone: (res) => {
        const s = res.summary;
        b.chat.push({ role: 'assistant', at: Date.now(), backtestId: res.id, text: `Backtest over the last ${days} days${res.params.label ? ` (${res.params.label}; the board itself is unchanged)` : ''}: ${s.verdict.text}\n\n${s.trades} trade${s.trades === 1 ? '' : 's'} (${s.wins} won, ${s.losses} lost${s.openAtEnd ? `, ${s.openAtEnd} still open` : ''})${s.postsRead ? `, ${s.postsRead} posts read, ${s.calls} trade calls found` : ''}.` });
        touch(b);
      }, onError: (e) => { b.chat.push({ role: 'assistant', at: Date.now(), error: true, text: `The backtest failed: ${e.message}` }); touch(b); } });
      reply += `\n\nRunning a backtest over the last ${days} days; the result will appear here in a moment.`;
    }
    b.chat.push({ role: 'assistant', text: reply, rules: r.rules || [], at: Date.now(), error: r.error || undefined, undoAt });
    if (r.refused?.length) trace({ type: 'ai', boardId: b.id, level: 'warn', title: 'Chat: a change was refused by the safety rules', text: r.refused.join(' '), data: { refused: r.refused, message: text } });
    if (b.chat.length > 200) b.chat = b.chat.slice(-200);
    if (b.name === 'New board' && !r.changed && b.chat.length <= 2) b.name = text.slice(0, 48) + (text.length > 48 ? '…' : '');
    touch(b);
    return publicBoard(b);
  }));

  // undo a change made by the chat: the board goes back to how it was just before
  app.post('/api/boards/:id/undo', wrap((req) => {
    const b = getBoard(req.params.id);
    const at = Number(req.body?.at);
    const i = (b.versions || []).findIndex((v) => v.at === at);
    if (i < 0) throw err('That change can no longer be undone', 404);
    const v = b.versions[i];
    const beforeNodes = structuredClone(b.nodes);
    // live state (seen posts, positions) stays: only blocks, links and the name go back
    const state = new Map(b.nodes.map((n) => [n.id, n.state]));
    b.nodes = v.nodes.map((n) => ({ ...n, state: state.get(n.id) || n.state || {} }));
    b.edges = v.edges; b.name = v.name;
    b.versions = b.versions.slice(0, i);
    for (const m of b.chat) if (m.undoAt && m.undoAt >= at) { m.undone = true; delete m.undoAt; }
    b.chat.push({ role: 'assistant', at: Date.now(), text: `Undone: the board is back to how it was on ${new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.` });
    const d = boardDiff(beforeNodes, b);
    trace({ type: 'config', boardId: b.id, level: 'event', source: 'you', title: 'Chat change undone', text: [d.added.length ? `back: ${d.added.join(', ')}` : '', d.removed.length ? `removed: ${d.removed.join(', ')}` : '', d.changed.length ? `restored: ${d.changed.map((c) => c.block).join(', ')}` : ''].filter(Boolean).join(' · '), data: d });
    touch(b);
    return publicBoard(b);
  }));

  // ---------- webhooks (TradingView alerts, scripts)
  const hookHits = new Map();
  app.post('/hooks/:token', (req, res) => {
    const token = req.params.token;
    const now = Date.now();
    if (!/^[a-z0-9]{12,40}$/.test(token)) return res.status(404).json({ error: 'Unknown webhook' });
    const all = (hookHits.get('*') || []).filter((t) => now - t < 60000);
    if (all.length >= 300) return res.status(429).json({ error: 'Too many calls' });
    const h = (hookHits.get(token) || []).filter((t) => now - t < 60000);
    if (h.length >= 30) return res.status(429).json({ error: 'Too many calls' });
    h.push(now); all.push(now); hookHits.delete(token); hookHits.set(token, h); hookHits.set('*', all);
    while (hookHits.size > 500) hookHits.delete(hookHits.keys().next().value);
    let found = 0;
    const text = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    for (const b of db.boards) for (const n of b.nodes) {
      if (n.type === 'signal' && n.config.kind === 'webhook' && n.config.token && n.config.token.length === token.length && crypto.timingSafeEqual(Buffer.from(n.config.token), Buffer.from(token))) {
        n.state ||= {};
        found++;
        // an alert received while the board is Off is not kept: it would trade, late, when the board is switched On
        if (b.status !== 'on') { trace({ type: 'request', boardId: b.id, nodeId: n.id, level: 'warn', source: 'webhook', title: 'Webhook ignored: the board is Off', text: text.slice(0, 300), data: { from: req.ip, bytes: text.length } }); continue; }
        // the same alert sent again within a minute (a replay, a retry) is counted once
        const digest = crypto.createHash('sha256').update(text).digest('base64url').slice(0, 22);
        n.state.hookDigests = (n.state.hookDigests || []).filter((d) => now - d.at < 60000);
        if (n.state.hookDigests.some((d) => d.d === digest)) { trace({ type: 'request', boardId: b.id, nodeId: n.id, level: 'warn', source: 'webhook', title: 'Webhook ignored: same alert within a minute', text: text.slice(0, 300), data: { from: req.ip } }); continue; }
        n.state.hookDigests = [...n.state.hookDigests, { d: digest, at: now }].slice(-50);
        (n.state.inbox ||= []).push({ id: 'h' + now + crypto.randomBytes(4).toString('hex'), text: text.slice(0, 4000) || '(empty)', at: now, author: 'webhook' });
        n.state.inbox = n.state.inbox.slice(-20);
        trace({ type: 'request', boardId: b.id, nodeId: n.id, level: 'info', source: 'webhook', title: 'Webhook received', text: text.slice(0, 300), data: { from: req.ip, bytes: text.length, boardOn: b.status === 'on' } });
        if (b.status === 'on') setTimeout(() => engine.runBoard(b).then(() => store.save()).catch(() => {}), 10);
      }
    }
    store.save();
    if (!found) return res.status(404).json({ error: 'Unknown webhook' });
    res.json({ ok: true });
  });

  // ---------- audit trail
  const auditFilter = (q) => ({ boardId: q.board || undefined, nodeId: q.node || undefined, run: q.run || undefined, level: LEVELS.includes(q.level) ? q.level : 'info', types: q.types ? String(q.types).split(',').filter(Boolean) : undefined, q: q.q ? String(q.q).slice(0, 200) : undefined, from: q.from ? Number(q.from) || Date.parse(q.from) : undefined, to: q.to ? Number(q.to) || Date.parse(q.to) : undefined, before: q.before ? Number(q.before) : undefined, source: q.source || undefined });
  app.get('/api/audit', wrap((req) => ({ events: audit.query({ ...auditFilter(req.query), limit: Math.min(1000, Number(req.query.limit) || 300) }), stats: audit.stats() })));
  app.get('/api/audit/export', (req, res) => {
    const events = audit.query({ ...auditFilter(req.query), limit: 5000 }).reverse();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    if (req.query.format === 'csv') return res.set({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="tradeboard-audit-${stamp}.csv"` }).send(toCsv(events));
    res.set({ 'content-type': 'application/x-ndjson; charset=utf-8', 'content-disposition': `attachment; filename="tradeboard-audit-${stamp}.jsonl"` }).send(events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  });
  app.get('/api/backtests/:id/audit', wrap((req) => {
    if (!/^bt_[a-f0-9]{10}$/.test(req.params.id)) throw err('Backtest not found', 404);
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'backtests', req.params.id + '.audit.json'), 'utf8')); } catch { return { events: [], total: 0 }; }
  }));

  // ---------- live events
  app.get('/api/events', (req, res) => {
    if (clients.size >= 50) return res.status(503).json({ error: 'Too many open windows' });
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' }); // nginx (DSM reverse proxy) must not buffer live events
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
  });

  // offline: the service worker (server/offline.js), made from the app's files at start
  const sw = serviceWorker(path.join(ROOT, 'public'));
  app.get('/sw.js', (req, res) => res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }).send(sw.body));
  app.use(express.static(path.join(ROOT, 'public'), { index: 'index.html', maxAge: 0 }));
  app.get(/^\/board\/[^/]+$/, (req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((e, req, res, next) => {
    const status = e.status || e.statusCode || 500;
    if (status >= 500) { console.error('[http]', req.method, req.path, e); trace({ type: 'system', level: 'error', title: 'Request failed', text: `${req.method} ${req.path.replace(/\/hooks\/.*/, '/hooks/…')}: ${cleanMsg(e.message)}` }); }
    if (res.headersSent) return;
    res.status(status).json({ error: e.type === 'entity.parse.failed' ? 'The request body is not valid JSON' : e.type === 'entity.too.large' ? 'The request is too large' : status >= 500 ? 'Something went wrong (see the audit trail)' : cleanMsg(e.message) });
  });

  if (startEngine) engine.start();
  // a heartbeat file says when the app was last alive; it is removed on a clean stop
  const beatFile = path.join(dataDir, 'audit', '.alive');
  if (startEngine) {
    let last = null;
    try { last = Number(fs.readFileSync(beatFile, 'utf8')) || null; } catch {}
    if (last) trace({ type: 'system', level: 'warn', title: 'Tradeboard had stopped without closing', text: `last sign of life ${new Date(last).toLocaleString('en-GB')}; nothing was checked for ${Math.max(1, Math.round((Date.now() - last) / 60000))} min (the computer slept, restarted, or the app was killed)`, data: { lastAlive: last, downMinutes: Math.round((Date.now() - last) / 60000) } });
    const beat = () => { try { fs.writeFileSync(beatFile, String(Date.now()), { mode: 0o600 }); } catch {} emit({ type: 'alive', at: Date.now(), boardsOn: db.boards.filter((b) => b.status === 'on').length }); };
    beat();
    setInterval(beat, 15000).unref();
  }
  if (startEngine) trace({ type: 'system', level: 'event', title: 'Tradeboard started', text: `${db.boards.filter((b) => b.status === 'on').length} board(s) On · live trading ${db.settings.liveTrading ? 'ON' : 'off'}`, data: { boardsOn: db.boards.filter((b) => b.status === 'on').map((b) => b.name) } });
  const shutdown = () => { if (startEngine) { trace({ type: 'system', level: 'event', title: 'Tradeboard stopped', text: 'closed normally: boards are not checked until it starts again' }); try { fs.rmSync(beatFile, { force: true }); } catch {} } engine.stop(); store.flush(); audit.flush(); };
  return { app, store, engine, market, box, catalog, audit, shutdown };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on('unhandledRejection', (e) => { console.error('[unhandled]', e); try { trace({ type: 'system', level: 'error', title: 'Unexpected error', text: String(e?.message || e).slice(0, 300) }); } catch {} });
  const port = Number(process.env.PORT) || 8790;
  const host = process.env.HOST || '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !process.env.APP_PASSWORD) {
    console.error(`HOST=${host} opens Tradeboard to the network: set APP_PASSWORD too.`);
    process.exit(1);
  }
  const dataDir = process.env.TB_DATA || path.join(ROOT, 'data');
  // hosted: the data folder lives in a remote store (deploy/cloudflare); restore it before anything reads it
  let sync = null;
  if (process.env.TB_SYNC_URL) {
    const { DataSync } = await import('./sync.js');
    sync = new DataSync({ dir: dataDir, url: process.env.TB_SYNC_URL });
    try { const r = await sync.restore(); console.log(`Restored ${r.files} file(s), ${(r.bytes / 1024).toFixed(0)} KB from the store`); }
    catch (e) { console.error('[sync]', e.message); process.exit(1); }
  }
  // after a move to the cloud, this copy no longer trades (two copies would place every order twice)
  let moved = null;
  if (!process.env.TB_SYNC_URL && !process.env.TB_FORCE_LOCAL) { try { moved = JSON.parse(fs.readFileSync(path.join(dataDir, '.moved-to-cloud'), 'utf8')); } catch {} }
  if (moved) console.warn(`Boards run in the cloud since ${new Date(moved.at).toLocaleString('en-GB')} (${moved.url}): this copy does not check or trade. TB_FORCE_LOCAL=1 overrides.`);
  const { app, shutdown } = createApp({ dataDir, startEngine: !moved, movedToCloud: moved });
  const server = app.listen(port, host, () => console.log(`Tradeboard on http://${host === '::1' ? '[::1]' : host}:${port}`));
  sync?.start();
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    shutdown();
    if (sync) { try { await sync.stop(); console.log('[sync] saved'); } catch (e) { console.error('[sync] final save failed:', e.message); } }
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
